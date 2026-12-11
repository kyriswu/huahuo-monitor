import {test} from 'node:test';
import assert from 'node:assert/strict';
import {prepareNotification} from './card.mjs';
const repo='kyriswu/huahuo-server';
function fixture(conclusion='success') {
 const run={id:17,run_attempt:2,workflow_id:418996786,name:'Server CI',path:'.github/workflows/release-smoke-check.yml',head_sha:'a'.repeat(40),status:'completed',conclusion,event:'push',head_branch:'test',repository:{full_name:repo,id:1415659399},head_commit:{message:'change title'},run_started_at:'2026-12-02T01:00:00Z',updated_at:'2026-12-02T01:02:03Z'};
 return {repository:{full_name:repo,id:1415659399,default_branch:'main'},workflow_run:run};
}
function reader(event, {pr=[],jobs=[],commit=null,ciRuns=[]}={}) {return async path=>path.includes('/attempts/')&&!path.includes('/jobs')?event.workflow_run:path.startsWith('/commits/')?(path.includes('/pulls?')?pr:commit):path.startsWith('/actions/workflows/')?{workflow_runs:ciRuns}:{jobs};}
function fieldValue(data, label) {
 const elements = data.card.body.elements;
 const heading = '**'+label+'**';
 const index = elements.findIndex(element=>element.tag==='markdown' && element.content===heading);
 if (index >= 0) return elements[index+1].text.content;
 const grid = elements.find(element=>element.tag==='column_set');
 return grid?.columns.find(column=>column.elements[0].content===heading)?.elements[1].text.content;
}
function branchSubtitle(data) {
 return data.card.header.subtitle?.content?.replace(/^分支：/u,'');
}
test('keeps CI evidence and shows only the verified PR change summary as plain text',async()=>{
 const event=fixture();
 const pr=[{number:1,title:'<at id=all></at> [link](https://other.invalid)',body:'## Summary\n- useful detail\n## Tests\n- hidden',merged_at:'2026-12-02',merge_commit_sha:'a'.repeat(40),base:{ref:'test',repo:{full_name:repo}}}];
 const data=await prepareNotification(event,reader(event,{pr}));
 const serialized=JSON.stringify(data.card);
 assert.equal(data.runId,17);assert.equal(data.repositoryId,1415659399);
 assert.deepEqual(data.card.header.text_tag_list.map(tag=>[tag.text.content,tag.color]),[['huahuo-server','neutral'],['test','blue']]);
 assert.match(serialized,/花火服务端 · 检查通过/);assert.doesNotMatch(serialized,/部署状态/);
 assert.equal(fieldValue(data,'本次变更'),'useful detail');
 assert.match(serialized,/2 分 3 秒/);
 assert.doesNotMatch(serialized,/<at|hidden|\]\(https:\/\/other/);
 assert.match(serialized,/\[Actions\]\(/);
 assert.match(serialized,/\[PR #1\]\(https:\/\/github\.com\/kyriswu\/huahuo-server\/pull\/1\)/);
});

test('uses the exact commit subject for direct pushes and never borrows a different revision',async()=>{
 const event=fixture('failure');
 const commit={sha:event.workflow_run.head_sha,commit:{message:'调整导出接口校验\n\n内部附注'}};
 const exact=await prepareNotification(event,reader(event,{commit}));
 assert.equal(fieldValue(exact,'本次变更'),'调整导出接口校验');
 const different=await prepareNotification(event,reader(event,{commit:{...commit,sha:'b'.repeat(40)}}));
 assert.equal(fieldValue(different,'本次变更'),undefined);
});

test('uses the original run title when the PR has moved to a newer revision',async()=>{
 const event=fixture();
 Object.assign(event.workflow_run,{event:'pull_request',head_branch:'codex/export',
  display_title:'检查并测试服务端代码 · 调整现有导出状态'});
 const pr=[{number:12,title:'新增后续功能',body:'## 改动\n- 不属于本次检查的后续功能',
  base:{ref:'test',repo:{full_name:repo}},head:{ref:'codex/export',sha:'b'.repeat(40)}}];
 const data=await prepareNotification(event,reader(event,{pr}));
 assert.equal(fieldValue(data,'本次变更'),'调整现有导出状态');
 assert.doesNotMatch(JSON.stringify(data.card),/后续功能/);
});
test('uses the checked commit author without printing the short Server SHA',async()=>{
 const event=fixture();
 event.workflow_run.actor={login:'retry-operator'};
 const commit={sha:event.workflow_run.head_sha,author:{login:'original-author'},
  committer:{login:'merge-operator'},commit:{author:{name:'Display name',email:'hidden@example.test'}}};
 const data=await prepareNotification(event,reader(event,{commit}));
 const card=JSON.stringify(data.card);
 assert.equal(data.card.header.title.content,'花火服务端 · 检查通过');
 assert.equal(fieldValue(data,'提交人'),'original-author');
 assert.equal(fieldValue(data,'提交'),undefined);
 assert.doesNotMatch(card,/aaaaaaa|部署状态|retry-operator|merge-operator|hidden@example.test/);
 assert.equal(data.sha,event.workflow_run.head_sha);
});

test('uses a display name only from the exact commit and never guesses an author',async()=>{
 const event=fixture();
 const sha=event.workflow_run.head_sha;
 const data=await prepareNotification(event,reader(event,{commit:{sha,commit:{author:{name:'花火测试'}}}}));
 assert.equal(fieldValue(data,'提交人'),'花火测试');
 const mismatch=await prepareNotification(event,reader(event,{commit:{sha:'b'.repeat(40),author:{login:'other-commit'}}}));
 assert.equal(fieldValue(mismatch,'提交人'),'未确认');
 assert.doesNotMatch(JSON.stringify(mismatch.card),/other-commit/);
 event.workflow_run.head_commit={id:sha,author:{name:'已核验的提交人'}};
 const fallback=await prepareNotification(event,reader(event));
 assert.equal(fieldValue(fallback,'提交人'),'已核验的提交人');
});

test('shows failed stage and job link for exact attempt',async()=>{
 const event=fixture('failure');
 const data=await prepareNotification(event,reader(event,{jobs:[{id:21,name:'Lint',conclusion:'failure',steps:[{name:'ESLint',conclusion:'failure'}]}]}));
 assert.match(JSON.stringify(data.card),/代码规范检查 \/ 检查代码格式/);assert.match(JSON.stringify(data.card),/\/job\/21/);
});
test('includes cancelled runs but rejects foreign repository, unexpected workflow and changed provenance',async()=>{
 let event=fixture('cancelled');assert.equal((await prepareNotification(event,reader(event))).conclusion,'cancelled');
 for(const patch of [{repository:{full_name:'other/huahuo-server',id:1415659399}}, {workflow_id:999}, {head_sha:'invalid'}, {run_attempt:0}]){
  event=fixture();Object.assign(event.workflow_run,patch);
  await assert.rejects(()=>prepareNotification(event,reader(event)));
 }
 event=fixture();const other=fixture();other.workflow_run.head_sha='b'.repeat(40);
 await assert.rejects(()=>prepareNotification(event,reader(other)));
});
test('recognizes Server CI when the run API uses the display title as its name', async () => {
 const event = fixture();
 const verified = fixture();
 verified.workflow_run.name = '检查并测试服务端代码 · Merge pull request #178';
 const data = await prepareNotification(event, reader(verified));
 assert.match(data.card.header.title.content, /检查通过$/);
 event.workflow_run.head_branch = verified.workflow_run.head_branch = 'main';
 assert.equal(await prepareNotification(event, reader(verified)), null);
});

test('normalizes the documented workflow path ref suffix',async()=>{
 const event=fixture();event.workflow_run.path+='@main';
 const verified=fixture();
 assert.equal((await prepareNotification(event,reader(verified))).runId,17);
});

const validationWorkflows = [
 ['huahuo-auth',1475357115,'Auth shared service · test ACK','.github/workflows/test-ack.yml','Test and build Auth'],
 ['huahuo-monitor',1466054194,'Monitoring test ACK','.github/workflows/test-ack.yml','Validate monitoring stack'],
 ['huahuo-doc-parse',1458152419,'Docling CPU','.github/workflows/publish-acr.yml','Validate Docling CPU'],
 ['huahuo-funasr',1460054211,'SenseVoiceSmall CPU','.github/workflows/publish-acr.yml','Validate API and image configuration'],
];

function validationFixture([project,id,name,path], conclusion = 'failure') {
 const event = fixture(conclusion);
 event.repository = {full_name:'kyriswu/'+project,id,default_branch:'main'};
 Object.assign(event.workflow_run,{name,path,repository:event.repository,head_branch:'main'});
 return event;
}

test('mixed workflows report only the validation result, even when deployment fails',async()=>{
 for (const workflow of validationWorkflows) {
  const event = validationFixture(workflow);
  const validation = {id:1,name:workflow[4],conclusion:'success',started_at:'2026-12-02T01:00:00Z',completed_at:'2026-12-02T01:00:06Z'};
  const deployment = {id:2,name:'Deploy to test ACK',conclusion:'failure',steps:[{name:'Deployment-only error',conclusion:'failure'}]};
  const commit = {sha:event.workflow_run.head_sha,author:{login:'verified-author'}};
  const data = await prepareNotification(event,reader(event,{jobs:[deployment,validation],commit}));
  assert.match(data.card.header.title.content,/检查通过$/);
  assert.equal(data.card.header.template,'green');
  assert.equal(data.conclusion,'failure');
  const card = JSON.stringify(data.card);
  assert.match(card,/6 秒/);
  assert.equal(fieldValue(data,'提交人'),'verified-author');
  assert.doesNotMatch(card,/aaaaaaa/);
  assert.doesNotMatch(card,/部署|Deployment-only error|job\/2|2 分 3 秒/);
 }
});

test('groups a checked workflow into labeled sections with responsive check metadata',async()=>{
 const workflow = validationWorkflows[1];
 const event = validationFixture(workflow,'success');
 const validation = {id:12,name:workflow[4],conclusion:'success',
  started_at:'2026-12-02T01:00:00Z',completed_at:'2026-12-02T01:00:56Z'};
 const commit = {sha:event.workflow_run.head_sha,author:{login:'reviewed-author'}};
 const data = await prepareNotification(event,reader(event,{jobs:[validation],commit}));
 const sections = data.card.body.elements.filter(element=>element.tag==='markdown').map(element=>element.content);
 assert.deepEqual(sections.slice(0,-1),['**检查详情**']);
 assert.deepEqual(data.card.header.subtitle,{tag:'plain_text',content:'分支：main'});
 assert.equal(fieldValue(data,'分支'),undefined);
 assert.equal(branchSubtitle(data),'main');
 assert.equal(fieldValue(data,'检查项目'),undefined);
 assert.equal(fieldValue(data,'运行次数'),'第 2 次');
 assert.match(sections.at(-1),/^\[Actions\]\(/);
 assert.ok(!sections.includes('**相关链接**'));
 assert.equal(data.card.body.elements.find(element=>element.tag==='column_set').flex_mode,'stretch');
 assert.equal(fieldValue(data,'提交人'),'reviewed-author');
 assert.equal(fieldValue(data,'耗时'),'56 秒');
 assert.match(JSON.stringify(data.card),/监控组件校验/);
});

test('validation failures point to the failed check, and skipped validation sends nothing',async()=>{
 const workflow = validationWorkflows[0];
 const event = validationFixture(workflow);
 const deployment = {id:2,name:'Deploy to test ACK',conclusion:'failure'};
 const validation = {id:1,name:workflow[4],conclusion:'failure',steps:[{name:'Lint',conclusion:'failure'}]};
 const base = reader(event,{jobs:[deployment,validation]});
 const data = await prepareNotification(event,base);
 assert.match(data.card.header.title.content,/检查失败$/);
 assert.match(JSON.stringify(data.card),/\\*\\*失败位置\\*\\*/);
 assert.match(JSON.stringify(data.card),/代码规范检查/);
 assert.match(JSON.stringify(data.card),/job\/1/);
 assert.doesNotMatch(JSON.stringify(data.card),/Deploy to test|job\/2/);
 validation.conclusion = 'skipped';
 assert.equal(await prepareNotification(event,base),null);
 assert.equal(await prepareNotification(event,reader(event,{jobs:[deployment]})),null);
});

test('mixed workflows require validation-job metadata',async()=>{
 const event = validationFixture(validationWorkflows[0]);
 const base = reader(event);
 await assert.rejects(()=>prepareNotification(event,async path=>{
  if(path.includes('/jobs')) throw Error('unavailable');
  return base(path);
 }),/NOTIFICATION_CHECK_JOBS_UNAVAILABLE/);
});

test('excludes Server deployment, readiness and smoke runs from check notifications',async()=>{
 for (const [name,path] of [
  ['Test server release','.github/workflows/test-server-release.yml'],
  ['Main release readiness','.github/workflows/main-release-readiness.yml'],
  ['Release smoke','.github/workflows/release-smoke.yml'],
 ]) {
  const event = fixture();
  Object.assign(event.workflow_run,{name,path});
  await assert.rejects(()=>prepareNotification(event,reader(event)),/NOTIFICATION_EVENT_INVALID/);
 }
});

test('shows the source branch for an exact merged test CI commit',async()=>{
 const event=fixture();
 const pr=[{number:124,title:'login update',merged_at:'2026-12-07',merge_commit_sha:event.workflow_run.head_sha,
  base:{ref:'test',repo:{full_name:repo}},head:{ref:'codex/update_Login_code'}}];
 const data=await prepareNotification(event,reader(event,{pr}));
 assert.equal(branchSubtitle(data),'origin/test <- origin/codex/update_Login_code');
});
test('does not invent a local/test source when no provenance exists or PR lookup fails',async()=>{
 const event=fixture();
 assert.equal(branchSubtitle(await prepareNotification(event,reader(event))),'origin/test <- 来源未记录');
 const fallback=reader(event);
 const data=await prepareNotification(event,async path=>{if(path.startsWith('/commits/'))throw Error('offline');return fallback(path);});
 assert.equal(branchSubtitle(data),'origin/test <- 来源未确认');
});
test('keeps the local source branch when a local merge is pushed to origin test',async()=>{
 const event=fixture();
 const commit={sha:event.workflow_run.head_sha,parents:[{sha:'b'.repeat(40)},{sha:'c'.repeat(40)}],
  commit:{message:"Merge branch 'codex/update_Login_code' into test"}};
 const data=await prepareNotification(event,reader(event,{commit}));
 assert.equal(branchSubtitle(data),'origin/test <- local/codex/update_Login_code');
});
test('keeps the remote endpoint for a locally pushed remote-tracking merge',async()=>{
 const event=fixture();
 const commit={sha:event.workflow_run.head_sha,parents:[{sha:'b'.repeat(40)},{sha:'c'.repeat(40)}],
  commit:{message:"Merge remote-tracking branch 'origin/codex/update_Login_code' into test"}};
 const data=await prepareNotification(event,reader(event,{commit}));
 assert.equal(branchSubtitle(data),'origin/test <- origin/codex/update_Login_code');
});
test('does not treat an ordinary commit message as a merge source',async()=>{
 const event=fixture();
 const commit={sha:event.workflow_run.head_sha,parents:[{sha:'b'.repeat(40)}],
  commit:{message:"Merge branch 'codex/update_Login_code' into test"}};
 const data=await prepareNotification(event,reader(event,{commit}));
 assert.equal(branchSubtitle(data),'origin/test <- 来源未记录');
});

test('Server push CI notifies directly for passed and failed checks',async()=>{
 for (const [conclusion,label] of [['success','通过'],['failure','失败']]) {
  const event = fixture(conclusion);
  const base = reader(event);
  const paths = [];
  const data = await prepareNotification(event,async path=>{
   paths.push(path);
   return path.startsWith('/actions/workflows/') ? {state:'active'} : base(path);
  });
  assert.equal(data?.card.header.title.content,'花火服务端 · 检查'+label);
  assert.ok(paths.every(path=>!path.startsWith('/actions/workflows/')));
 }
});

test('standalone main summaries for Server stay in Actions',async()=>{
 for (const conclusion of ['success','failure']) {
  const event = fixture(conclusion);
  event.workflow_run.head_branch = 'main';
  assert.equal(await prepareNotification(event,reader(event)),null);
 }
});

test('CI preserves recorded fast-forward sources and recorded direct test commits',async()=>{
 for (const recorded of ['local/codex/fast-forward-source','local/test']) {
  const event = fixture();
  const target = event.workflow_run.head_sha;
  const object = 'd'.repeat(40);
  const record = {version:1,repository:repo,targetRef:'refs/heads/test',targetSha:target,source:recorded};
  const ref = 'refs/notes/huahuo-test-source/'+target;
  const base = reader(event);
  const data = await prepareNotification(event,async path=>{
   if(path==='/git/ref/'+ref.slice('refs/'.length)) return {ref,object:{type:'commit',sha:object}};
   if(path==='/git/commits/'+object) return {sha:object,message:'HUAHUO_TEST_SOURCE_V1\n'+JSON.stringify(record)};
   return base(path);
  });
  assert.equal(branchSubtitle(data),'origin/test <- '+recorded);
 }
});

function pullRequestFixture(base='test', head='fix/h5-common-release-gate') {
 const event=fixture();
 const pr={number:142,title:'branch direction',merged_at:null,
  base:{ref:base,repo:{id:1415659399,full_name:repo}},
  head:{ref:head,sha:event.workflow_run.head_sha,repo:{id:1415659399,full_name:repo}}};
 Object.assign(event.workflow_run,{event:'pull_request',head_branch:head,pull_requests:[structuredClone(pr)]});
 return {event,pr};
}
for(const [base,head] of [['test','fix/h5-common-release-gate'],['main','refactor/unify-h5-release'],['master','fix/check-card']]) {
 test(`PR CI shows its actual ${base} target before the source branch`,async()=>{
  const {event,pr}=pullRequestFixture(base,head);
  const data=await prepareNotification(event,reader(event,{pr:[pr]}));
  assert.equal(branchSubtitle(data),`origin/${base} <- origin/${head}`);
  assert.equal(data.card.header.text_tag_list[1].text.content,base);
  assert.equal(data.card.header.text_tag_list[1].color,base === 'main' ? 'red' : 'blue');
  assert.match(JSON.stringify(data.card),/pull\/142/);
 });
}
test('keeps the run PR association when the PR head advances beyond the completed CI commit',async()=>{
 const {event,pr}=pullRequestFixture();
 pr.head.sha='b'.repeat(40);event.workflow_run.pull_requests[0].head.sha=pr.head.sha;
 const data=await prepareNotification(event,reader(event,{pr:[pr]}));
 assert.equal(branchSubtitle(data),'origin/test <- origin/fix/h5-common-release-gate');
});
test('uses a unique exact commit PR when run PR metadata is absent',async()=>{
 const {event,pr}=pullRequestFixture('main');event.workflow_run.pull_requests=[];
 const data=await prepareNotification(event,reader(event,{pr:[pr]}));
 assert.equal(branchSubtitle(data),'origin/main <- origin/fix/h5-common-release-gate');
});
test('uses the PR event record when GitHub has not connected the CI run to its PR',async()=>{
 const {event,pr}=pullRequestFixture('main','codex/server-deployment-progress-label');
 const run=event.workflow_run;
 run.pull_requests=[];
 run.head_repository=pr.head.repo;
 const marker={name:`PR 检查记录 · 142 · main · ${run.head_branch} · ${run.head_sha} · 1415659399`,conclusion:'success'};
 const jobs=[{id:8,name:'Server code checks',conclusion:'success',steps:[marker]}];
 const fromRun=reader(event,{jobs});
 // The PR got a new head commit and switched targets after this check started.
 pr.base.ref='test';
 pr.head.sha='b'.repeat(40);
 const requests=[];
 const data=await prepareNotification(event,async path=>{
  requests.push(path);
  return path==='/pulls/142'?pr:fromRun(path);
 });
 assert.ok(requests.includes('/pulls/142'));
 assert.ok(!requests.some(path=>path.includes('/pulls?')));
 assert.equal(branchSubtitle(data),'origin/main <- origin/codex/server-deployment-progress-label');
 assert.deepEqual(data.card.header.text_tag_list[1],{tag:'text_tag',text:{tag:'plain_text',content:'main'},color:'red'});
 assert.match(data.card.body.elements.at(-1).content,/\[PR #142\]\(https:\/\/github\.com\/kyriswu\/huahuo-server\/pull\/142\)/);
});

test('ignores an invalid, skipped, ambiguous or mismatched PR context',async()=>{
 const {event,pr}=pullRequestFixture('main');
 const run=event.workflow_run;
 run.pull_requests=[];
 run.head_repository=pr.head.repo;
 const name=`PR 检查记录 · 142 · main · ${run.head_branch} · ${run.head_sha} · 1415659399`;
 const marker={name,conclusion:'success'};
 const failures=[
  {steps:[{...marker,name:name.replace(run.head_sha,'b'.repeat(40))}]},
  {steps:[{...marker,name:name.replace(run.head_branch,'different-branch')}]},
  {steps:[{...marker,conclusion:'skipped'}]},
  {steps:[marker,marker]},
  {steps:[marker],matchingPr:{...pr,base:{...pr.base,repo:{id:12}}}},
  {steps:[marker],matchingPr:{...pr,head:{...pr.head,repo:{id:12}}}},
 ];
 for (const {steps,matchingPr=pr} of failures) {
  const fromRun=reader(event,{jobs:[{id:8,name:'Server code checks',conclusion:'success',steps}]});
  const data=await prepareNotification(event,async path=>path==='/pulls/142'?matchingPr:fromRun(path));
  assert.equal(branchSubtitle(data),'目标未确认 <- origin/fix/h5-common-release-gate');
  assert.doesNotMatch(data.card.body.elements.at(-1).content,/PR #142/);
 }
});
test('does not guess test or main when the PR target cannot be confirmed',async()=>{
 const {event,pr}=pullRequestFixture();event.workflow_run.pull_requests=[];
 for(const prs of [[],[pr,{...pr,number:143,base:{...pr.base,ref:'main'}}]]) {
  const data=await prepareNotification(event,reader(event,{pr:prs}));
  assert.equal(branchSubtitle(data),'目标未确认 <- origin/fix/h5-common-release-gate');
 }
});
test('does not hide a PR from main into test as a standalone main push',async()=>{
 const {event,pr}=pullRequestFixture('test','main');
 const data=await prepareNotification(event,reader(event,{pr:[pr]}));
 assert.equal(branchSubtitle(data),'origin/test <- origin/main');
});
test('uses the actual merged main PR direction for workflows that notify main pushes',async()=>{
 const event=fixture();event.repository={full_name:'kyriswu/huahuo-agent',id:1427064230,default_branch:'main'};
 Object.assign(event.workflow_run,{repository:event.repository,name:'Agent CI',path:'.github/workflows/agent-ci.yml',head_branch:'main'});
 const pr={number:12,title:'release',merged_at:'2026-12-08',merge_commit_sha:event.workflow_run.head_sha,
  base:{ref:'main',repo:{full_name:event.repository.full_name}},head:{ref:'fix/agent-update'}};
 const data=await prepareNotification(event,reader(event,{pr:[pr]}));
 assert.equal(branchSubtitle(data),'origin/main <- origin/fix/agent-update');
});

function releaseFixture(conclusion = 'success') {
 const event = fixture(conclusion);
 Object.assign(event.workflow_run, {
  workflow_id: 419017189, name: 'Test ACK maintenance ' + 'b'.repeat(40), path: '.github/workflows/test-server-release.yml',
  event: 'workflow_dispatch', head_branch: 'main', head_repository: event.repository,
 });
 return event;
}

test('reports each verified test release phase with its candidate and run link', async () => {
 const event = releaseFixture();
 const sha = 'b'.repeat(40);
 for (const [step, title, template] of [
  ['等待维护窗口', '检查通过，等待维护窗口', 'orange'],
  ['等待发布前置条件', '检查通过，等待发布前置条件', 'orange'],
  ['等待人工验收', '已部署到 K8s，等待人工验收', 'orange'],
  ['验收通过，发布成功', '验收通过，发布成功', 'green'],
  ['发布成功', '发布成功', 'green'],
 ]) {
  const jobs = [{id: 1, conclusion: 'success', steps: [{name: step + ' · ' + sha, conclusion: 'success'}]}];
  const data = await prepareNotification(event, reader(event, {jobs}));
  assert.equal(data.card.header.title.content, '花火服务端 · ' + (template === 'green' ? '部署成功' : title));
  assert.equal(data.card.header.template, template);
  if (step === '等待发布前置条件') {
   assert.match(fieldValue(data, '下一步'), /前置条件/);
   assert.doesNotMatch(JSON.stringify(data.card), /部署成功|部署完成时间/);
  }
  assert.equal(data.card.header.subtitle.content, '环境：测试环境');
  assert.deepEqual(data.card.header.text_tag_list.map(tag=>tag.text.content), ['huahuo-server','test']);
  assert.doesNotMatch(JSON.stringify(data.card), /提交 bbbbbbb/);
  assert.match(JSON.stringify(data.card), /runs\/17\/attempts\/2/);
 }
});

test('shows the recorded deployment window and changed roles with an exact candidate CI link', async () => {
 const event = releaseFixture();
 const sha = 'b'.repeat(40);
 const ci = {...fixture().workflow_run,id:99,head_sha:sha,head_repository:event.repository};
 const receipt = {name:'部署回执 · 1796904312:1796904440:admin,h5',conclusion:'success'};
 const jobs = [{id:1,conclusion:'success',steps:[
  {name:`发布成功 · ${sha}`,conclusion:'success'},
  receipt,
  {name:'Confirm the public test API after deploying',conclusion:'success'},
  {name:'Confirm the public test H5 after deploying',conclusion:'success'},
 ]}];
 const data = await prepareNotification(event,reader(event,{jobs,ciRuns:[
  {...ci,id:101,head_sha:event.workflow_run.head_sha}, {...ci,id:102,head_branch:'main'},
  {...ci,id:103,head_repository:{id:31}}, ci,
 ]}));
 assert.equal(fieldValue(data,'部署完成时间（北京时间）'),'2026-12-10 20:07:20');
 assert.equal(fieldValue(data,'部署耗时'),'2 分 8 秒');
 assert.equal(fieldValue(data,'影响服务'),'管理后台 · H5');
 assert.equal(fieldValue(data,'验收结果'),'公开 API 与 H5 检查通过');
 assert.match(JSON.stringify(data.card),/\[对应检查\]\(https:\/\/github\.com\/kyriswu\/huahuo-server\/actions\/runs\/99\)/);
});

test('uses original timing on maintenance confirmation and only reports verified details', async () => {
 const event = releaseFixture();
 const sha = 'b'.repeat(40);
 const phase = {name:`验收通过，发布成功 · ${sha}`,conclusion:'success'};
 const receipt = {name:'部署回执 · 1796904312:1796904440:worker,api-server',conclusion:'success'};
 const makeCard = (...steps) => prepareNotification(event,reader(event,{jobs:[{id:1,conclusion:'success',steps:[phase,...steps]}]}));
 const confirmed = await makeCard(receipt);
 assert.equal(fieldValue(confirmed,'影响服务'),'后台任务 · 服务端 API');
 assert.equal(fieldValue(confirmed,'验收结果'),'负责人已确认后台发码、App 兑换和后台核销通过');
 for (const records of [[{...receipt,conclusion:'skipped'}],[receipt,receipt],
  [{...receipt,name:'部署回执 · 1796904440:1796904312:admin'}],[{...receipt,name:'部署回执 · 1796904312:1796904440:admin,admin'}]]) {
  const invalid = await makeCard(...records);
  assert.equal(fieldValue(invalid,'部署耗时'),undefined);
  assert.doesNotMatch(JSON.stringify(invalid.card), /对应检查/);
 }
});

test('keeps the rollout timing and CI link when external acceptance fails', async () => {
 const event = releaseFixture('failure');
 const sha = 'b'.repeat(40);
 const ci = {...fixture().workflow_run,id:99,head_sha:sha,head_repository:event.repository};
 const jobs = [{id:1,conclusion:'failure',steps:[
  {name:`发布候选 · ${sha}`,conclusion:'success'},
  {name:'部署回执 · 1796904312:1796904440:api-server',conclusion:'success'},
  {name:'Confirm the public test API after deploying',conclusion:'failure'},
 ]}];
 const data = await prepareNotification(event,reader(event,{jobs,ciRuns:[ci]}));
 assert.equal(data.card.header.template,'red');
 assert.equal(fieldValue(data,'部署耗时'),'2 分 8 秒');
 assert.equal(fieldValue(data,'影响服务'),undefined);
 assert.equal(fieldValue(data,'验收结果'),'公开 API 检查未通过');
 assert.match(JSON.stringify(data.card), /\/actions\/runs\/99/);
});

test('shows the independent voiceprint service and only its verified acceptance', async () => {
 const event = releaseFixture();
 const sha = 'b'.repeat(40);
 const jobs = [{id:1,conclusion:'success',steps:[
  {name:`发布成功 · ${sha}`,conclusion:'success'},
  {name:'部署回执 · 1796904312:1796904440:voiceprint',conclusion:'success'},
 ]}];
 const data = await prepareNotification(event,reader(event,{jobs}));
 assert.equal(fieldValue(data,'影响服务'),'声纹服务');
 assert.equal(fieldValue(data,'验收结果'),'声纹服务启动与鉴权通过');
});

test('Server CI reports the check result independently of advisory service impact', async () => {
 const event = fixture();
 const check = {id:20,name:'Server code checks',conclusion:'success'};
 const report = {id:21,name:'Release impact report',conclusion:'success',
  steps:[{name:'影响服务 · h5',conclusion:'success'}]};
 for (const jobs of [[check],[check,report]]) {
  const data = await prepareNotification(event,reader(event,{jobs}));
  assert.match(data.card.header.title.content,/检查通过$/);
  assert.equal(fieldValue(data,'影响服务'),undefined);
 }
});

test('only successful Server test pushes can show the deployment progress hint', async () => {
 const message = '代码检查通过，已开始部署，请稍候几分钟';
 const event = fixture();
 let count = 0;
 const deploymentInProgress = async run => {
  count++;
  assert.equal(run.head_sha,event.workflow_run.head_sha);
  return true;
 };
 const valid = await prepareNotification(event,reader(event),{deploymentInProgress});
 assert.ok(JSON.stringify(valid.card).includes(message));
 assert.equal(count,1);
 const noRelease = await prepareNotification(event,reader(event),{deploymentInProgress:async()=>false});
 assert.ok(!JSON.stringify(noRelease.card).includes(message));
 const pull = pullRequestFixture('test','fix/check-card');
 const request = await prepareNotification(pull.event,reader(pull.event),{deploymentInProgress});
 assert.ok(!JSON.stringify(request.card).includes(message));
 const failed = fixture('failure');
 const failure = await prepareNotification(failed,reader(failed),{deploymentInProgress});
 assert.ok(!JSON.stringify(failure.card).includes(message));
 assert.equal(count,1);
});

test('waits for completed acceptance before showing affected services', async () => {
 const event = releaseFixture();
 const sha = 'b'.repeat(40);
 const jobs = [{id:1,conclusion:'success',steps:[
  {name:`等待人工验收 · ${sha}`,conclusion:'success'},
  {name:'部署回执 · 1796904312:1796904440:api-server,admin',conclusion:'success'},
 ]}];
 const data = await prepareNotification(event,reader(event,{jobs}));
 assert.equal(data.card.header.template,'orange');
 assert.equal(fieldValue(data,'验收结果'),'等待后台发码、App 兑换和后台核销');
 assert.equal(fieldValue(data,'影响服务'),undefined);
});

test('never reports a release as successful from skipped, conflicting or unavailable evidence', async () => {
 const event = releaseFixture();
 const sha = 'b'.repeat(40);
 const pending = {name: '等待人工验收 · ' + sha, conclusion: 'success'};
 const done = {name: '发布成功 · ' + sha, conclusion: 'success'};
 for (const jobs of [
  [],
  [{id: 1, conclusion: 'success', steps: [{...done, conclusion: 'skipped'}]}],
  [{id: 1, conclusion: 'success', steps: [pending, done]}],
 ]) {
  const data = await prepareNotification(event, reader(event, {jobs}));
  assert.match(data.card.header.title.content, /发布结果待核对$/);
 }
 const skipped = [{name: '核对测试发布条件', conclusion: 'success'}, {conclusion: 'skipped'}];
 assert.equal(await prepareNotification(event, reader(event, {jobs: skipped})), null);
 event.workflow_run.conclusion = 'failure';
 const data = await prepareNotification(event, reader(event, {jobs: [
  {id: 1, conclusion: 'success', steps: [done]},
  {id: 2, name: '部署到测试 K8s 集群', conclusion: 'failure'},
 ]}));
 assert.match(data.card.header.title.content, /发布失败$/);
 assert.match(JSON.stringify(data.card), /\/job\/2/);
});

test('accepts only the expected release workflow ID and path from main of the same repository', async () => {
 for (const patch of [
  {head_branch: 'test'}, {head_repository: {id: 100}}, {event: 'pull_request'},
  {path: '.github/workflows/unrelated.yml'}, {workflow_id: 418996786},
 ]) {
  const event = releaseFixture();
  Object.assign(event.workflow_run, patch);
  await assert.rejects(() => prepareNotification(event, reader(event)), /NOTIFICATION_EVENT_INVALID/);
 }
});

test('omits a separate card when an automatic test release never ran any jobs', async () => {
 const event = releaseFixture('skipped');
 event.workflow_run.event = 'workflow_run';
 const jobs = [
  {name:'核对测试发布条件',conclusion:'skipped'},
  {name:'部署到测试 K8s 集群',conclusion:'skipped'},
 ];
 assert.equal(await prepareNotification(event,reader(event,{jobs})),null);
 assert.match((await prepareNotification(event,reader(event))).card.header.title.content,/发布未执行$/u);
 event.workflow_run.event = 'workflow_dispatch';
 assert.match((await prepareNotification(event,reader(event,{jobs}))).card.header.title.content,/发布未执行$/u);
});

test('labels post-deployment API verification as a check', async () => {
 const event = fixture();
 Object.assign(event.workflow_run, {
  workflow_id: 418998333, name: '验证部署后的 API', path: '.github/workflows/release-smoke.yml',
 });
 const data = await prepareNotification(event, reader(event));
 assert.match(data.card.header.title.content, /部署后 API 验证通过$/);
});
