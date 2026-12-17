import {execFileSync} from 'node:child_process';
import {readFile,appendFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {prepareNotification} from './card.mjs';
import {githubReader,waitForTestDeployment} from './github.mjs';
import {progressContext,progressPayload,watchProgress} from './progress.mjs';
const instance='i-2zeaydxol26pp3dxg1ak';
const region=['--region','cn-beijing','--RegionId','cn-beijing'];
export function invokeArgs(payload,command,runId,attempt,sequence) {
 if(!/^[A-Za-z0-9_-]{1,16000}$/.test(payload)||!/^c-[a-zA-Z0-9]+$/.test(command)
  ||!/^\d{1,16}$/.test(runId)||!/^\d{1,8}$/.test(attempt)
  ||(sequence!==undefined&&(!Number.isSafeInteger(sequence)||sequence<=0))) throw Error('NOTIFICATION_INVOCATION_INVALID');
 const token = `notify-${runId}-${attempt}`+(sequence===undefined?'':'-'+sequence);
 return ['ecs','InvokeCommand',...region,'--CommandId',command,'--InstanceId.1',instance,
  '--Username','huahuo-notify','--Launcher','/bin/bash','--RepeatMode','Once',
  '--ClientToken',token,'--Parameters',JSON.stringify({payload})];
}
export function verifyReceipt(row,command,invocation,payload) {
 if(row?.InstanceId!==instance||row.CommandId!==command||row.InvokeId!==invocation
  ||row.InvocationStatus!=='Success'||row.ExitCode!==0||(row.Dropped??0)!==0) throw Error('NOTIFICATION_INVOCATION_FAILED');
 const result=JSON.parse(row.Output);
 const receiptPattern=payload.progress ? /^om_[A-Za-z0-9_-]{1,128}$/ : /^wh_[A-Za-z0-9_-]+$/;
 if(result?.status!=='accepted'||result.key!==`actions:${payload.repositoryId}:${payload.runId}:${payload.attempt}`
  ||typeof result.deliveryId!=='string'||!receiptPattern.test(result.deliveryId)) throw Error('NOTIFICATION_RECEIPT_INVALID');
 return result.deliveryId;
}
function cloud(args) {
 // Do not log argv, raw responses or provider errors. They can include notification contents.
 try{return JSON.parse(execFileSync('aliyun',args,{encoding:'utf8',timeout:20000,maxBuffer:256*1024,stdio:['ignore','pipe','pipe']}));}
 catch{throw Error('NOTIFICATION_CLOUD_REQUEST_FAILED');}
}
async function deliver(data,env) {
 const encoded=Buffer.from(JSON.stringify(data)).toString('base64url');
 const command=env.AUTH_NOTIFY_COMMAND_ID;
 const response=cloud(invokeArgs(encoded,command,env.GITHUB_RUN_ID,env.GITHUB_RUN_ATTEMPT,data.progress?.sequence));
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
  if(!data.progress || data.progress.final) await appendFile(env.GITHUB_STEP_SUMMARY,`Auth elon accepted notification. Receipt: \`${receipt}\`.\n`);
  console.log('AUTH_NOTIFICATION_ACCEPTED');return;
 }
 throw Error('NOTIFICATION_INVOCATION_TIMEOUT');
}
async function main() {
 const env=process.env;
 if(env.GITHUB_EVENT_NAME!=='workflow_run'||env.GITHUB_REF!=='refs/heads/main'||!env.GH_TOKEN) throw Error('NOTIFICATION_CONTEXT_INVALID');
 const event=JSON.parse(await readFile(env.GITHUB_EVENT_PATH,'utf8'));
 if(event.repository?.full_name!==env.GITHUB_REPOSITORY)throw Error('NOTIFICATION_CONTEXT_INVALID');
 const run=event.workflow_run;
 const read=githubReader(env.GITHUB_REPOSITORY,env.GH_TOKEN);
 const live=env.NOTIFY_LIVE_PROGRESS==='true' && progressContext(run,event.repository);
 if(event.action==='in_progress') {
  if(live) await watchProgress(run,event.repository,read,data=>deliver(data,env));
  return;
 }
 const jobsPath=`/actions/runs/${run?.id}/attempts/${run?.run_attempt}/jobs?per_page=100`;
 let detail;
 const readFinal=path=>live&&path===jobsPath ? (detail??=read(path)) : read(path);
 const data=await prepareNotification(event,readFinal,{deploymentInProgress:waitForTestDeployment});
 if(!data){console.log('NOTIFICATION_NO_CHECK_RESULT');return;}
 const details=await detail?.catch(()=>null);
 const jobs=Array.isArray(details?.jobs)&&(details.total_count??details.jobs.length)===details.jobs.length ? details.jobs : null;
 await deliver(live ? progressPayload(run,jobs,data,Date.now()) : data,env);
}
if(import.meta.url===pathToFileURL(process.argv[1]??'').href){
 main().catch(()=>{console.error('AUTH_NOTIFICATION_FAILED: check the invocation status before retrying.');process.exitCode=1;});
}
