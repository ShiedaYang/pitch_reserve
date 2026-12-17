import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Store} from '../src/store.ts';
import {FeishuIntegration} from '../src/feishu.ts';
import {FeishuClient} from '../src/feishu-client.ts';
import {parseFeishuSettings} from '../src/feishu-settings.ts';
import type {FeishuSettings} from '../src/feishu-settings.ts';
import {resources} from '../src/domain.ts';

const settings:FeishuSettings={appId:'cli_fixture',appSecret:'fixture-secret',enabled:false,recipients:[{name:'球员',type:'open_id',receiveId:'ou_player',enabled:true}],adminEnabled:true,adminRecipients:[{name:'管理员',type:'chat_id',receiveId:'oc_admin',enabled:true}]};
const response=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
test('administrator settings validate independently and incidents dedupe until recovery',()=>{
  assert.throws(()=>parseFeishuSettings({...settings,adminRecipients:[]}),/管理员/);assert.throws(()=>parseFeishuSettings({...settings,adminRecipients:[{...settings.adminRecipients![0],receiveId:'ou_wrong'}]}));
  const store=new Store(':memory:');try{const id=store.incidents.report('playfootball','HUMAN_VERIFICATION','请手动验证');assert.equal(store.incidents.report('playfootball','HUMAN_VERIFICATION','请手动验证'),id);store.incidents.resolve('playfootball');assert.notEqual(store.incidents.report('playfootball','HUMAN_VERIFICATION','请手动验证'),id);assert.equal(store.incidents.list().length,2);}finally{store.close();}
});
test('administrator messages send independently, retain dedupe across restoration, and notify again only after recovery',async()=>{
  const store=new Store(':memory:');const sent:any[]=[];const repo={load:async()=>structuredClone(settings),save:async()=>{}};
  const factory=()=>new FeishuClient(settings,{fetch:async(url,init)=>{if(url.includes('/auth/'))return response({code:0,tenant_access_token:'fixture',expire:7200});sent.push(JSON.parse(String(init.body)));return response({code:0,data:{message_id:'om_'+sent.length}});}});
  const first=new FeishuIntegration(store,repo,{clientFactory:factory});
  try{await first.restore();store.incidents.report('playfootball','TIMEOUT','重新打开后仍超时，请手动接管');await first.tick();await first.tick();assert.equal(sent.length,1);assert.equal(sent[0].receive_id,'oc_admin');assert.match(sent[0].content,/PlayFootball/);assert.ok(!sent[0].content.includes(settings.appSecret));await first.close();
    const restored=new FeishuIntegration(store,repo,{clientFactory:factory});await restored.restore();await restored.tick();assert.equal(sent.length,1);store.incidents.resolve('playfootball');store.incidents.report('playfootball','TIMEOUT','重新打开后仍超时，请手动接管');await restored.tick();assert.equal(sent.length,2);await restored.close();
  }finally{await first.close();store.close();}
});
test('manual resend creates separate receipts, preserves the original sent item, and dedupes a repeated request',async()=>{
  const store=new Store(':memory:');const sent:any[]=[];const now=new Date('2026-10-20T11:00:00Z');const config={...settings,adminEnabled:false};const integration=new FeishuIntegration(store,{load:async()=>config,save:async()=>{}},{clock:()=>now,clientFactory:()=>new FeishuClient(config,{fetch:async(url,init)=>{if(url.includes('/auth/'))return response({code:0,tenant_access_token:'fixture',expire:7200});sent.push(JSON.parse(String(init.body)));return response({code:0,data:{message_id:'om_'+sent.length}});}})});
  try{store.savePolicy({dateFrom:'2026-10-20',dateTo:'2026-12-19',intervalMinutes:15,timezone:'Europe/London',autoHold:false});store.saveScan(resources[3],{status:'OK',summary:'fixture',coverage:[],observations:[{resourceId:resources[3].id,date:'2026-11-05',start:'18:00',duration:60,price:'£110',availability:'AVAILABLE',note:'fixture'}]},now);await integration.restore();const item=store.notifications.list().items[0];await integration.sendManual({notificationId:item.id});const original=store.notifications.list().items[0];const requestId=randomUUID();await integration.sendManual({notificationId:item.id,resend:true,requestId});await integration.sendManual({notificationId:item.id,resend:true,requestId});assert.equal(sent.length,2);assert.notEqual(sent[0].uuid,sent[1].uuid);assert.match(sent[1].content,/历史观察/);assert.deepEqual(store.notifications.list().items[0],original);assert.equal(integration.decorate([original])[0].resends.length,1);await integration.sendManual({notificationId:item.id,resend:true,requestId:randomUUID()});assert.equal(sent.length,3);
  }finally{await integration.close();store.close();}
});

test('an old ambiguous resend waits for explicit reconciliation while preserving its original receipt',async()=>{
  const store=new Store(':memory:');let now=new Date('2026-10-20T11:00:00Z');let failResend=false;const posts:any[]=[];
  const config={...settings,adminEnabled:false};const integration=new FeishuIntegration(store,{load:async()=>config,save:async()=>{}},{clock:()=>now,clientFactory:()=>new FeishuClient(config,{fetch:async(url,init)=>{if(url.includes('/auth/'))return response({code:0,tenant_access_token:'fixture',expire:7200});posts.push(JSON.parse(String(init.body)));if(failResend)throw new Error('fixture disconnected after request');return response({code:0,data:{message_id:'om_'+posts.length}});}})});
  try{store.savePolicy({dateFrom:'2026-10-20',dateTo:'2026-12-19',intervalMinutes:15,timezone:'Europe/London',autoHold:false});store.saveScan(resources[3],{status:'OK',summary:'fixture',coverage:[],observations:[{resourceId:resources[3].id,date:'2026-11-05',start:'18:00',duration:60,price:'£110',availability:'AVAILABLE',note:'fixture'}]},now);await integration.restore();const item=store.notifications.list().items[0];await integration.sendManual({notificationId:item.id});failResend=true;const requestId=randomUUID();assert.equal((await integration.sendManual({notificationId:item.id,resend:true,requestId})).failed,1);assert.equal(store.incidents.list(true)[0].provider,'feishu');now=new Date(now.getTime()+56*60000);await integration.sendManual({notificationId:item.id,resend:true,requestId});assert.equal(posts.length,2);const resend=integration.decorate([item])[0].resends[0] as any;assert.equal(resend.status,'REVIEW_REQUIRED');assert.equal(store.notifications.list().items[0].status,'SENT');await assert.rejects(integration.sendManual({notificationId:item.id,resend:true,requestId:randomUUID()}),/核对/);await integration.reconcile({notificationId:resend.id,targetKey:resend.deliveries[0].targetKey,decision:'retry'});failResend=false;await integration.sendManual({notificationId:item.id,resend:true,requestId});assert.equal(posts.length,3);assert.equal(posts[1].uuid,posts[2].uuid);assert.equal(integration.decorate([item])[0].resends.length,1);
  }finally{await integration.close();store.close();}
});

test('persistent administrator incidents remind once per day across restarts without replaying missed days',async()=>{
  const store=new Store(':memory:');let now=new Date('2026-12-03T12:00:00Z');
  const repo={load:async()=>settings,save:async()=>{}},sent:any[]=[];
  const make=()=>new FeishuIntegration(store,repo,{clock:()=>now,clientFactory:()=>new FeishuClient(settings,{fetch:async(url,init)=>{
    if(url.includes('/auth/'))return response({code:0,tenant_access_token:'fixture',expire:7200});
    sent.push(JSON.parse(String(init.body)));return response({code:0,data:{message_id:'om_'+sent.length}});
  }})});
  let integration=make();
  try{
    await integration.restore();const id=store.incidents.report('council','LOGIN_REQUIRED','需要重新登录',now);
    await integration.tick();assert.equal(sent.length,1);
    now=new Date('2026-12-04T11:59:59Z');await integration.tick();assert.equal(sent.length,1);
    await integration.close();integration=make();await integration.restore();
    now=new Date('2026-12-04T12:00:00Z');await integration.tick();await integration.tick();
    assert.equal(sent.length,2);assert.match(sent[1].content,/仍未恢复/);
    now=new Date('2026-12-14T16:00:00Z');await integration.tick();await integration.tick();
    assert.equal(sent.length,3);assert.equal(new Set(sent.map(row=>row.uuid)).size,3);
    assert.equal(store.db.prepare("SELECT receipt_id FROM feishu_deliveries WHERE notification_id=?").get(id)!.receipt_id,'om_1');
    store.incidents.resolve('council',now);now=new Date('2026-12-17T17:00:00Z');await integration.tick();assert.equal(sent.length,3);
  }finally{await integration.close();store.close();}
});

test('a failing admin recipient never blocks another, and reminders retry only failed deliveries',async()=>{
  const config={...settings,adminRecipients:[...settings.adminRecipients!,{name:'备用',type:'chat_id' as const,receiveId:'oc_other',enabled:true}]};
  const store=new Store(':memory:');let now=new Date('2026-12-07T10:00:00Z');
  const sent:any[]=[];
  const integration=new FeishuIntegration(store,{load:async()=>config,save:async()=>{}},{clock:()=>now,clientFactory:()=>new FeishuClient(config,{fetch:async(url,init)=>{
    if(url.includes('/auth/'))return response({code:0,tenant_access_token:'fixture',expire:7200});
    const body=JSON.parse(String(init.body));sent.push(body);
    if(body.receive_id==='oc_admin'&&sent.length===3)return response({code:230001},400);
    return response({code:0,data:{message_id:'om_'+sent.length}});
  }})});
  try{
    await integration.restore();store.incidents.report('playfootball','HUMAN_VERIFICATION','请手动验证',now);
    await integration.tick();now=new Date(now.getTime()+86400000);await integration.tick();
    assert.deepEqual(sent.map(x=>x.receive_id),['oc_admin','oc_other','oc_admin','oc_other']);
    now=new Date(now.getTime()+60000);await integration.tick();await integration.tick();
    assert.equal(sent.length,5);assert.equal(sent[4].uuid,sent[2].uuid);
    assert.equal(integration.state().adminNotices[0].status,'SENT');
  }finally{await integration.close();store.close();}
});

test('upgrading existing admin receipts waits 24 hours from delivery and keeps uncertain incidents on hold',async()=>{
  const store=new Store(':memory:');let now=new Date('2026-12-07T10:00:00Z');
  const sent:any[]=[];
  const factory=()=>new FeishuClient(settings,{fetch:async(url,init)=>{
    if(url.includes('/auth/'))return response({code:0,tenant_access_token:'fixture',expire:7200});
    sent.push(JSON.parse(String(init.body)));return response({code:0,data:{message_id:'om_'+sent.length}});
  }});
  const repo={load:async()=>settings,save:async()=>{}},options={clock:()=>now,clientFactory:factory};
  const old=new FeishuIntegration(store,repo,options);
  try{
    const id=store.incidents.report('council','LOGIN_REQUIRED','需要登录',now);
    const other=store.incidents.report('ggcb','TIMEOUT','fixture',now);
    await old.restore();await old.tick();await old.close();
    store.db.exec('ALTER TABLE feishu_admin_notifications DROP COLUMN reminder');
    store.db.prepare('UPDATE feishu_admin_notifications SET next_attempt_at=? WHERE id=?').run('2026-12-05T10:00:00Z',id);
    store.db.prepare("UPDATE feishu_admin_notifications SET status='REVIEW_REQUIRED' WHERE id=?").run(other);
    now=new Date('2026-12-08T09:59:59Z');
    const upgraded=new FeishuIntegration(store,repo,options);await upgraded.restore();await upgraded.tick();
    assert.equal(sent.length,2);now=new Date('2026-12-08T10:00:00Z');await upgraded.tick();
    assert.equal(sent.length,3);assert.match(sent[2].content,/Tower Hamlets/);await upgraded.close();
  }finally{await old.close();store.close();}
});
