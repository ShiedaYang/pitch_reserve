import {randomUUID} from 'node:crypto';
import {diagnoseError} from './activity-log.ts';
import { ProviderSession, Interrupted } from './browser.ts';
import { londonDate, providerIds, resources, targetDates } from './domain.ts';
import type { ProviderId, Resource, ScanResult } from './domain.ts';
import {scanGgcb} from './adapters/ggcb.ts';
import {scanCouncil} from './adapters/council.ts';
import {scanPlayFootball} from './adapters/playfootball.ts';
import {prepareCouncil} from './council-setup.ts';
import type { Store } from './store.ts';
import {councilUserPage} from './council-page.ts';
import {CredentialVault} from './credential-vault.ts';
import {browserOptions,manualBrowserUrl} from './runtime-config.ts';
import {WebsiteResponseError,playFootballQuietMinutes} from './playfootball-responses.ts';

export class Monitor {
  store: Store;
  sessions: Map<ProviderId, ProviderSession>;
  timer?: NodeJS.Timeout;
  stopping = false;
  private lastWindow?: string;
  private lastReclaimed=-1;
  constructor(store: Store, root: string, persistCredentials=false) { this.store = store; const vault=persistCredentials?new CredentialVault(root):undefined;this.sessions = new Map(providerIds.map(id => [id, new ProviderSession(id, root,vault)])); }
  async restoreCredentials(){await Promise.all([...this.sessions.values()].map(session=>session.restoreCredentials()));}
  recoveryState(){return [...this.sessions.values()].map(s=>({id:s.id,mode:s.recoveryMode,nextScanAt:s.nextScanAt,cooldownUntil:s.cooldownUntil,memoryRestUntil:s.memoryRestUntil,loginRetryAt:s.loginRetryAt,dnsRetryAt:s.dnsRetryAt,dnsFailures:s.dnsFailures}));}
  restoreRuntimeState(input:unknown){
    if(!Array.isArray(input))return;
    for(const row of input){if(!row||!providerIds.includes(row.id)||!['AUTOMATION','MANUAL_CONTROL','PAUSED'].includes(row.mode))continue;
      const s=this.sessions.get(row.id)!;if(!s.nativeVerification.pending)s.mode=row.mode;
      for(const key of ['nextScanAt','cooldownUntil','memoryRestUntil','loginRetryAt','dnsRetryAt'] as const)if(Number.isFinite(row[key])&&row[key]>=0)s[key]=Math.min(row[key],Date.now()+7*86400000);
      if(Number.isInteger(row.dnsFailures)&&row.dnsFailures>=0)s.dnsFailures=Math.min(row.dnsFailures,6);
    }
  }
  async reclaimMemory(){
    if(this.stopping)return false;
    const candidates=providerIds.map((id,index)=>({s:this.sessions.get(id)!,index})).filter(({s})=>s.recyclable)
      .sort((a,b)=>Number(!!a.s.job)-Number(!!b.s.job)||((a.index-this.lastReclaimed+providerIds.length-1)%providerIds.length)-((b.index-this.lastReclaimed+providerIds.length-1)%providerIds.length));
    const candidate=candidates[0];if(!candidate)return false;
    const {s,index}=candidate;this.store.event(`${s.id}：内存压力下保存会话并回收浏览器`,{level:'WARN',provider:s.id,stage:'RUNTIME',code:'MEMORY_RECLAIM_BEGIN'});
    const released=await s.recycleBrowser();if(released){this.lastReclaimed=index;this.store.event(`${s.id}：浏览器已回收，至少等待5分钟后再按监测计划打开`,{provider:s.id,stage:'RUNTIME',code:'MEMORY_RECLAIM_COMPLETE',details:{nextRetryAt:new Date(s.nextScanAt).toISOString()}});}return released;
  }
  state() {
    const policy = this.store.policy();
    this.store.notifications.expire(policy);
    return { today:londonDate(),policy,notifications:{...this.store.notifications.list(),summary:this.store.notifications.summary(),deliveryConfigured:false},councilDefaults:this.store.councilDefaults(), readOnly: true, providers: providerIds.map(id => {
      const s = this.sessions.get(id)!;
      const nextScanAt=Math.max(s.nextScanAt,s.scanNotBefore);
      return { id, mode: s.mode, session: s.status, busy: !!s.job,restarting:s.restarting,nativeVerificationActive:s.nativeVerification.active,attention:s.attention??null,manualBrowserUrl:manualBrowserUrl(),headless:browserOptions().headless,autoResumeAt:s.mode==='MANUAL_CONTROL'&&!s.nativeVerification.active?new Date(Math.max(s.lastManualActivityAt+60000,s.nextIdleCheckAt)).toISOString():null, nextScanAt: nextScanAt ? new Date(nextScanAt).toISOString() : null, browserOpen: !!s.context||s.nativeVerification.active,hasCredentials:s.hasCredentials,hasSavedCredentials:s.hasSavedCredentials,savedUsername:s.savedUsername??null,credentialError:s.credentialError,automaticLoginAllowed:s.automaticLoginAllowed,loginResult:s.loginResult };
    }),incidents:this.store.incidents.list(), resources: resources.map(resource => ({ ...resource, latest: this.store.latest(resource.id),lastReadAt:this.store.lastReadAt(resource.id) })), events: this.store.events() };
  }
  start() {
    this.timer = setInterval(() => { void this.tick(); }, 5000);
    void this.tick();
  }
  async tick() {
    if (this.stopping) return;
    const policy = this.store.policy();
    const window = `${policy.dateFrom}/${policy.dateTo}/${policy.lookahead ?? ''}`;
    if (this.lastWindow && this.lastWindow !== window) {
      for (const s of this.sessions.values()) if (s.mode === 'AUTOMATION') s.nextScanAt = s.scanNotBefore;
      this.store.event(`监测范围已更新：${policy.dateFrom} 至 ${policy.dateTo}`);
    }
    this.lastWindow = window;
    if (!targetDates(policy).length) return;
    await Promise.allSettled(providerIds.map(async id => {
      const s = this.sessions.get(id)!;
      if(await s.resumeAfterInactivity())this.store.event(`${id}：用户1分钟无操作，已自动恢复只读监测`,{provider:id,stage:'RECOVERY',code:'IDLE_RESUMED'});
      if(this.stopping)return;
      return s.mode === 'AUTOMATION' && !s.job && (s.unreportedResponse||Date.now() >= Math.max(s.nextScanAt,s.scanNotBefore)) ? this.scan(id) : Promise.resolve();
    }));
  }
  async scan(id: ProviderId) {
    const s = this.sessions.get(id)!; s.assertAutomatic();
    if(Date.now()<s.scanNotBefore&&!s.unreportedResponse){s.nextScanAt=Math.max(s.nextScanAt,s.scanNotBefore);return;}
    return s.exclusive(async () => {
      s.nextScanAt = Date.now() + this.store.policy().intervalMinutes * 60000;
      const started=Date.now();
      try{
        for (const resource of resources.filter(r => r.provider === id)) {
          if(s.mode!=='AUTOMATION')break;await this.scanResource(s, resource);
          this.publishBlockedResources(s,resource);
          if(s.responses?.issue?.kind==='RATE_LIMITED')break;
        }
        s.responses?.recovered();
      }catch(error){
        if(!(error instanceof WebsiteResponseError)||s.mode!=='AUTOMATION')throw error;
        const resource=resources.find(row=>row.provider===id)!;
        await this.scanResource(s,resource);this.publishBlockedResources(s,resource);
      }finally{
        if(id==='playfootball'&&s.mode==='AUTOMATION'){
          const quietMinutes=Math.max(playFootballQuietMinutes,this.store.policy().intervalMinutes);
          s.cooldownUntil=Date.now()+quietMinutes*60000;
          s.nextScanAt=Math.max(s.nextScanAt,s.scanNotBefore);
          this.store.event(`PlayFootball：本轮结束，至少等待 ${quietMinutes} 分钟后自动检查`,{provider:id,stage:'SCHEDULE',code:'NEXT_SCAN',details:{durationMs:Date.now()-started,nextRetryAt:new Date(s.nextScanAt).toISOString(),action:'间隔从本轮结束时计算；两个场地共用等待时间'}});
        }
      }
    });
  }
  private publishBlockedResources(session:ProviderSession,scanned:Resource){
    const attention=session.attention,limited=session.responses?.issue?.kind==='RATE_LIMITED';if(!limited&&(session.mode!=='MANUAL_CONTROL'||!attention))return;
    const message=limited?'官网暂时限流，此场地尚未查询；等待结束后自动重试。':`${attention!.message} 同一网站的此场地尚未查询，等待人工接管。`;
    const venues=resources.filter(row=>row.provider===session.id);
    for(const resource of venues.slice(venues.findIndex(row=>row.id===scanned.id)+1))this.store.saveScan(resource,{
      status:'PARTIAL',observations:[],coverage:targetDates(this.store.policy()).map(date=>({date,status:'ERROR',note:message})),
      summary:message
    });
  }
  async scanResource(session: ProviderSession, resource: Resource, retriedLogin=false):Promise<void> {
    const policy = this.store.policy(); let result: ScanResult|undefined;const started=Date.now(),runId=`scan-${randomUUID()}`;let stage='OPEN_PAGE',attemptNo=1;
    this.store.event(`${resource.name}：开始只读检查`,{provider:session.id,resourceId:resource.id,stage:'SCAN_START',runId,details:{dateFrom:policy.dateFrom,dateTo:policy.dateTo,targetDays:targetDates(policy).length}});
    for(let attempt=0;attempt<2;attempt++)try {
      attemptNo=attempt+1;stage='OPEN_PAGE';session.responses?.check();const page = await session.page(resource);
      session.dnsFailures=0;session.dnsRetryAt=0;
      session.responses?.check();
      const challenge=await session.challengePage();session.assertAutomatic();
      if(challenge){const message='暂无信息：官网出现人机验证，请手动接管完成验证；验证期间停止自动刷新。';await session.requireManual('HUMAN_VERIFICATION',message,challenge);this.store.incidents.report(session.id,'HUMAN_VERIFICATION',message);result={status:'PARTIAL',observations:[],coverage:targetDates(policy).map(date=>({date,status:'ERROR',note:'官网需要人机验证'})),summary:message};break;}
      stage='CALENDAR';
      if (resource.provider === 'playfootball') result = await scanPlayFootball(page, resource, policy, session);
      else if (resource.provider === 'ggcb') result = await scanGgcb(page, resource, policy, session,{onIssue:(message,context)=>this.store.event(message,{...context,provider:session.id,resourceId:resource.id,runId})});
      else result = await scanCouncil(page, policy, session,this.store.councilDefaults()??undefined);
      session.responses?.check();
      if(!result)throw new Error('官网读取未返回结果');
      const failedDays=result.coverage.filter(row=>row.status==='ERROR');
      if(result.status==='ERROR'||failedDays.length)this.store.incidents.report(session.id,'SCAN_ERROR',`${resource.name}：${failedDays.length}个日期查询失败。${result.navigation||result.summary}`);
      if(/超时|timeout/i.test(result.summary)&&!result.coverage.some(row=>row.status==='READ')){const timeout=new Error('官网请求超时');timeout.name='TimeoutError';throw timeout;}
      if(result.status==='LOGIN_REQUIRED' && session.hasCredentials && session.automaticLoginAllowed && !retriedLogin) {
        const login=await session.signInStored('AUTOMATION');
        this.store.event(`${resource.name}：${login.message}`,{level:['AUTHENTICATED','CURRENT_SESSION'].includes(login.kind)?'INFO':'WARN',provider:session.id,resourceId:resource.id,stage:'LOGIN',code:login.kind,runId,details:{status:login.kind,...(session.loginRetryAt?{nextRetryAt:new Date(session.loginRetryAt).toISOString()}:{})}});
        if(login.kind==='AUTHENTICATED' || login.kind==='CURRENT_SESSION') {
          this.store.incidents.resolve(session.id,new Date(),'LOGIN_REQUIRED');
          return this.scanResource(session,resource,true);
        }
      }
      if(result.status==='LOGIN_REQUIRED'){
        if(retriedLogin)session.automaticLoginAllowed=false;
        const message=session.hasCredentials?(session.automaticLoginAllowed?'官网登录失效，自动登录暂未完成，已延后重试；请检查登录记录。':'官网登录失效，已保存账号未能完成登录，请手动接管检查账号或安全验证。'):'官网要求登录，尚无可用的已保存账号，请在控制台保存账号并登录。';
        this.store.incidents.report(session.id,'LOGIN_REQUIRED',message);
        result={...result,summary:message,coverage:result.coverage.map(row=>({...row,status:'ERROR',note:message}))};
        if(!session.loginRetryAt||!session.automaticLoginAllowed)await session.requireManual('LOGIN_REQUIRED',message);
      }
      else if(session.status==='AUTHENTICATED')this.store.incidents.resolve(session.id,new Date(),'LOGIN_REQUIRED');
      if (resource.provider !== 'council' && session.status !== 'AUTHENTICATED') session.status = 'ANONYMOUS_READABLE';
      if(session.mode==='AUTOMATION'&&result.coverage.some(row=>row.status==='READ')&&!result.coverage.some(row=>row.status==='ERROR')){session.attention=undefined;this.store.incidents.resolve(session.id);}
      break;
    } catch (error) {
      if (error instanceof Interrupted) {this.store.event(`${resource.name}：本轮检查因人工操作中止`,{provider:session.id,resourceId:resource.id,stage,runId,code:'INTERRUPTED',details:{cancelled:true,durationMs:Date.now()-started}});return;}
      if(session.mode!=='AUTOMATION')return;
      if(error instanceof WebsiteResponseError){
        session.reportedResponse=error;
        const human=error.kind==='HUMAN_VERIFICATION';
        const message=human?'官网请求出现人机验证，已停止两个场地的自动请求；请手动接管刷新并完成验证。':'官网返回 HTTP 429 限流，已停止两个场地的请求；等待结束后自动重试。';
        if(human)await session.requireManual('HUMAN_VERIFICATION',message,error.page);
        else session.nextScanAt=Math.max(session.nextScanAt,error.retryAt!);
        this.store.incidents.report(session.id,human?'HUMAN_VERIFICATION':'SCAN_ERROR',message);
        this.store.event(`${resource.name}：${message}`,{level:'WARN',provider:session.id,resourceId:resource.id,stage,runId,code:error.kind,details:{status:error.httpStatus,responseType:error.responseType,...(session.lastHumanVerifiedAt?{verificationAgeSeconds:Math.round((Date.now()-session.lastHumanVerifiedAt)/1000)}:{}),reason:'官网响应头明确要求验证或限流；不按普通超时重开',action:human?'用户刷新并完成官网验证后接回监测':'遵守 Retry-After；持续限流逐次延长等待',...(human?{}:{nextRetryAt:new Date(session.nextScanAt).toISOString()})}});
        result={status:human?'PARTIAL':'ERROR',observations:result?.observations??[],coverage:targetDates(policy).map(date=>result?.coverage.find(row=>row.date===date&&row.status==='READ')??{date,status:'ERROR',note:message}),summary:message};break;
      }
      const challenge=await session.challengePage().catch(()=>undefined);
      if(challenge){const message='暂无信息：官网出现人机验证，请手动接管完成验证；验证期间停止自动刷新。';await session.requireManual('HUMAN_VERIFICATION',message,challenge);this.store.incidents.report(session.id,'HUMAN_VERIFICATION',message);result={status:'PARTIAL',observations:[],coverage:targetDates(policy).map(date=>({date,status:'ERROR',note:'官网需要人机验证'})),summary:message};break;}
      const timedOut=error instanceof Error&&/Timeout|timeout|超时/i.test(error.name+error.message);
      if(timedOut&&attempt===0){this.store.event(`${resource.name}：请求超时，关闭并重新打开官网后重试一次`,{level:'WARN',provider:session.id,resourceId:resource.id,stage:'RETRY',runId,code:'TIMEOUT',details:{attempt:attemptNo,...diagnoseError(error),action:'关闭出错标签页后重试一次'}});try{await session.reopenResource(resource);continue;}catch(reopenError){if(reopenError instanceof Interrupted)return;if(reopenError instanceof WebsiteResponseError)continue;}}
      const issue=diagnoseError(error);
      let retryMinutes=session.id==='playfootball'?Math.max(playFootballQuietMinutes,policy.intervalMinutes):1;
      if(issue.code==='NETWORK_DNS'&&stage==='OPEN_PAGE'){
        session.dnsFailures=Math.min(session.dnsFailures+1,6);
        retryMinutes=Math.max(retryMinutes,Math.min(30,2**(session.dnsFailures-1)));
        session.dnsRetryAt=Date.now()+retryMinutes*60000;
      }
      this.store.event(`${resource.name}：只读检查失败`,{level:'ERROR',provider:session.id,resourceId:resource.id,stage,code:issue.code,runId,details:{...issue,attempt:attemptNo,durationMs:Date.now()-started,nextRetryAt:new Date(Date.now()+retryMinutes*60000).toISOString()}});
      console.error(`${resource.id}: ${issue.code} ${issue.reason}`);
      const kind = timedOut ? '页面重新打开后仍超时，请手动接管' : issue.reason;
      session.nextScanAt=Date.now()+retryMinutes*60000;
      if(timedOut)await session.requireManual('TIMEOUT',kind,session.pages.get(resource.id));
      this.store.incidents.report(session.id,timedOut?'TIMEOUT':'SCAN_ERROR',kind);
      result = { observations: [], coverage: targetDates(policy).map(date => ({ date, status: 'ERROR', note: kind })), status: 'ERROR', summary: `暂无信息：${kind}；${timedOut?'已暂停该网站自动请求，页面恢复后空闲1分钟会自动检查。':`将在${retryMinutes}分钟后自动重试。`}失败不代表没有空位。` };break;
    }
    if(!result)return;
    result.observations=result.observations.map(observation=>({...observation,bookingUrl:resource.url,priceNote:observation.priceNote || (observation.price?'官网时段报价，结算前需复核':'官网报价尚未读取')}));
    this.store.saveScan(resource, result);const readDays=result.coverage.filter(row=>row.status==='READ').length;
    const unreleasedDays=result.coverage.filter(row=>row.status==='OUTSIDE_RELEASE_WINDOW').length,unknownDays=result.coverage.filter(row=>row.status==='UNKNOWN').length,errorDays=result.coverage.filter(row=>row.status==='ERROR').length;
    this.store.event(`${resource.name}：${result.summary}`,{level:result.status==='ERROR'?'ERROR':result.status==='OK'?'INFO':'WARN',provider:session.id,resourceId:resource.id,stage:'SCAN_COMPLETE',code:session.needsHumanVerification?'HUMAN_VERIFICATION':result.status==='LOGIN_REQUIRED'?'LOGIN_REQUIRED':result.status==='PARTIAL'?'PARTIAL_COVERAGE':result.status,runId,details:{status:result.status,readDays,targetDays:result.coverage.length,unreleasedDays,unknownDays,errorDays,observations:result.observations.length,priced:result.observations.filter(row=>!!row.price).length,available:result.observations.filter(row=>row.availability==='AVAILABLE').length,navigation:result.navigation||'未记录',durationMs:Date.now()-started,...(session.needsHumanVerification?{reason:'官网要求人机验证，已停止自动请求',remedy:browserOptions().headless?'使用 sh start-desktop.sh 切换到有界面远程浏览器后完成验证':'在工具浏览器手动验证；持续循环时使用普通浏览器验证'}:{})}});
  }
  async automaticLogin(id:ProviderId,input:unknown,retry=false) {
    const session=this.sessions.get(id)!;if(session.nativeVerification.active)throw new Error('请先关闭普通浏览器验证窗口，再操作此网站。');if(session.restarting)throw new Error('该网站浏览器正在重启，请稍后再试');const result=await (retry?session.retrySignIn():session.signIn(input));
    this.store.event(`${id}：${result.message}`,{level:['AUTHENTICATED','CURRENT_SESSION'].includes(result.kind)?'INFO':'WARN',provider:id,stage:'LOGIN',code:result.kind,details:{status:result.kind}});
    if(result.kind==='AUTHENTICATED' || result.kind==='CURRENT_SESSION') {
      this.store.incidents.resolve(id,new Date(),'LOGIN_REQUIRED');
      if(session.attention?.kind==='LOGIN_REQUIRED')session.attention=undefined;
      session.mode='AUTOMATION';session.nextScanAt=0;void this.scan(id).catch(()=>{});
    }
    return result;
  }
  async openSlot(resourceId:unknown,date:unknown,start:unknown) {
    const resource=resources.find(resource=>resource.id===resourceId);
    if(!resource || typeof date!=='string' || start!=='18:00')throw new Error('场馆或场次不存在');
    const observation=this.store.latest(resource.id)?.result.observations.find(o=>o.date===date && o.start===start && o.availability==='AVAILABLE');
    if(!observation)throw new Error('该场次观察已更新，请刷新列表后重试');
    return {message:`请在你的浏览器打开${resource.name}官网，核对${date} ${start}场次、租期和报价；尚未选择或锁位。`,url:resource.url};
  }
  async prepareCouncil() {
    const defaults=this.store.councilDefaults();if(!defaults)throw new Error('Council默认选项尚未保存');
    const session=this.sessions.get('council')!;if(session.restarting)throw new Error('该网站浏览器正在重启，请稍后再试');session.mode='MANUAL_CONTROL';await session.job?.catch(()=>{});
    session.recordManualActivity();const result=await session.exclusive(async()=>{
      const page=await councilUserPage(session);if(!page)throw new Error('请先登录Council并打开场地表单');
      const result=await prepareCouncil(page,defaults,session);await session.saveSession();this.store.event(`Council：${result.message}`,{provider:'council',stage:'CALENDAR',code:result.stage});return result;
    });
    if(result.stage==='CALENDAR'&&session.mode==='MANUAL_CONTROL'&&!this.stopping){session.mode='AUTOMATION';session.nextScanAt=0;void this.scan('council').catch(()=>{});}
    return result;
  }
  async action(id: ProviderId, action: string, resourceId?: string) {
    const s = this.sessions.get(id)!;
    if(s.nativeVerification.active&&action!=='pause')throw new Error('请先关闭普通浏览器验证窗口，再操作此网站。');
    if(s.restarting&&action!=='pause')throw new Error('该网站浏览器正在重启，请稍后再试');
    if(action==='verify-in-browser'){await s.verifyInBrowser();this.store.event('PlayFootball：已切换普通浏览器人工验证，关闭该窗口后自动接回只读监测',{provider:id,stage:'MANUAL_CONTROL',code:'NATIVE_VERIFICATION'});return {message:'已打开普通浏览器专用窗口。请手动完成验证，确认进入日历后关闭该窗口；随后自动接回只读监测。'};}
    if(action==='restart'){
      const resource=resources.find(resource=>resource.provider===id)!;
      this.store.event(`${id}：正在关闭并重启该网站浏览器`,{provider:id,stage:'BROWSER',code:'RESTART_BEGIN'});
      try{await s.restartBrowser(resource);}catch(error){if(!(error instanceof Interrupted))this.store.incidents.report(id,'SCAN_ERROR','浏览器重启失败，请检查运行记录并手动接管。');throw error;}
      if(s.attention)this.store.incidents.report(id,s.attention.kind,s.attention.message);
      this.publishBlockedResources(s,resource);this.store.event(`${id}：浏览器已重启；${s.mode==='PAUSED'?'监测保持暂停':s.mode==='MANUAL_CONTROL'?'等待人工接管':'恢复只读监测'}`,{provider:id,stage:'BROWSER',code:'RESTART_COMPLETE',details:{status:s.mode}});
      if(s.mode==='AUTOMATION'&&!this.stopping)void this.scan(id).catch(()=>{});
      return {message:s.attention?`该网站浏览器已重启。${s.attention.message}`:s.mode==='PAUSED'?'该网站浏览器已重启，监测保持暂停。':s.mode==='MANUAL_CONTROL'?'该网站浏览器已重启，保持手动接管；无操作1分钟后自动检测。':'该网站浏览器已重启，已恢复只读监测。'};
    }
    if (action === 'login') { await s.manual(); this.store.event(`${id}：已交由用户手动登录，同网站扫描暂停`,{provider:id,stage:'MANUAL_CONTROL',code:'LOGIN_HANDOFF'}); }
    else if (action === 'open') {
      const resource = resources.find(r => r.id === resourceId && r.provider === id);
      if (!resource) throw new Error('场馆不存在');
      const current=id==='council'?await councilUserPage(s):undefined;
      await s.manual(current?undefined:resource.url); this.store.event(`${resource.name}：已打开官网并暂停自动操作`,{provider:id,resourceId:resource.id,stage:'MANUAL_CONTROL',code:'PAGE_HANDOFF'});
    } else if (action === 'pause') { s.mode = 'PAUSED'; await s.job?.catch(() => {}); this.store.event(`${id}：监测已暂停`,{provider:id,stage:'MANUAL_CONTROL',code:'PAUSED'}); }
    else if (action === 'check') { s.recordManualActivity();await s.check(); this.store.event(`${id}：会话检测 ${s.status}`,{level:s.needsHumanVerification||s.status==='LOGIN_REQUIRED'?'WARN':'INFO',provider:id,stage:'SESSION',code:s.needsHumanVerification?'HUMAN_VERIFICATION':s.status,details:{status:s.status}}); }
    else if (action === 'resume') {
      if(s.nativeVerification.pending){s.mode='MANUAL_CONTROL';s.lastManualActivityAt=Date.now()-60001;s.nextIdleCheckAt=0;await s.resumeAfterInactivity();}
      await s.check();
      if(s.needsHumanVerification)throw new Error('官网仍需人机验证，请手动完成后等待自动检测');
      if (s.status === 'LOGIN_REQUIRED') throw new Error('页面仍显示登录表单，请先在官网完成登录');
      s.mode = 'AUTOMATION'; s.nextScanAt = s.scanNotBefore; void this.scan(id).catch(() => {}); this.store.event(`${id}：恢复只读监测`,{provider:id,stage:'RECOVERY',code:'RESUMED'});
    } else if (action === 'scan') {
      if(Date.now()<s.scanNotBefore)return {message:'网站正在等待下次检查；立即检查也会遵守内存回收和官网等待间隔。'};
      void this.scan(id).catch(() => {});
    }
    else throw new Error('不支持的操作');
  }
  async close() { this.stopping = true; clearInterval(this.timer); for (const s of this.sessions.values()) s.mode = 'PAUSED'; await Promise.allSettled([...this.sessions.values()].map(async s => { await s.opening?.catch(() => {}); await s.close(); await s.job?.catch(() => {}); })); }
}
