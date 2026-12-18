import {spawn} from 'node:child_process';
import {join} from 'node:path';
// Secrets travel through stdin/stdout pipes, never command arguments or logs.
// DPAPI CurrentUser binds ciphertext to the Windows account. No key file exists.
export async function dpapi(operation:'Protect'|'Unprotect',input:Buffer,provider:string):Promise<Buffer> {
  if(process.platform!=='win32')throw new Error('本地凭据加密需要 Windows');
  if(!process.env.SystemRoot||!/^[a-zA-Z0-9_-]+$/.test(provider)||!['Protect','Unprotect'].includes(operation))
    throw new Error('Windows 加密参数无效');
  const powershell=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const script=`$ErrorActionPreference='Stop'; try { Add-Type -AssemblyName System.Security; $inputBytes=[Convert]::FromBase64String([Console]::In.ReadToEnd()); $entropy=[Text.Encoding]::UTF8.GetBytes('pitch-reserve:v1:${provider}'); $result=[Security.Cryptography.ProtectedData]::${operation}($inputBytes,$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Out.Write([Convert]::ToBase64String($result)); } catch { exit 1 }`;
  return new Promise((resolve,reject)=>{
    const child=spawn(powershell,['-NoProfile','-NonInteractive','-Command',script],{windowsHide:true,stdio:['pipe','pipe','pipe']});
    const chunks:Buffer[]=[];let size=0;
    const fail=()=>reject(new Error('本地凭据加密存储不可用，请重新保存账号'));
    // A cold Windows PowerShell start alone can take more than 25 seconds.
    const timer=setTimeout(()=>{child.kill();reject(new Error('Windows 本地加密服务超时，请稍后重试'));},60000);
    child.on('error',()=>{clearTimeout(timer);fail();});
    child.stdout.on('data',(chunk:Buffer)=>{size+=chunk.length;if(size>32768){child.kill();fail();}else chunks.push(chunk);});
    child.stderr.resume();child.stdin.on('error',()=>{});
    child.on('close',code=>{clearTimeout(timer);if(code!==0){fail();return;}const encoded=Buffer.concat(chunks).toString('ascii').trim();if(!encoded || !/^[A-Za-z0-9+/=]+$/.test(encoded)){fail();return;}resolve(Buffer.from(encoded,'base64'));});
    child.stdin.end(input.toString('base64'));
  });
}
