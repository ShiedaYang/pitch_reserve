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
