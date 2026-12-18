import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {createHash} from 'node:crypto';
import {readFile,writeFile,rm,mkdtemp,mkdir,readdir} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';

test('Windows ZIP: Edge, isolated service, tray lifecycle, storage and integrity',{timeout:240000},async t=>{
  const repo=resolve(import.meta.dirname,'..');
  const version=JSON.parse(await readFile(join(repo,'package.json'))).version;
  const name='PitchReserve-v'+version+'-win-x64.zip';
  const zip=join(repo,'dist',name);
  const digest=createHash('sha256').update(await readFile(zip)).digest('hex');
  assert.equal((await readFile(join(repo,'dist/SHA256SUMS.txt'),'ascii')).trim(),digest+'  '+name);
  const temp=await mkdtemp(join(tmpdir(),'pitch-zip-'));
  const dir=join(temp,'球场 便携版'),data=join(temp,'用户 数据');
  const exe=join(dir,'PitchReserve.exe'),app=join(dir,'app');
  const env={...process.env,PITCH_DATA_DIR:data,PITCH_HOST:'invalid',PORT:'invalid',PITCH_PUBLIC_ORIGIN:'invalid',
    NODE_OPTIONS:'--invalid-inherited-option',PITCH_BROWSER_EXECUTABLE:'invalid'};
  const launch=(...args)=>spawn(exe,['--background',...args],{env,cwd:temp,stdio:'ignore',windowsHide:true});
  const result=async child=>{
    if(child.exitCode===null)await once(child,'exit',{signal:AbortSignal.timeout(40000)});
    return child.exitCode;
  };
  let child,browser;
  const start=async()=>{
    child=launch('--paused');
    const deadline=Date.now()+90000;
    while(Date.now()<deadline&&child.exitCode===null){
      let info,health;
      try{
        info=JSON.parse(await readFile(join(data,'server.json')));
        assert.equal(info.host,'127.0.0.1');
        assert.ok(Number.isInteger(info.port));
        health=await (await fetch('http://127.0.0.1:'+info.port+'/api/health',{signal:AbortSignal.timeout(1000)})).json();
      }catch(error){if(error.code==='ERR_ASSERTION')throw error;await wait(150);continue;}
      assert.deepEqual(info.lanUrls,[]);
      assert.deepEqual(info.allowedSubnets,[]);
      assert.equal(health.ok,true);assert.equal(health.pid,info.pid);
      return 'http://127.0.0.1:'+info.port;
    }
    assert.fail('Packaged launcher not ready, exit code '+child.exitCode);
  };
  const stop=async()=>{
    assert.equal(await result(launch('--stop')),0);
    assert.equal(await result(child),0);
  };
  try{
    await mkdir(dir);
    execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
      "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.IO.Compression.FileSystem;[IO.Compression.ZipFile]::ExtractToDirectory($env:PITCH_ZIP,$env:PITCH_OUT)"],
      {env:{...process.env,PITCH_ZIP:zip,PITCH_OUT:dir},windowsHide:true});
    assert.deepEqual((await readdir(dir)).sort(),['PitchReserve.exe','README.txt','app']);
    const {chromium}=createRequire(join(app,'package.json'))('playwright');
    const base=await start();
    const state=async origin=>(await fetch(origin+'/api/state')).json();
    const before=await state(base);
    assert.equal(before.resources.length,4);
    assert.equal(before.policy.autoHold,false);
    assert.ok(before.providers.every(p=>p.mode==='PAUSED'));
    assert.equal(await result(launch('--paused')),0);
    assert.ok((await state(base)).csrf===before.csrf,'duplicate launch must reuse the service');
    assert.equal((await fetch(base+'/api/state',{headers:{Origin:'https://untrusted.invalid'}})).status,403);
    assert.equal((await fetch(base+'/api/shutdown',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})).status,403);
    for(const path of ['/app/node.exe','/server.json','/monitor.sqlite','/src/server.ts']){
      assert.ok([403,404].includes((await fetch(base+path)).status),'private path '+path);
    }
    t.diagnostic('ZIP verified. Loopback, single instance, Origin, CSRF and private paths passed.');
    browser=await chromium.launch({channel:'msedge',headless:true,chromiumSandbox:true});
    const page=await browser.newPage();
    const errors=[];
    page.on('pageerror',error=>errors.push(error.name));
    await page.route('**/*',route=>route.request().url().startsWith(base+'/')?route.continue():route.abort());
    await page.goto(base);
    await page.locator('.provider').last().waitFor({state:'attached'});
    await page.getByRole('tab',{name:'监测偏好'}).click();
    await page.locator('#lookahead').selectOption('14d');
    await page.locator('#policy-save').click();
    await page.waitForFunction(()=>document.querySelector('#message')?.textContent?.includes('已保存'));
    assert.equal((await state(base)).policy.lookahead,'14d');
    await page.getByRole('tab',{name:'通知列表'}).click();
    await page.locator('#feishu-form').evaluate(el=>el.closest('details')?.setAttribute('open',''));
    const dummy='fixture-'+crypto.randomUUID();
    await page.locator('#feishu-app-id').fill('cli_e2e_fixture');
    await page.locator('#feishu-app-secret').fill(dummy);
    await page.locator('#feishu-add-recipient').click();
    const recipient=page.locator('#feishu-recipients .recipient-row').last();
    await recipient.locator('[data-recipient-name]').fill('Test');
    await recipient.locator('[data-recipient-id]').fill('ou_e2e_fixture');
    await page.locator('#feishu-enabled').uncheck();
    await page.locator('#feishu-admin-enabled').uncheck();
    const response=page.waitForResponse(base+'/api/feishu/settings',{timeout:65000});
    await page.locator('#feishu-save').click();
    const settings=await response;
    if(!settings.ok())assert.fail('Settings rejected: '+settings.status()+' '+(await settings.json()).error);
    await page.locator('#feishu-error').filter({hasText:'已加密保存'}).waitFor();
    assert.equal((await state(base)).feishu.hasSecret,true);
    assert.ok(!(await readFile(join(data,'integrations','feishu.json'),'utf8')).includes(dummy));
    assert.deepEqual(errors,[]);
    await browser.close();browser=undefined;
    await stop();
    await assert.rejects(fetch(base+'/api/health',{signal:AbortSignal.timeout(2000)}));
    const restarted=await start();
    const saved=await state(restarted);
    assert.equal(saved.policy.lookahead,'14d');
    assert.equal(saved.feishu.hasSecret,true);
    assert.ok(!JSON.stringify(saved).includes(dummy));
    assert.ok(saved.csrf!==before.csrf);
    await stop();
    t.diagnostic('Edge UI, DPAPI, persistence, shutdown and restart passed.');
    const file=join(app,'public','app.js');
    const original=await readFile(file);
    await writeFile(file,'changed');
    assert.equal(await result(launch('--paused')),1);
    await writeFile(file,original);
    await writeFile(join(app,'extra.txt'),'unexpected');
    assert.equal(await result(launch('--paused')),1);
    await rm(join(app,'extra.txt'));
    await rm(file);
    assert.equal(await result(launch('--paused')),1);
    t.diagnostic('Changed, injected and missing files rejected. Tested SHA256 '+digest);
  }finally{
    await browser?.close();
    if(child?.exitCode===null)await stop();
    await rm(temp,{recursive:true,force:true,maxRetries:5,retryDelay:300});
  }
});
