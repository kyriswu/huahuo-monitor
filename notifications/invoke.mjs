import {execFileSync} from 'node:child_process';
import {readFile,appendFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {prepareNotification} from './card.mjs';
const instance='i-2zeaydxol26pp3dxg1ak';
const region=['--region','cn-beijing','--RegionId','cn-beijing'];
export function invokeArgs(payload,command,runId,attempt) {
 if(!/^[A-Za-z0-9_-]{1,16000}$/.test(payload)||!/^c-[a-zA-Z0-9]+$/.test(command)
  ||!/^\d{1,16}$/.test(runId)||!/^\d{1,8}$/.test(attempt)) throw Error('NOTIFICATION_INVOCATION_INVALID');
 return ['ecs','InvokeCommand',...region,'--CommandId',command,'--InstanceId.1',instance,
  '--Username','huahuo-notify','--Launcher','/bin/bash','--RepeatMode','Once',
  '--ClientToken',`notify-${runId}-${attempt}`,'--Parameters',JSON.stringify({payload})];
}
export function verifyReceipt(row,command,invocation,payload) {
 if(row?.InstanceId!==instance||row.CommandId!==command||row.InvokeId!==invocation
  ||row.InvocationStatus!=='Success'||row.ExitCode!==0||(row.Dropped??0)!==0) throw Error('NOTIFICATION_INVOCATION_FAILED');
 const result=JSON.parse(row.Output);
 if(result?.status!=='accepted'||result.key!==`actions:${payload.repositoryId}:${payload.runId}:${payload.attempt}`
  ||typeof result.deliveryId!=='string'||!/^wh_[A-Za-z0-9_-]+$/.test(result.deliveryId)) throw Error('NOTIFICATION_RECEIPT_INVALID');
 return result.deliveryId;
}
function cloud(args) {
 // Do not log argv, raw responses or provider errors. They can include notification contents.
 try{return JSON.parse(execFileSync('aliyun',args,{encoding:'utf8',timeout:20000,maxBuffer:256*1024,stdio:['ignore','pipe','pipe']}));}
 catch{throw Error('NOTIFICATION_CLOUD_REQUEST_FAILED');}
}
async function readBounded(response,limit) {
 const chunks=[];let size=0;
 try {for await(const chunk of response.body??[]){size+=chunk.byteLength;if(size>limit)throw Error('limit');chunks.push(chunk);}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
 } finally {await response.body?.cancel().catch(()=>undefined);}
}
async function main() {
 const env=process.env;
 if(env.GITHUB_EVENT_NAME!=='workflow_run'||env.GITHUB_REF!=='refs/heads/main'||!env.GH_TOKEN) throw Error('NOTIFICATION_CONTEXT_INVALID');
 const event=JSON.parse(await readFile(env.GITHUB_EVENT_PATH,'utf8'));
 if(event.repository?.full_name!==env.GITHUB_REPOSITORY)throw Error('NOTIFICATION_CONTEXT_INVALID');
 const read=async path=>{
  const response=await fetch(`https://api.github.com/repos/${env.GITHUB_REPOSITORY}${path}`,{
   headers:{Accept:'application/vnd.github+json',Authorization:`Bearer ${env.GH_TOKEN}`,'X-GitHub-Api-Version':'2022-11-28'},
   redirect:'error',signal:AbortSignal.timeout(10000),
  });
  if(!response.ok){await response.body?.cancel();throw Error('NOTIFICATION_GITHUB_READ_FAILED');}
  return readBounded(response,2*1024*1024);
 };
 const data=await prepareNotification(event,read);
 const encoded=Buffer.from(JSON.stringify(data)).toString('base64url');
 const command=env.AUTH_NOTIFY_COMMAND_ID;
 const response=cloud(invokeArgs(encoded,command,env.GITHUB_RUN_ID,env.GITHUB_RUN_ATTEMPT));
 const invocation=response.InvokeId;
 if(typeof invocation!=='string'||!/^t-[a-zA-Z0-9]+$/.test(invocation))throw Error('NOTIFICATION_INVOCATION_INVALID');
 console.log('Notification invocation: '+invocation);
 const deadline=Date.now()+90000;
 while(Date.now()<deadline){
  await new Promise(resolve=>setTimeout(resolve,3000));
  const result=cloud(['ecs','DescribeInvocationResults',...region,'--CommandId',command,'--InstanceId',instance,
   '--InvokeId',invocation,'--ContentEncoding','PlainText','--MaxResults','1']);
  const rows=result.Invocation?.InvocationResults?.InvocationResult??[];
  if(!Array.isArray(rows)||rows.length>1)throw Error('NOTIFICATION_INVOCATION_INVALID');
  if(!rows.length)continue;
  const row=rows[0];
  if(row.InstanceId!==instance||row.CommandId!==command||row.InvokeId!==invocation)throw Error('NOTIFICATION_INVOCATION_INVALID');
  if(['Pending','Running','Stopping'].includes(row.InvocationStatus))continue;
  const receipt=verifyReceipt(row,command,invocation,data);
  await appendFile(env.GITHUB_STEP_SUMMARY,`Auth elon accepted notification. Receipt: \`${receipt}\`.\n`);
  console.log('AUTH_NOTIFICATION_ACCEPTED');return;
 }
 throw Error('NOTIFICATION_INVOCATION_TIMEOUT');
}
if(import.meta.url===pathToFileURL(process.argv[1]??'').href){
 main().catch(()=>{console.error('AUTH_NOTIFICATION_FAILED: check the invocation status before retrying.');process.exitCode=1;});
}
