import {setTimeout as delay} from 'node:timers/promises';
import {cardHeading, cardText, describeDuration, notificationHeader} from './card-layout.mjs';
import {serverCiPath, serverCiWorkflow, serverReleasePath, serverReleaseWorkflow} from './github.mjs';
import {changeSummarySection} from './change-summary.mjs';

const server = 'kyriswu/huahuo-server';
const serverId = 1415659399;
const ciJobs = ['Server code checks','PostgreSQL and Redis integration','Server CI'];
const ciLabels = ['代码检查','数据库和缓存检查','Server CI 汇总'];
const deploymentJobs = new Set(['部署到测试 K8s 集群','维护并部署到测试 K8s 集群','Deploy to test ACK']);
const deploymentLabels = ['发布条件核对','集群和权限核对','部署到测试 ACK','公开入口验收'];
const releaseCheck = '核对测试 K8s 集群和发布权限';
const releaseCandidate = '核对待发布的测试提交';
const rollout = '执行部署并核对测试 K8s 集群回执';
const publicEndpoint = 'Confirm the public test API after deploying';
const colors = {blue:'#3370ff',green:'#2ea121',red:'#d83838',orange:'#bd6b13',grey:'#646a73'};
const outcomes = {success:'已通过',failure:'失败',timed_out:'超时',startup_failure:'失败',
 cancelled:'已取消',skipped:'已跳过'};

export function progressContext(run, repository) {
 if (repository?.full_name !== server) return null;
 const type = run?.workflow_id === serverCiWorkflow ? 'ci' : run?.workflow_id === serverReleaseWorkflow ? 'deploy' : null;
 if (!type) return null;
 const path = type === 'ci' ? serverCiPath : serverReleasePath;
 if (repository.id !== serverId || run.repository?.id !== serverId || run.repository?.full_name !== server ||
  run.path?.split('@',1)[0] !== path || !/^[a-f0-9]{40}$/.test(run.head_sha) ||
  ![run.id,run.run_attempt].every(value=>Number.isSafeInteger(value)&&value>0)) throw Error('NOTIFICATION_PROGRESS_CONTEXT_INVALID');
 if (type === 'deploy' && (run.head_branch !== 'main' || run.head_repository?.id !== serverId ||
  !['workflow_run','workflow_dispatch'].includes(run.event))) throw Error('NOTIFICATION_PROGRESS_CONTEXT_INVALID');
 if (type === 'ci' && run.head_branch === 'main' && !['pull_request','pull_request_target'].includes(run.event)) return null;
 return type;
}

function byName(items, name) {
 const found = items.filter(item=>item?.name===name);
 return found.length===1 ? found[0] : undefined;
}

function outcome(item) {
 return outcomes[item?.conclusion] ?? (item?.status === 'in_progress' ? '进行中' : '待开始');
}

function deploymentMilestones(jobs, successful) {
 const candidate = byName(jobs,'核对测试发布条件');
 const releases = jobs.filter(job=>deploymentJobs.has(job?.name));
 const release = releases.length===1 ? releases[0] : null;
 if (!release || release.conclusion==='skipped') return null;
 const steps = Array.isArray(release.steps) ? release.steps : [];
 const ready = byName(steps,releaseCheck);
 const exactCandidate = byName(steps,releaseCandidate);
 const receipt = steps.some(step=>/^部署回执 · [1-9][0-9]{9}:[1-9][0-9]{9}:[a-z0-9,-]+$/u.test(step?.name) && step.conclusion==='success');
 const deploy = byName(steps,rollout);
 const report = byName(steps,publicEndpoint);
 const unfinishedPreflight = [ready,exactCandidate].filter(check=>check?.conclusion!=='success');
 // The deploy step is continue-on-error. Only the checked receipt proves rollout.
 return [
  outcome(candidate),
  unfinishedPreflight.length ? outcome(unfinishedPreflight.find(Boolean)) : '已通过',
  receipt ? '已通过' : deploy?.status === 'in_progress' ? '进行中' : '待开始',
  successful ? '已通过' : outcome(report),
 ];
}

export function progressFrame(run, jobs, successful = run.status==='completed' && run.conclusion==='success') {
 const checking = run.workflow_id===serverCiWorkflow;
 const labels = checking ? ciLabels : deploymentLabels;
 const states = checking ? ciJobs.map(name=>outcome(byName(jobs,name))) : deploymentMilestones(jobs,successful);
 if (!states) return null;
 // The last milestone is the confirmed workflow result, including acceptance.
 states[states.length-1] = successful ? '已通过' : states.at(-1)==='已通过' ? '进行中' : states.at(-1);
 const passed = states.filter(state=>state==='已通过').length;
 return {
  percent: successful ? 100 : Math.round(passed / labels.length * 100),
  rows: labels.map((label,index)=>({label,status:states[index]})),
 };
}

function ring(percent, caption, template) {
 const color = colors[template] ?? colors.blue;
 return {tag:'chart',height:'88px',preview:false,chart_spec:{
  type:'circularProgress',
  padding:0,
  data:{values:[{name:'进度',value:percent/100}]},
  valueField:'value',categoryField:'name',seriesField:'name',
  radius:0.96,outerRadius:0.96,innerRadius:0.76,cornerRadius:6,
  axes:[{orient:'angle',min:0,max:1,visible:false},{orient:'radius',visible:false}],
  progress:{style:{fill:color}},track:{style:{fill:'#e8edf5'}},
  tooltip:{visible:false},legends:{visible:false},
  indicator:{visible:true,title:{visible:true,style:{text:caption,fill:color,fontSize:18,fontWeight:600}}},
 }};
}

function progressBanner(frame, template, elapsed, known) {
 const current = frame.rows.find(row=>row.status==='进行中') ?? frame.rows.find(row=>row.status==='待开始');
 const title = template==='green' ? '已完成' : template==='red' ? '已停止' : template==='grey' ? '已结束'
  : template==='orange' ? '等待确认' : current ? current.label+' · '+current.status : '正在汇总结果';
 const description = elapsed ? '已用时 '+elapsed : known ? '' : '阶段进度待核对';
 const caption = known ? frame.percent+'%' : '—';
 return {tag:'column_set',flex_mode:'stretch',columns:[
  {tag:'column',width:'weighted',weight:3,vertical_align:'center',elements:[cardHeading(title),...(description ? [cardText(description)] : [])]},
  {tag:'column',width:'weighted',weight:1,vertical_align:'center',elements:[ring(frame.percent,caption,template)]},
 ]};
}

export function progressPayload(run, jobs, finished, sequence) {
 const final = Boolean(finished);
 const template = finished?.card.header.template ?? 'blue';
 const frame = Array.isArray(jobs) ? progressFrame(run,jobs,template==='green') : null;
 if (!frame && !final) return null;
 const snapshot = frame ?? {percent:template==='green' ? 100 : 0, rows:[]};
 const type = run.workflow_id===serverCiWorkflow ? 'ci' : 'deploy';
 const title = type==='ci' ? '代码检查' : '测试部署';
 const branch = type==='deploy' ? 'test' : String(run.head_branch ?? '').replace(/[\p{Cc}\p{Cf}]/gu,' ').slice(0,120);
 const header = finished?.card.header ?? notificationHeader('blue', '花火服务端 · '+title,
  type==='deploy' ? '环境：测试环境' : '分支：'+branch,server,branch);
 const elapsed = final ? null : describeDuration(run.run_started_at,sequence);
 const stages = snapshot.rows.map(({label,status})=>{
  const mark = {已通过:'✅',进行中:'🔵',失败:'❌',超时:'❌',已取消:'⚪',已跳过:'⚪',待开始:'⚪'}[status];
  return mark+' '+label+' · '+status;
 }).join('\n');
 const elements = [progressBanner(snapshot,template,elapsed,Array.isArray(jobs) || template==='green')];
 if (stages && !final) elements.push({tag:'hr'},{tag:'markdown',content:stages});
 if (type==='ci' && !final) elements.push(...changeSummarySection(run));
 elements.push({tag:'hr'},...(finished?.card.body.elements ?? [{
  tag:'markdown',content:`[${type==='ci' ? 'Actions' : '部署记录'}](https://github.com/${server}/actions/runs/${run.id}/attempts/${run.run_attempt})`,
 }]));
 return {
  repository:server,repositoryId:serverId,runId:run.id,attempt:run.run_attempt,sha:run.head_sha,
  conclusion:finished?.conclusion ?? 'in_progress',
  progress:{sequence,percent:snapshot.percent,final},
  card:{schema:'2.0',config:{update_multi:true},header,body:{vertical_spacing:'8px',elements}},
 };
}

export async function watchProgress(eventRun, repository, read, send, {
 now=Date.now, pause=delay, budgetMs=86*60_000,
}={}) {
 const type = progressContext(eventRun,repository);
 if (!type || eventRun.status!=='in_progress') return;
 const path = `/actions/runs/${eventRun.id}/attempts/${eventRun.run_attempt}`;
 const deadline = now()+budgetMs;
 let lastState;
 let readErrors = 0;
 while (now()<deadline) {
  let verified, details;
  try {
   verified = await read(path);
   const currentType = progressContext(verified,repository);
   if (currentType!==type || ['id','run_attempt','head_sha','head_branch','event'].some(key=>verified[key]!==eventRun[key])) {
    throw Error('NOTIFICATION_PROGRESS_RUN_MISMATCH');
   }
   if (verified.status==='completed') return;
   details = await read(path+'/jobs?per_page=100');
   if (!Array.isArray(details?.jobs) || (details.total_count ?? details.jobs.length)!==details.jobs.length) throw Error('NOTIFICATION_PROGRESS_JOBS_UNAVAILABLE');
   readErrors=0;
  } catch (error) {
   if (++readErrors>=3 || error.message==='NOTIFICATION_PROGRESS_RUN_MISMATCH') throw error;
   await pause(20_000);
   continue;
  }
  const jobs = details.jobs;
  const frame = progressFrame(verified,jobs);
  const state = frame && JSON.stringify(frame);
  if (state && state!==lastState && now()<deadline) {
   await send(progressPayload(verified,jobs,null,now()));
   lastState=state;
  }
  await pause(20_000);
 }
}
