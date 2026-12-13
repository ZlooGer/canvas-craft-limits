import {spawn} from 'node:child_process';
import {join} from 'node:path';
const script=String.raw`
$ErrorActionPreference='Stop'
[Console]::InputEncoding=[Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
try {
 $null=[Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime]
 $null=[Windows.Data.Xml.Dom.XmlDocument,Windows.Data.Xml.Dom.XmlDocument,ContentType=WindowsRuntime]
 $notifier=[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('electron.app.CanvasTTY')
 while($null -ne ($line=[Console]::ReadLine())) {
  $request=$line|ConvertFrom-Json
  try {
   if($notifier.Setting.ToString() -ne 'Enabled'){throw 'Notifications disabled'}
   $xml=[Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)
   $texts=$xml.GetElementsByTagName('text')
   $null=$texts.Item(0).AppendChild($xml.CreateTextNode([string]$request.title))
   $null=$texts.Item(1).AppendChild($xml.CreateTextNode([string]$request.body))
   $toast=[Windows.UI.Notifications.ToastNotification]::new($xml)
   $toast.Tag=[string]$request.tag
   $toast.Group='agent-limits'
   $notifier.Show($toast)
   [Console]::WriteLine((@{seq=$request.seq;accepted=$true;setting='Enabled'}|ConvertTo-Json -Compress))
  } catch {[Console]::WriteLine((@{seq=$request.seq;error='windows-toast-rejected'}|ConvertTo-Json -Compress))}
 }
} catch {[Console]::WriteLine('{"seq":0,"error":"windows-toast-unavailable"}');exit 1}
`;
export function createWindowsToastSender({spawnProcess=spawn,platform=process.platform,timeoutMs=10000}={}){
 const pending=new Map();let child=null,closed=false,seq=0;
 function fail(current){
  if(child!==current)return;child=null;
  for(const entry of pending.values()){clearTimeout(entry.timer);entry.reject(new Error('Windows notification unavailable'))}pending.clear();current.kill();
 }
 function ensure(){
  if(child)return child;
  const program=join(process.env.SystemRoot||'C:/Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  const current=spawnProcess(program,['-NoLogo','-NoProfile','-NonInteractive','-Command',script],{windowsHide:true,stdio:['pipe','pipe','pipe']});child=current;let buffer='';
  current.stdout.setEncoding('utf8').on('data',chunk=>{
   buffer+=chunk;if(buffer.length>65536){fail(current);return}
   while(buffer.includes('\n')){
    const at=buffer.indexOf('\n'),line=buffer.slice(0,at);buffer=buffer.slice(at+1);let reply;try{reply=JSON.parse(line)}catch{fail(current);return}
    if(reply.seq===0){fail(current);return}const entry=pending.get(reply.seq);if(!entry)continue;pending.delete(reply.seq);clearTimeout(entry.timer);
    reply.accepted===true?entry.resolve({accepted:true,setting:reply.setting}):entry.reject(new Error('Windows rejected notification'));
   }
  });
  current.stderr.on('data',()=>{});current.on('error',()=>fail(current));current.on('exit',()=>fail(current));current.stdin.on('error',()=>fail(current));return current;
 }
 return {
  send(note){
   if(closed||platform!=='win32')return Promise.reject(new Error('Windows notification unavailable'));
   if(!note||typeof note.title!=='string'||!note.title||note.title.length>160||typeof note.body!=='string'||note.body.length>1024||!/^[-a-zA-Z0-9]{1,16}$/.test(note.tag))return Promise.reject(new Error('Invalid notification'));
   // shortcut: at most 64 outstanding toasts; reject/report overload, never grow without bound.
   if(pending.size>=64)return Promise.reject(new Error('Windows notification queue full'));
   let current;try{current=ensure()}catch{return Promise.reject(new Error('Windows notification unavailable'))}
   return new Promise((resolve,reject)=>{
    const id=++seq,timer=setTimeout(()=>fail(current),timeoutMs);pending.set(id,{resolve,reject,timer});current.stdin.write(JSON.stringify({seq:id,title:note.title,body:note.body,tag:note.tag})+'\n');
   });
  },
  close(){closed=true;if(child)fail(child)}
 };
}
