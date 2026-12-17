import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {ProviderSession} from '../src/browser.ts';
import {Monitor} from '../src/monitor.ts';
import {Store} from '../src/store.ts';
import {loginUrls,resources} from '../src/domain.ts';
import {FeishuIntegration} from '../src/feishu.ts';
import {FeishuClient} from '../src/feishu-client.ts';
import type {FeishuSettings} from '../src/feishu-settings.ts';

const launch=()=>chromium.launch({channel:process.env.PITCH_BROWSER_CHANNEL||(process.platform==='win32'?'msedge':undefined),headless:true,chromiumSandbox:true});
test('automatic Council reauthentication verifies the server instead of trusting an old account page',async()=>{
  const browser=await launch();const context=await browser.newContext();let authenticated=false,posts=0;
  const session=new ProviderSession('council','.local/test-unused',{load:async()=>({username:'fixture@example.invalid',password:'fixture-secret'})} as any);
  session.context=context;session.saveSession=async()=>{};await session.restoreCredentials();
  try{
    await context.route('**/*',route=>{
      if(route.request().method()==='POST'){authenticated=true;posts++;return route.fulfill({contentType:'text/html',body:'<a href="/logout">Log out</a>'});}
      return route.fulfill({contentType:'text/html',body:authenticated?'<a href="/logout">Log out</a>':'<form method="post"><input type="email" name="username"><input type="password" name="password"><button>Log in</button></form>'});
    });
    const old=await context.newPage();await old.goto(loginUrls.council);await old.setContent('<a href="/logout">Log out</a>');session.manualPage=old;
    const expired=await context.newPage();await expired.goto(resources.find(r=>r.provider==='council')!.url);session.pages.set('stepney-third',expired);
    const stale=await context.newPage();await stale.goto(resources.find(r=>r.provider==='council')!.url);await stale.setContent('<h1>Booking a pitch</h1>');
    const unrelated=await context.newPage();await unrelated.goto('https://example.invalid/');
    for(let day=0;day<7;day++){
      authenticated=false;session.manualPage=old;
      const result=await session.signInStored('AUTOMATION');
      assert.equal(posts,day+1,'each simulated session expiry must verify the server');assert.equal(result.kind,'AUTHENTICATED');
      assert.equal(stale.isClosed(),true);assert.equal(unrelated.isClosed(),false);
    }
  }finally{await browser.close();}
});

test('a Council login gate creates a deduplicated administrator incident when no automatic login can complete',async()=>{
  const browser=await launch();const store=new Store(':memory:'),monitor=new Monitor(store,'.local/test-unused');
  const session=monitor.sessions.get('council')!;
  const settings:FeishuSettings={appId:'cli_fixture',appSecret:'fixture-secret',enabled:false,recipients:[],adminEnabled:true,adminRecipients:[{name:'管理员',type:'chat_id',receiveId:'oc_fixture',enabled:true}]};
  const sent:string[]=[];const integration=new FeishuIntegration(store,{load:async()=>settings,save:async()=>{}},{clientFactory:()=>new FeishuClient(settings,{fetch:async(url,init)=>new Response(JSON.stringify(url.includes('/auth/')?{code:0,tenant_access_token:'fixture',expire:7200}:(sent.push(String(init.body)),{code:0,data:{message_id:'om_fixture'}})),{status:200,headers:{'Content-Type':'application/json'}})})});
  try{
    await integration.restore();
    const page=await browser.newPage();await page.route('**/*',route=>route.fulfill({contentType:'text/html',body:'<form><input type="password"></form>'}));await page.goto(resources.find(r=>r.provider==='council')!.url);
    session.context=page.context();session.page=async()=>page;
    await monitor.scanResource(session,resources.find(r=>r.provider==='council')!);
    const incident=store.incidents.list(true).find(row=>row.provider==='council');assert.equal(incident?.kind,'LOGIN_REQUIRED');
    assert.match(incident!.message,/登录/);assert.equal(session.mode,'MANUAL_CONTROL');
    await integration.tick();session.mode='AUTOMATION';await monitor.scanResource(session,resources.find(r=>r.provider==='council')!);await integration.tick();assert.equal(store.incidents.list(true).length,1);
    assert.equal(sent.length,1);assert.match(sent[0],/Tower Hamlets/);assert.match(sent[0],/登录/);assert.equal(store.eventPage({provider:'feishu'}).items.find(row=>row.code==='ADMIN_DELIVERED')?.details.sent,1);
    await page.setContent('<a href="/logout">Log out</a>');session.mode='AUTOMATION';await monitor.scanResource(session,resources.find(r=>r.provider==='council')!);assert.equal(store.incidents.list(true).length,0);
    await page.setContent('<form><input type="password"></form>');await monitor.scanResource(session,resources.find(r=>r.provider==='council')!);await integration.tick();assert.equal(sent.length,2,'a new expiry after recovery must notify again');
  }finally{await integration.close();await browser.close();store.close();}
});

test('a temporary automatic login failure backs off without disabling saved credentials or hammering the login form',async t=>{
 const browser=await launch(),store=new Store(':memory:'),monitor=new Monitor(store,'.local/test-unused');
 const session=new ProviderSession('council','.local/test-unused',{load:async()=>({username:'fixture@example.invalid',password:'fixture-secret'})} as any);monitor.sessions.set('council',session);
 try{
  const context=await browser.newContext();session.context=context;session.saveSession=async()=>{};await session.restoreCredentials();let loginVisits=0;
  await context.route('**/*',route=>route.fulfill({contentType:'text/html',body:'<form><input type="password"></form>'}));const page=await context.newPage();await page.goto(resources.find(r=>r.provider==='council')!.url);session.page=async()=>page;
  await context.route(loginUrls.council,route=>{loginVisits++;return route.abort('timedout');});
  await monitor.scan('council');assert.equal(session.mode,'AUTOMATION');assert.equal(session.automaticLoginAllowed,true);assert.ok(session.loginRetryAt>=Date.now()+4*60000);
  for(let i=0;i<50;i++)await monitor.scan('council');assert.equal(loginVisits,1);assert.equal(store.incidents.list(true).find(row=>row.provider==='council')?.kind,'LOGIN_REQUIRED');
  const recovered=new Monitor(store,'.local/test-unused');recovered.restoreRuntimeState(monitor.recoveryState());assert.equal(recovered.sessions.get('council')!.loginRetryAt,session.loginRetryAt);
  await page.setContent('<a href="/logout">Log out</a>');session.mode='MANUAL_CONTROL';session.lastManualActivityAt=Date.now()-61000;
  assert.equal(await session.resumeAfterInactivity(),true);assert.equal(session.loginRetryAt,0);assert.equal(session.nextScanAt,0,'manual login recovery must clear an obsolete retry delay');
 }finally{await browser.close();store.close();}
});

test('Council Before you begin stays in handoff until a protected page returns, even after days of idle checks',async t=>{
  const browser=await launch(),store=new Store(':memory:'),monitor=new Monitor(store,'.local/test-unused');
  const council=monitor.sessions.get('council')!;
  for(const s of monitor.sessions.values())if(s!==council)s.mode='PAUSED';
  const now=t.mock.method(Date,'now',()=>Date.parse('2026-12-04T12:00:00Z'));
  try{
    const page=await browser.newPage();let visits=0;
    await page.route('**/*',route=>{visits++;return route.fulfill({contentType:'text/html',body:'<h1>Before you begin</h1>'});});
    await page.goto(resources[1].url);council.context=page.context();council.saveSession=async()=>{};
    council.vault={load:async()=>({username:'fixture@example.invalid',password:'fixture-only'})} as any;await council.restoreCredentials();
    let logins=0;
    council.signInStored=async()=>{logins++;council.automaticLoginAllowed=false;council.mode='MANUAL_CONTROL';return {kind:'MANUAL_REQUIRED',message:'fixture'};};
    await monitor.tick();
    for(const seconds of [65,130,195,86400,7*86400,13*86400]){
      now.mock.mockImplementation(()=>Date.parse('2026-12-04T12:00:00Z')+seconds*1000);
      await monitor.tick();
    }
    const events=store.eventPage({provider:'council'}).items;
    assert.equal(events.filter(e=>e.code==='LOGIN_REQUIRED').length,1);
    assert.equal(events.filter(e=>e.code==='IDLE_RESUMED').length,0);
    assert.equal(visits,1);assert.equal(logins,1);assert.equal(council.status,'LOGIN_REQUIRED');
    assert.equal(council.mode,'MANUAL_CONTROL');assert.equal(store.incidents.list(true).length,1);
    await page.setContent('<p>Loading</p>');council.nextIdleCheckAt=0;
    assert.equal(await council.resumeAfterInactivity(),false,'unknown pages do not prove a login');
    await page.setContent('<a href="/logout">Log out</a>');council.nextIdleCheckAt=0;
    await monitor.tick();
    assert.equal(council.mode,'AUTOMATION');assert.equal(store.incidents.list(true).length,0);
    assert.equal(logins,1);assert.equal(council.automaticLoginAllowed,true);
  }finally{store.close();await browser.close();}
});

test('DNS outages back off across scans, forced scans and recovery, then reset after a successful navigation',async t=>{
  const store=new Store(':memory:'),monitor=new Monitor(store,'.local/test-unused');
  const session=monitor.sessions.get('ggcb')!;let calls=0,now=Date.now();
  t.mock.method(Date,'now',()=>now);t.mock.method(console,'error',()=>{});
  const dns=async()=>{calls++;throw new Error('net::ERR_NAME_NOT_RESOLVED');};
  session.page=dns;
  try{
    for(const [i,minutes] of [1,2,4,8,16,30,30].entries()){
      await monitor.scan('ggcb');assert.equal(calls,i+1);
      assert.equal(session.nextScanAt-now,minutes*60000);
      const recovered=new Monitor(store,'.local/test-unused');recovered.restoreRuntimeState(monitor.recoveryState());
      assert.equal(recovered.sessions.get('ggcb')!.scanNotBefore,session.nextScanAt);
      now=session.nextScanAt-1;await monitor.scan('ggcb');assert.equal(calls,i+1);now++;
    }
    session.page=async()=>({locator(){throw new Error('calendar unavailable');}} as any);
    await monitor.scan('ggcb');now=session.nextScanAt;
    session.page=dns;await monitor.scan('ggcb');assert.equal(session.nextScanAt-now,60000);
  }finally{store.close();}
});

test('a cleared PlayFootball challenge needs a readable venue calendar, then resumes without refreshing it',async()=>{
  const browser=await launch(),session=new ProviderSession('playfootball','.local/test-unused');
  try{
    const page=await browser.newPage();let navigations=0;
    session.context=page.context();session.saveSession=async()=>{};
    await page.route('**/*',route=>{navigations++;return route.fulfill({contentType:'text/html',body:'<h1>Verify you are human</h1>'});});
    await page.goto(resources[2].url);session.pages.set(resources[2].id,page);
    await session.requireManual('HUMAN_VERIFICATION','fixture',page);
    session.lastManualActivityAt=Date.now()-61000;
    await page.setContent('<a href="/logout">Log out</a><p>Loading</p>');
    assert.equal(await session.resumeAfterInactivity(),false);
    await page.evaluate(()=>history.replaceState(null,'','?view=calendar#week'));
    await page.setContent('<button class="bookings-calendar-picker">Calendar</button>');session.nextIdleCheckAt=0;
    assert.equal(await session.resumeAfterInactivity(),true);
    assert.equal(await session.page(resources[2]),page);assert.equal(navigations,1);
  }finally{await browser.close();}
});

test('last read is per venue and survives rotation of failed and unreleased scans',()=>{
  const store=new Store(':memory:');
  try{
    const at=new Date('2026-12-16T23:53:59.946Z');
    store.saveScan(resources[0],{status:'PARTIAL',observations:[],summary:'fixture',coverage:[{status:'READ',date:'2026-12-17',note:'fixture'}]},at);
    for(let i=0;i<401;i++)store.saveScan(resources[0],{status:'PARTIAL',observations:[],summary:'fixture',coverage:[{status:'OUTSIDE_RELEASE_WINDOW',date:'2027-01-04',note:'fixture'}]});
    const state=new Monitor(store,'.local/test-unused').state();
    assert.equal(state.resources[0].lastReadAt,at.toISOString());
    assert.equal(state.resources[1].lastReadAt,null);
    assert.equal(state.resources[0].latest!.result.coverage[0].status,'OUTSIDE_RELEASE_WINDOW');
  }finally{store.close();}
});

test('manual Council sign-in in a separate tab reopens only the stale gate after idle, never resubmitting credentials',async()=>{
  const browser=await launch(),store=new Store(':memory:'),monitor=new Monitor(store,'.local/test-unused');
  const council=monitor.sessions.get('council')!;
  for(const s of monitor.sessions.values())if(s!==council)s.mode='PAUSED';
  try{
    const context=await browser.newContext();council.context=context;council.saveSession=async()=>{};
    let signedIn=false,visits=0,posts=0;
    await context.route('**/*',route=>{
      if(route.request().method()!=='GET')posts++;
      const entry=route.request().url()===resources[1].url;
      if(entry)visits++;
      return route.fulfill({contentType:'text/html',body:signedIn?'<a href="/logout">Log out</a>':entry?'<h1>Before you begin</h1>':'<input type="password">'});
    });
    const gate=await context.newPage();await gate.goto(resources[1].url);council.pages.set(resources[1].id,gate);
    await monitor.tick();
    const login=await context.newPage();council.manualPage=login;await login.goto(loginUrls.council);
    signedIn=true;await login.reload();await council.check();
    assert.equal(visits,1,'manual status checks never navigate');
    council.lastManualActivityAt=Date.now()-61000;await monitor.tick();
    assert.equal(visits,2);assert.equal(posts,0);assert.equal(council.status,'AUTHENTICATED');
    assert.equal(store.incidents.list(true).length,0);assert.equal(login.isClosed(),false);
  }finally{store.close();await browser.close();}
});
