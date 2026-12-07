import {test} from 'node:test';
import assert from 'node:assert/strict';
import {prepareNotification} from './card.mjs';
const repo='kyriswu/huahuo-server';
function fixture(conclusion='success') {
 const run={id:17,run_attempt:2,name:'Server CI',path:'.github/workflows/release-smoke-check.yml',head_sha:'a'.repeat(40),status:'completed',conclusion,event:'push',head_branch:'test',repository:{full_name:repo,id:1415659399},head_commit:{message:'change title'},run_started_at:'2026-12-02T01:00:00Z',updated_at:'2026-12-02T01:02:03Z'};
 return {repository:{full_name:repo,id:1415659399,default_branch:'main'},workflow_run:run};
}
function reader(event, {pr=[],jobs=[],commit=null}={}) {return async path=>path.includes('/attempts/')&&!path.includes('/jobs')?event.workflow_run:path.startsWith('/commits/')?(path.includes('/pulls?')?pr:commit):{jobs};}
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
test('shows the source branch for an exact merged test CI commit',async()=>{
 const event=fixture();
 const pr=[{number:124,title:'login update',merged_at:'2026-12-07',merge_commit_sha:event.workflow_run.head_sha,
  base:{ref:'test',repo:{full_name:repo}},head:{ref:'codex/update_Login_code'}}];
 const data=await prepareNotification(event,reader(event,{pr}));
 assert.equal(data.card.header.subtitle.content,'分支：origin-test <- origin/codex/update_Login_code');
});
test('labels direct test pushes local/test, but does not invent a source when PR lookup fails',async()=>{
 const event=fixture();
 assert.equal((await prepareNotification(event,reader(event))).card.header.subtitle.content,'分支：origin-test <- local/test');
 const fallback=reader(event);
 const data=await prepareNotification(event,async path=>{if(path.startsWith('/commits/'))throw Error('offline');return fallback(path);});
 assert.equal(data.card.header.subtitle.content,'分支：origin-test <- 来源未确认');
});
test('keeps the local source branch when a local merge is pushed to origin test',async()=>{
 const event=fixture();
 const commit={sha:event.workflow_run.head_sha,parents:[{sha:'b'.repeat(40)},{sha:'c'.repeat(40)}],
  commit:{message:"Merge branch 'codex/update_Login_code' into test"}};
 const data=await prepareNotification(event,reader(event,{commit}));
 assert.equal(data.card.header.subtitle.content,'分支：origin-test <- local/codex/update_Login_code');
});
test('keeps the remote endpoint for a locally pushed remote-tracking merge',async()=>{
 const event=fixture();
 const commit={sha:event.workflow_run.head_sha,parents:[{sha:'b'.repeat(40)},{sha:'c'.repeat(40)}],
  commit:{message:"Merge remote-tracking branch 'origin/codex/update_Login_code' into test"}};
 const data=await prepareNotification(event,reader(event,{commit}));
 assert.equal(data.card.header.subtitle.content,'分支：origin-test <- origin/codex/update_Login_code');
});
test('does not treat an ordinary commit message as a merge source',async()=>{
 const event=fixture();
 const commit={sha:event.workflow_run.head_sha,parents:[{sha:'b'.repeat(40)}],
  commit:{message:"Merge branch 'codex/update_Login_code' into test"}};
 const data=await prepareNotification(event,reader(event,{commit}));
 assert.equal(data.card.header.subtitle.content,'分支：origin-test <- local/test');
});
function releaseFixture() {
 const event=fixture('failure');
 Object.assign(event.workflow_run,{name:'Test server release',path:'.github/workflows/test-server-release.yml',head_branch:'main',event:'workflow_run'});
 const target='b'.repeat(40);
 const jobs=[{id:31,run_id:17,head_sha:event.workflow_run.head_sha,name:'Check test deployment eligibility',conclusion:'success'},
  {id:32,name:'Deploy to test ACK',conclusion:'failure',steps:[{name:'migrate 数据库预检失败',conclusion:'failure'}]}];
 const pr={number:124,title:'login update',body:'## Summary\n- actual business change',merged_at:'2026-12-07',merge_commit_sha:target,
  base:{ref:'test',repo:{full_name:repo}},head:{ref:'codex/update_Login_code'}};
 const record={status:'candidate-verified',controlSha:event.workflow_run.head_sha,targetSha:target,deploy:true};
 const logs='2026-12-07T10:50:08.8100662Z '+JSON.stringify(record)+'\n';
 const read=async path=>{
  if(path===`/actions/runs/17/attempts/2`)return event.workflow_run;
  if(path===`/actions/runs/17/attempts/2/jobs?per_page=100`)return {jobs};
  if(path===`/actions/jobs/31/logs`)return logs;
  if(path===`/commits/${target}/pulls?per_page=100`)return [pr];
  if(path===`/commits/${target}`)return {sha:target,commit:{message:'actual business change'}};
  throw Error('Unexpected API path '+path);
 };
 return {event,target,jobs,pr,logs,record,read};
}
test('uses the release attempt candidate SHA and its PR rather than current test or main metadata',async()=>{
 const {event,target,read}=releaseFixture();
 const data=await prepareNotification(event,read);
 const card=JSON.stringify(data.card);
 assert.equal(data.card.header.subtitle.content,'分支：origin-test <- origin/codex/update_Login_code');
 assert.match(card,/测试环境发布 失败/);assert.match(card,/候选提交\*\* bbbbbbb/);
 assert.match(card,/actual business change/);assert.match(card,/pull\/124/);assert.match(card,/数据库预检失败/);
 assert.doesNotMatch(card,/main|aaaaaaa|流程控制|流程改动|查看流程 PR/);
 // Sender identity remains tied to the verified workflow run, not to display metadata.
 assert.equal(data.sha,event.workflow_run.head_sha);assert.equal(data.runId,17);
 assert.equal(target.length,40);
});
test('uses local/test and the actual commit message for a direct-push release',async()=>{
 const {event,target,read}=releaseFixture();
 const data=await prepareNotification(event,async path=>path===`/commits/${target}/pulls?per_page=100`?[]:read(path));
 assert.equal(data.card.header.subtitle.content,'分支：origin-test <- local/test');
 assert.match(JSON.stringify(data.card),/actual business change/);
});
test('does not substitute the control SHA when candidate logs are missing, mismatched or ambiguous',async()=>{
 const {event,read,record}=releaseFixture();
 for(const logs of [null,'unavailable',JSON.stringify({...record,controlSha:'c'.repeat(40)}),
  '2026-12-07T10:50:08Z '+JSON.stringify(record)+'\n2026-12-07T10:50:09Z '+JSON.stringify({...record,targetSha:'c'.repeat(40)})]) {
  const data=await prepareNotification(event,async path=>{if(path.endsWith('/logs')){if(logs===null)throw Error('offline');return logs;}return read(path);});
  const card=JSON.stringify(data.card);
  assert.equal(data.card.header.subtitle.content,'分支：origin-test <- 来源未确认');
  assert.match(card,/候选提交\*\* 未确认/);assert.doesNotMatch(card,/main|aaaaaaa|local\/test/);
 }
});
test('never reads candidate logs from another run or an unrelated job',async()=>{
 const {event,read,jobs}=releaseFixture();
 jobs[0].run_id=999;
 const data=await prepareNotification(event,read);
 assert.match(JSON.stringify(data.card),/候选提交\*\* 未确认/);
});
