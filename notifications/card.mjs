import {parseSourceMessage,sourceRef} from './local-source.mjs';
import {displayText,displayResult,displayFailure} from './display.mjs';
// Shared formatter. Only GitHub API data from the default-branch workflow is used.
export const repositories = {
 'kyriswu/huahuo-server': {id:1415659399,label:'花火 Server',workflows:{'Server CI':'.github/workflows/release-smoke-check.yml','Main release readiness':'.github/workflows/main-release-readiness.yml','Release smoke':'.github/workflows/release-smoke.yml','Test server release':'.github/workflows/test-server-release.yml'}},
 'kyriswu/huahuo-agent': {id:1427064230,label:'花火 Agent',workflows:{'Agent CI':'.github/workflows/agent-ci.yml','Main release readiness':'.github/workflows/main-release-readiness.yml'}},
 'kyriswu/huahuo-auth': {id:1475357115,label:'花火 Auth',workflows:{'Auth shared service · test ACK':'.github/workflows/test-ack.yml'}},
 'kyriswu/huahuo-monitor': {id:1466054194,label:'花火监控',workflows:{'Monitoring test ACK':'.github/workflows/test-ack.yml'}},
 'kyriswu/huahuo-doc-parse': {id:1458152419,label:'花火文档解析',workflows:{'Docling CPU':'.github/workflows/publish-acr.yml'}},
 'kyriswu/huahuo-funasr': {id:1460054211,label:'花火语音识别',workflows:{'SenseVoiceSmall CPU':'.github/workflows/publish-acr.yml'}},
};
const isPositiveId = value => Number.isSafeInteger(value) && value > 0;
const conclusions = new Set(['success','failure','cancelled','timed_out','action_required','neutral','skipped','stale','startup_failure']);
const failureReasons = new Map([
  ['failure', '检查未通过，请查看运行记录了解原因'],
  ['timed_out', '任务达到运行时间上限'],
  ['startup_failure', '任务启动失败'],
]);
const chinaTime = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit',
});
const changeHeading = /^(?:改动|变更|主要改动|主要变更|本次改动|本次变更|本次变更重点|变更内容|变更摘要|summary|what changed)[：:]?$/iu;

function singleLine(value) {
  if (typeof value !== 'string') return '';
  const line = value.split(/\r\n|[\r\n\u2028\u2029]/u, 1)[0].replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim();
  return Array.from(line).slice(0, 160).join('');
}

function changeHighlights(pr, run) {
  const title = singleLine(pr?.title) || singleLine(run.head_commit?.message);
  const points = new Set(title ? [title] : []);
  const body = typeof pr?.body === 'string' ? pr.body.slice(0, 8192) : '';
  const lines = body.replace(/<!--[\s\S]*?(?:-->|$)/gu, '').split(/\r\n|\r|\n/u);
  let sectionLevel = 0;
  let fence = '';
  for (const rawLine of lines) {
    const line = rawLine.trim();
    const marker = /^(`{3,}|~{3,})(.*)$/u.exec(line);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (marker[1].startsWith(fence) && !marker[2].trim()) fence = '';
      continue;
    }
    if (fence || !line) continue;

    const heading = /^(#{1,6})\s+(.+?)\s*#*$/u.exec(line);
    if (heading) {
      if (sectionLevel && heading[1].length <= sectionLevel) break;
      if (!sectionLevel && changeHeading.test(heading[2])) sectionLevel = heading[1].length;
      continue;
    }
    if (!sectionLevel || /^[<>]/u.test(line) || /^(?: {4}|\t)/u.test(rawLine)) continue;
    const item = singleLine(line.replace(/^(?:[-+*]|\d+[.)])\s+/u, '').replace(/`([^`]+)`/gu, '$1'));
    if (item) points.add(item);
    if (points.size >= 3) break;
  }
  return points.size ? [...points] : ['查看提交详情'];
}

function markdownLiteral(text) {
  // Feishu interprets both Markdown and its own HTML tags. Render PR text literally.
  return text.replace(/[\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e]/gu, character => '&#' + character.charCodeAt(0) + ';');
}

function describeTime(run) {
  const start = Date.parse(run.run_started_at);
  const end = Date.parse(run.updated_at);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return 'Actions 运行时间见详情';
  const seconds = Math.floor((end - start) / 1000);
  const duration = [Math.floor(seconds / 60) + ' 分', (seconds % 60) + ' 秒'].join(' ');
  return chinaTime.format(start) + ' → ' + chinaTime.format(end) + '（' + duration + '）';
}


function validateRun(run, repository) {
 const config = repositories[repository];
 if (!config || run?.repository?.full_name !== repository || run.repository.id !== config.id
  || !Object.hasOwn(config.workflows, run.name) || (typeof run.path !== 'string' || run.path.split('@', 1)[0] !== config.workflows[run.name])
  || !isPositiveId(run.id) || !isPositiveId(run.run_attempt) || !/^[a-f0-9]{40}$/.test(run.head_sha)
  || run.status !== 'completed' || !conclusions.has(run.conclusion)) throw Error('NOTIFICATION_EVENT_INVALID');
}

async function testReleaseSha(run, jobs, read) {
 const intended = /^测试环境更新 · ([a-f0-9]{40}) · CI [1-9]\d*$/u.exec(run.display_title ?? '')?.[1];
 const candidates = jobs.filter(job=>job.name === 'Check test deployment eligibility'
  && isPositiveId(job.id) && job.run_id === run.id && job.head_sha === run.head_sha);
 if (candidates.length !== 1) return intended ?? null;
 const logs = await read(`/actions/jobs/${candidates[0].id}/logs`).catch(()=>null);
 if (typeof logs !== 'string' || Buffer.byteLength(logs) > 2*1024*1024) return intended ?? null;
 const revisions = new Set();
 for (const line of logs.split('\n')) {
  const match = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z (\{.*\})\r?$/u.exec(line);
  if (!match) continue;
  let record;
  try { record = JSON.parse(match[1]); } catch { continue; }
  if (['candidate-verified','skipped'].includes(record?.status) && record.controlSha === run.head_sha
   && /^[a-f0-9]{40}$/.test(record.targetSha ?? '')) revisions.add(record.targetSha);
 }
 if(revisions.size > 1)return null;
 const verified=[...revisions][0];
 if(verified&&intended&&verified!==intended)return null;
 return verified ?? intended ?? null;
}

async function testBranchSource(pr, prs, commit, sha, read) {
 const head = singleLine(pr?.head?.ref);
 if (head) return 'origin/' + head;
 if(sha) {
  try {
   const ref=await read('/git/ref/'+sourceRef(sha).slice('refs/'.length));
   if(ref?.ref===sourceRef(sha)&&ref.object?.type==='commit'&&/^[a-f0-9]{40}$/.test(ref.object.sha)) {
    const note=await read('/git/commits/'+ref.object.sha);
    const source=note?.sha===ref.object.sha?parseSourceMessage(note.message,sha):null;
    if(source)return source;
   }
  }catch{}
 }
 if (pr || !Array.isArray(prs) || prs.length >= 100) return '来源未确认';
 if (commit?.sha === sha && Array.isArray(commit.parents) && commit.parents.length > 1) {
  const message = singleLine(commit.commit?.message);
  const local = /^Merge branch '([^']+)'(?: into test)?$/u.exec(message);
  if (local) return 'local/' + local[1];
  const remote = /^Merge remote-tracking branch '([^']+\/[^']+)'(?: into test)?$/u.exec(message);
  if (remote) return remote[1];
 }
 return '来源未记录';
}

function pullRequestSource(run, prs, repository) {
 const matches = list => Array.isArray(list) ? list.filter(pr=>isPositiveId(pr?.number)
  && singleLine(pr.base?.ref) && pr.head?.ref === run.head_branch
  && (pr.base.repo?.full_name === repository || pr.base.repo?.id === repositories[repository].id)) : [];
 // GitHub keeps the run linked to its PR even when that PR receives newer commits.
 const associated = matches(run.pull_requests);
 const candidates = associated.length ? associated : matches(prs);
 return candidates.length === 1 ? candidates[0] : null;
}

export async function prepareNotification(event, read) {
 const logs=new Map();
 const readEvidence=path=>{
  if(!path.endsWith('/logs'))return read(path);
  if(!logs.has(path))logs.set(path,read(path));
  return logs.get(path);
 };
 const repository = event.repository?.full_name;
 const run = event.workflow_run;
 validateRun(run, repository);
 if (event.repository.id !== repositories[repository].id) throw Error('NOTIFICATION_EVENT_INVALID');
 const verified = await read(`/actions/runs/${run.id}/attempts/${run.run_attempt}`);
 validateRun(verified, repository);
 for (const key of ['id','run_attempt','name','head_sha','event','head_branch','conclusion']) {
  if (verified[key] !== run[key]) throw Error('NOTIFICATION_EVENT_MISMATCH');
 }
 const server=repository==='kyriswu/huahuo-server';
 const pullRequestRun=['pull_request','pull_request_target'].includes(verified.event);
 // Standalone control-branch summaries do not describe a test environment update.
 if(server&&(run.name==='Main release readiness'||(run.name==='Server CI'&&run.head_branch==='main'&&!pullRequestRun)))return null;
 if(server&&run.name==='Server CI'&&run.head_branch==='test'&&run.event==='push'&&run.conclusion==='success') {
  const downstream=await read('/actions/workflows/test-server-release.yml').catch(()=>null);
  if(downstream?.state==='active')return null;
 }
 const github = 'https://github.com/' + repository;
 const passed = run.conclusion === 'success';
 const serverRelease = repository === 'kyriswu/huahuo-server' && run.name === 'Test server release';
 const details = await read(`/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`).catch(()=>null);
 const jobs = Array.isArray(details?.jobs) ? details.jobs : [];
 let upstream=null;
 const triggerId=serverRelease?/^测试环境更新 · [a-f0-9]{40} · CI ([1-9]\d*)$/u.exec(verified.display_title ?? '')?.[1]:null;
 if(triggerId) {
  const ci=await read('/actions/runs/'+triggerId).catch(()=>null);
  if(ci?.id===Number(triggerId)&&ci.name==='Server CI'&&ci.head_branch==='test'&&ci.event==='push'
   &&ci.repository?.full_name===repository&&ci.head_sha===verified.display_title.split(' · ')[1])upstream=ci;
  // A failed CI already sends its own immediate result; its skipped child is not a success.
  if(upstream?.status==='completed'&&upstream.conclusion!=='success')return null;
 }
 if(serverRelease&&!triggerId&&jobs.length&&jobs.every(job=>job.conclusion==='skipped'))return null;
 const displaySha = serverRelease ? await testReleaseSha(verified,jobs,readEvidence) : run.head_sha;
 const displayBranch = serverRelease ? 'test' : singleLine(run.head_branch);
 const testUpdate = serverRelease || (displayBranch === 'test' && run.event === 'push');
 const [prs, commit] = displaySha ? await Promise.all([
  read('/commits/' + displaySha + '/pulls?per_page=100').catch(()=>null),
  testUpdate ? read('/commits/' + displaySha).catch(()=>null) : null,
 ]) : [null,null];
 const requestPr = pullRequestRun ? pullRequestSource(verified,prs,repository) : null;
 const pr = Array.isArray(prs) ? prs.find(pr=>isPositiveId(pr?.number) && pr.base?.repo?.full_name === repository
  && (pullRequestRun ? pr.number === requestPr?.number
   : pr.merged_at && pr.base.ref === displayBranch && pr.merge_commit_sha === displaySha)) ?? requestPr : requestPr;
 const branchPr = pullRequestRun ? requestPr : pr;
 let branchText = displayBranch;
 if (singleLine(branchPr?.base?.ref) && singleLine(branchPr?.head?.ref)) {
  branchText = 'origin/' + singleLine(branchPr.base.ref) + ' <- origin/' + singleLine(branchPr.head.ref);
 } else if (pullRequestRun) branchText = '目标未确认 <- origin/' + displayBranch;
 else if (testUpdate) branchText = 'origin/test <- ' + await testBranchSource(pr,prs,commit,displaySha,read);
 const failedJob = jobs.find(job=>isPositiveId(job?.id) && failureReasons.has(job.conclusion)
  && !['Server CI','Release impact report'].includes(job.name))
  ?? jobs.find(job=>isPositiveId(job?.id) && failureReasons.has(job.conclusion));
 const runUrl = `${github}/actions/runs/${run.id}/attempts/${run.run_attempt}`;
 const links = [failedJob ? `[查看失败详情](${github}/actions/runs/${run.id}/job/${failedJob.id})` : `[查看运行记录](${runUrl})`];
 if(pr) links.push(`[查看代码变更 #${pr.number}](${github}/pull/${pr.number})`);
 const elements = [];
 const textLine = content=>({tag:'div',text:{tag:'plain_text',content}});
 if (!passed && failedJob) {
  const step = Array.isArray(failedJob.steps) ? failedJob.steps.find(step=>failureReasons.has(step?.conclusion)) : null;
  const jobLabel=displayText(singleLine(failedJob.name));
  elements.push(textLine('失败位置  ' + [jobLabel,displayText(singleLine(step?.name))].filter(Boolean).join(' / ')));
  const reason=serverRelease&&failedJob.name==='Check test deployment eligibility'
   ?displayFailure(await readEvidence(`/actions/jobs/${failedJob.id}/logs`).catch(()=>null)):null;
  elements.push(textLine('失败原因  ' + (reason??failureReasons.get(failedJob.conclusion))));
 }
 const deploymentNames = {
  'kyriswu/huahuo-monitor': {'Monitoring test ACK':['Deploy to test ACK']},
  'kyriswu/huahuo-server': {'Test server release':['Deploy to test ACK']},
  'kyriswu/huahuo-auth': {'Auth shared service · test ACK':['Deploy the shared Auth to test ACK']},
 };
 const deployment = jobs.filter(job=>(deploymentNames[repository]?.[run.name] ?? []).includes(job.name));
 const jobsComplete = Array.isArray(details?.jobs) && (details.total_count ?? jobs.length) <= jobs.length;
 const deploymentText = !jobsComplete ? '部署状态未确认，查看 Actions' : !deployment.length ? '本次未执行部署'
  : deployment.slice(0,3).map(job=>displayText(singleLine(job.name)) + '：' + displayResult(job.conclusion)).join('；')
   + (deployment.length > 3 ? `；另 ${deployment.length-3} 项，见 Actions` : '');
 const status = ({success:'通过',failure:'失败',cancelled:'已取消',timed_out:'超时',skipped:'已跳过',neutral:'中立',action_required:'需人工处理',stale:'已过期',startup_failure:'启动失败'})[run.conclusion];
 const kind = serverRelease ? '测试环境更新' : ['Server CI','Agent CI'].includes(run.name) ? '代码检查' : singleLine(run.name);
 const updateStatus=!jobsComplete?'结果待核对':deployment.length
  ?deployment.map(job=>({success:'成功',failure:'失败',timed_out:'超时',cancelled:'已取消',skipped:'未执行'})[job.conclusion]??'结果待核对').join('；'):'未执行';
 const candidate=jobs.find(job=>job.name==='Check test deployment eligibility');
 const summary=serverRelease?[
  '**代码检查** '+(upstream?.conclusion==='success'||(!triggerId&&run.event==='workflow_run')?'通过':'结果待核对'),
  '**发布前检查** '+({success:'通过',failure:'失败',timed_out:'超时',cancelled:'已取消',skipped:'未执行'}[candidate?.conclusion]??'结果待核对'),
  '**部署到测试 K8s 集群** '+updateStatus,
 ]:['**部署状态** '+markdownLiteral(deploymentText)];
 const revisionLabel = serverRelease ? (deployment.some(job=>job.conclusion === 'success') ? '**发布提交** ' : '**候选提交** ') : '**提交** ';
 const changes = serverRelease ? {head_commit:commit?.sha === displaySha ? commit.commit : null} : verified;
 elements.push(
  {tag:'markdown',content:[
   revisionLabel + (displaySha?.slice(0,7) ?? '未确认') + (run.run_attempt > 1 ? ' · 第 ' + run.run_attempt + ' 次运行' : ''),
   '**时间（北京时间）** ' + describeTime(upstream?.run_started_at?{...verified,run_started_at:upstream.run_started_at}:verified),
   ...summary,
  ].join('\n\n')},
  {tag:'markdown',content:'**本次变更重点**\n\n' + changeHighlights(pr,changes).map(point=>'- ' + markdownLiteral(displayText(point))).join('\n')},
  {tag:'markdown',content:links.join(' · ')},
 );
 const card = {schema:'2.0',header:{template:passed?'green':run.conclusion==='cancelled'?'grey':'red',
  title:{tag:'plain_text',content:repositories[repository].label + ' · ' + kind + ' ' + (serverRelease?(run.conclusion==='success'?updateStatus:status):status)},
  subtitle:{tag:'plain_text',content:'分支：' + branchText}},body:{elements}};
 if (Buffer.byteLength(JSON.stringify({card})) > 11000) throw Error('NOTIFICATION_CARD_TOO_LARGE');
 return {repository,repositoryId:repositories[repository].id,runId:run.id,attempt:run.run_attempt,sha:run.head_sha,conclusion:run.conclusion,card};
}
