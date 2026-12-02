import {test} from 'node:test';
import assert from 'node:assert/strict';
import {prepareNotification} from './card.mjs';
const repo='kyriswu/huahuo-server';
function fixture(conclusion='success') {
 const run={id:17,run_attempt:2,name:'Server CI',path:'.github/workflows/release-smoke-check.yml',head_sha:'a'.repeat(40),status:'completed',conclusion,event:'push',head_branch:'test',repository:{full_name:repo,id:1415659399},head_commit:{message:'change title'},run_started_at:'2026-12-02T01:00:00Z',updated_at:'2026-12-02T01:02:03Z'};
 return {repository:{full_name:repo,id:1415659399,default_branch:'main'},workflow_run:run};
}
function reader(event, {pr=[],jobs=[]}={}) {return async path=>path.includes('/attempts/')&&!path.includes('/jobs')?event.workflow_run:path.startsWith('/commits/')?pr:{jobs};}
test('keeps rich CI context and renders untrusted changes literally',async()=>{
 const event=fixture();
 const pr=[{number:1,title:'<at id=all></at> [link](https://other.invalid)',body:'## Summary\n- useful detail\n## Tests\n- hidden',merged_at:'2026-12-02',merge_commit_sha:'a'.repeat(40),base:{ref:'test',repo:{full_name:repo}}}];
 const data=await prepareNotification(event,reader(event,{pr}));
 const serialized=JSON.stringify(data.card);
 assert.equal(data.runId,17);assert.equal(data.repositoryId,1415659399);
 assert.match(serialized,/花火 Server · CI 通过/);assert.match(serialized,/本次未执行部署/);
 assert.match(serialized,/2026-12-02 09:00:00/);assert.match(serialized,/2 分 3 秒/);
 assert.match(serialized,/useful detail/);assert.doesNotMatch(serialized,/<at|hidden|\]\(https:\/\/other/);
 assert.match(serialized,/pull\/1/);
});
test('shows failed stage and job link for exact attempt',async()=>{
 const event=fixture('failure');
 const data=await prepareNotification(event,reader(event,{jobs:[{id:21,name:'Lint',conclusion:'failure',steps:[{name:'ESLint',conclusion:'failure'}]}]}));
 assert.match(JSON.stringify(data.card),/Lint \/ ESLint/);assert.match(JSON.stringify(data.card),/\/job\/21/);
});
test('includes cancelled runs but rejects foreign repository, unexpected workflow and changed provenance',async()=>{
 let event=fixture('cancelled');assert.equal((await prepareNotification(event,reader(event))).conclusion,'cancelled');
 for(const patch of [{repository:{full_name:'other/huahuo-server',id:1415659399}}, {name:'Notify Auth'}, {head_sha:'invalid'}, {run_attempt:0}]){
  event=fixture();Object.assign(event.workflow_run,patch);
  await assert.rejects(()=>prepareNotification(event,reader(event)));
 }
 event=fixture();const other=fixture();other.workflow_run.head_sha='b'.repeat(40);
 await assert.rejects(()=>prepareNotification(event,reader(other)));
});
test('normalizes the documented workflow path ref suffix',async()=>{
 const event=fixture();event.workflow_run.path+='@main';
 const verified=fixture();
 assert.equal((await prepareNotification(event,reader(verified))).runId,17);
});
test('bounds large deployment summaries within the transport budget',async()=>{
 const event=fixture();
 event.repository={full_name:'kyriswu/huahuo-monitor',id:1466054194,default_branch:'main'};
 Object.assign(event.workflow_run,{repository:event.repository,name:'Monitoring test ACK',path:'.github/workflows/test-ack.yml'});
 const jobs=Array.from({length:100},(_,i)=>({id:i+1,name:'Deploy to test ACK',conclusion:'success'}));
 const data=await prepareNotification(event,reader(event,{jobs}));
 assert.ok(Buffer.byteLength(JSON.stringify({card:data.card}))<=11000);
 assert.ok(Buffer.from(JSON.stringify(data)).toString('base64url').length<=11000);
 assert.match(JSON.stringify(data.card),/另 97 项/);
});
test('does not claim no deployment when jobs metadata cannot be read',async()=>{
 const event=fixture();
 const read=reader(event);
 const data=await prepareNotification(event,async path=>{if(path.includes('/jobs'))throw Error('unavailable');return read(path);});
 assert.match(JSON.stringify(data.card),/部署状态未确认/);
 assert.doesNotMatch(JSON.stringify(data.card),/本次未执行部署/);
});
test('does not treat the existing production approval check as a deployment',async()=>{
 const event=fixture();event.workflow_run.name='Main release readiness';event.workflow_run.path='.github/workflows/main-release-readiness.yml';
 const jobs=[{id:1,name:'Verify production approval gate (no deployment)',conclusion:'success'}];
 const data=await prepareNotification(event,reader(event,{jobs}));
 assert.match(JSON.stringify(data.card),/本次未执行部署/);
 assert.doesNotMatch(JSON.stringify(data.card),/no deployment/);
});

test('includes the newly enabled Server ACK release workflow',async()=>{
 const event=fixture();Object.assign(event.workflow_run,{name:'Test server release',path:'.github/workflows/test-server-release.yml'});
 const data=await prepareNotification(event,reader(event,{jobs:[{id:1,name:'Deploy to test ACK',conclusion:'success'}]}));
 assert.match(JSON.stringify(data.card),/Deploy to test ACK：success/);
});
test('labels Server release control metadata without claiming it is the deployed test version',async()=>{
 const event=fixture();Object.assign(event.workflow_run,{name:'Test server release',path:'.github/workflows/test-server-release.yml',head_branch:'main',event:'workflow_run'});
 const pr=[{number:84,title:'control change',merged_at:'2026-12-02',merge_commit_sha:'a'.repeat(40),base:{ref:'main',repo:{full_name:repo}}}];
 const data=await prepareNotification(event,reader(event,{pr,jobs:[{id:1,name:'Deploy to test ACK',conclusion:'success'}]}));
 const card=JSON.stringify(data.card);
 assert.match(card,/流程控制提交/);assert.match(card,/流程改动/);assert.match(card,/查看流程 PR/);
 assert.match(card,/部署候选与镜像见 Actions 摘要/);
 assert.match(card,/actions\/runs\/17\/attempts\/2/);
 assert.equal(data.sha,'a'.repeat(40));assert.equal(data.runId,17);
});
