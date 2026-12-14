import assert from 'node:assert/strict';
import {test} from 'node:test';
import {notificationHeader} from './card-layout.mjs';
import {serverCiPath, serverCiWorkflow, serverReleasePath, serverReleaseWorkflow} from './github.mjs';
import {progressContext, progressFrame, progressPayload, watchProgress} from './progress.mjs';

const repository = {id:1415659399, full_name:'kyriswu/huahuo-server'};
const base = {id:241, run_attempt:2, repository, head_repository:repository, head_sha:'a'.repeat(40)};
const ci = {...base, workflow_id:serverCiWorkflow, path:serverCiPath, event:'push', head_branch:'test', status:'in_progress'};
const release = {...base, workflow_id:serverReleaseWorkflow, path:serverReleasePath, event:'workflow_run', head_branch:'main', status:'in_progress'};
const job = (name, conclusion=null, steps=[]) => ({name, conclusion, steps, status:conclusion ? 'completed' : 'in_progress'});
const step = name => ({name, conclusion:'success', status:'completed'});

test('CI milestones use the two independent jobs and wait for overall success', () => {
 const suite = [job('PostgreSQL and Redis integration','success'),job('Server code checks')];
 assert.equal(progressFrame(ci,suite).percent,33);
 suite[1] = job('Server code checks','success');
 assert.equal(progressFrame(ci,suite).percent,67);
 assert.equal(progressFrame({...ci,status:'completed',conclusion:'success'},suite).percent,100);
 assert.equal(progressFrame({...ci,status:'completed',conclusion:'failure'},suite).percent,67);
 assert.equal(progressContext({...ci,head_branch:'main'},repository),null);
 assert.throws(()=>progressContext({...ci,path:serverReleasePath},repository),/NOTIFICATION_/);
});

test('deployment uses a verified receipt rather than the allow-failure step', () => {
 const gate = job('核对测试发布条件','success');
 assert.equal(progressFrame(release,[gate]),null);
 const checks = [step('核对测试 K8s 集群和发布权限'),step('核对待发布的测试提交'),
  step('执行部署并核对测试 K8s 集群回执')];
 const running = job('部署到测试 K8s 集群',null,checks);
 assert.equal(progressFrame(release,[gate,running]).percent,50);
 checks.push(step('部署回执 · 1762000000:1762000010:h5'));
 assert.equal(progressFrame(release,[gate,running]).percent,75);
});

test('shows the run change title in a running check card and omits it from deployment cards', () => {
 const display_title='检查并测试服务端代码 · 新增报告导出状态';
 const running=progressPayload({...ci,display_title},[job('Server code checks','success')],null,100);
 const [banner,details]=running.card.body.elements;
 assert.equal(banner.background_style,'blue-50');
 assert.equal(banner.columns[1].elements[1].text.content,'33%');
 const checkDetails=details.columns[0].elements;
 assert.ok(checkDetails.some(element=>element.content==='**本次变更**'));
 assert.ok(checkDetails.some(element=>element.text?.tag==='plain_text' && element.text.content==='新增报告导出状态'));
 const deploying=progressPayload({...release,display_title},[job('核对测试发布条件','success'),job('部署到测试 K8s 集群')],null,101);
 assert.ok(!deploying.card.body.elements[1].columns[0].elements.some(element=>element.content==='**本次变更**'));
});

test('the finished card keeps its existing result fields and renders the ring in the final color', () => {
 const details = [{tag:'markdown',content:'**验收结果** 公开 API 与 H5 检查通过'}];
 const successHeader = notificationHeader('green','花火服务端 · 部署成功','环境：测试环境',repository.full_name,'test');
 const data = {repository:repository.full_name, repositoryId:repository.id, runId:release.id,
  attempt:release.run_attempt, sha:release.head_sha, conclusion:'success',
  card:{schema:'2.0',header:successHeader,body:{elements:details}}};
 const successful = progressPayload({...release,status:'completed',conclusion:'success'}, [], data, 73);
 assert.deepEqual(successful.progress,{sequence:73,percent:100,final:true});
 assert.equal(successful.card.config.update_multi,true);
 assert.equal(successful.card.config.summary.content,successHeader.title.content);
 assert.deepEqual(successful.card.header,{});
 const [banner,result] = successful.card.body.elements;
 assert.equal(banner.background_style,'green-50');
 assert.equal(successful.card.body.padding,'0px');
 assert.deepEqual(result.columns[0].elements,details);
 const [textColumn,ringColumn] = banner.columns;
 assert.match(textColumn.elements[0].content,/部署成功.*huahuo-server.*test/u);
 assert.equal(textColumn.elements[1].text.content,successHeader.subtitle.content);
 assert.equal(ringColumn.width,'68px');
 assert.equal(ringColumn.vertical_spacing,'0px');
 const [chart,caption] = ringColumn.elements;
 assert.equal(chart.height,'48px');
 assert.equal(chart.chart_spec.background,'transparent');
 assert.equal(caption.text.content,'100%');
 assert.equal(caption.text.text_align,'center');
 assert.equal(caption.margin,'-34px 0px 18px 0px');
 const failureDetails = [{tag:'markdown',content:'**失败位置** 数据库和缓存检查 · [Actions](https://example.test/job)'}];
 const failureHeader = notificationHeader('red','花火服务端 · 检查失败','分支：main',repository.full_name,'main');
 const failedData = {...data,conclusion:'failure',
  card:{schema:'2.0',header:failureHeader,body:{elements:failureDetails}}};
 const failed = progressPayload({...ci,status:'completed',conclusion:'failure'},
  [job('Server code checks','success'),job('PostgreSQL and Redis integration','failure')],failedData,74);
 assert.deepEqual(failed.progress,{sequence:74,percent:33,final:true});
 const [failedBanner,failedResult] = failed.card.body.elements;
 assert.equal(failedBanner.background_style,'red-50');
 const [failedChart,failedCaption] = failedBanner.columns[1].elements;
 assert.equal(failedChart.chart_spec.progress.style.fill,'#d83838');
 assert.equal(failedCaption.text.content,'33%');
 assert.equal(failedCaption.text.text_color,'red');
 assert.deepEqual(failedResult.columns[0].elements,failureDetails);
});

test('watcher deduplicates unchanged progress and yields terminal delivery to the completion event', async () => {
 let poll = 0;
 let clock = 0;
 const sent = [];
 const read = async path=> {
  if (!path.endsWith('/jobs?per_page=100')) {
   poll++;
   return poll === 4 ? {...ci,status:'completed',conclusion:'success'} : ci;
  }
  return {total_count:2,jobs:[job('Server code checks',poll > 2 ? 'success' : null),job('PostgreSQL and Redis integration')]};
 };
 await watchProgress(ci, repository, read, async data=>sent.push(data), {
  now:()=>clock+1, pause:async ()=>{clock+=20;}, budgetMs:100,
 });
 assert.deepEqual(sent.map(x=>x.progress.percent),[0,33]);
});

test('shows the current action in the approved candidate, preflight and public check phases', () => {
 const active = name=>({name,status:'in_progress'});
 const candidate = job('核对测试发布条件',null,[
  step('已确认待发布提交'),active('Detect H5 in the verified test commit'),
 ]);
 const approved = job('核对测试发布条件','success');
 const rolloutJob = steps=>job('部署到测试 K8S 集群',null,steps);
 const frames = [
  progressFrame(release,[candidate]),
  progressFrame(release,[approved,rolloutJob([active('核对测试 K8S 集群和发布权限')])]),
  progressFrame(release,[approved,rolloutJob([
   step('核对测试 K8S 集群和发布权限'),step('核对待发布的测试提交'),
   step('部署回执 · 1762000000:1762000010:worker'),active('Confirm the public test H5 after deploying'),
  ])]),
 ];
 assert.deepEqual(frames.map(frame=>frame.activity),['确认本次是否需要验收 H5','核对 K8S 集群和发布权限','正在验收公网 H5']);
 assert.equal(frames[2].percent,75);
 assert.equal(frames[2].rows[2].label,'部署到测试 K8S');
 const data=progressPayload(release,[approved,rolloutJob([
  step('核对测试 K8S 集群和发布权限'),step('核对待发布的测试提交'),
  step('部署回执 · 1762000000:1762000010:worker'),active('Confirm the public test H5 after deploying'),
 ])],null,101);
 const rows=data.card.body.elements[1].columns[0].elements;
 assert.equal(rows.length,4);
 assert.match(rows[0].content,/发布条件核对.*集群和权限核对.*K8S.*公开入口验收/su);
 assert.match(rows[2].text.content,/发布范围.*Worker/u);
 assert.match(rows[1].content,/正在验收公网 H5/u);
 assert.equal(rows[1].element_id,'release_activity');
});

test('hands off only the active deployment step and resumes the same card for public checks', async () => {
 let poll = 0;
 let clock = 0;
 const published = [];
 const active = name=>({name,status:'in_progress'});
 const admission = job('核对测试发布条件','success');
 const checks = [step('核对测试 K8S 集群和发布权限'),step('核对待发布的测试提交'),step('启用 Node01 实时部署进度')];
 const states = [
  [admission,job('部署到测试 K8S 集群',null,[active('核对测试 K8S 集群和发布权限')])],
  [admission,job('部署到测试 K8S 集群',null,[...checks,active('执行部署并核对测试 K8S 集群回执')])],
  [admission,job('部署到测试 K8S 集群',null,[...checks,step('部署回执 · 1762000000:1762000010:worker'),
   active('Confirm the public test API after deploying')])],
 ];
 const read = async path=>{
  if (path.endsWith('/jobs?per_page=100')) return {total_count:2,jobs:states[poll-1]};
  return ++poll===4 ? {...release,status:'completed',conclusion:'success'} : release;
 };
 await watchProgress(release,repository,read,async payload=>published.push(payload),{
  now:()=>clock+1,pause:async()=>{clock+=20;},budgetMs:200,
 });
 assert.deepEqual(published.map(payload=>payload.progress.percent),[25,75]);
 assert.ok(published.every(payload=>payload.runId===release.id && payload.attempt===release.run_attempt));
});
