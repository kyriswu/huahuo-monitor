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
  ['failure', '检查未通过，详情见任务日志'],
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
 const candidates = jobs.filter(job=>job.name === 'Check test deployment eligibility'
  && isPositiveId(job.id) && job.run_id === run.id && job.head_sha === run.head_sha);
 if (candidates.length !== 1) return null;
 const logs = await read(`/actions/jobs/${candidates[0].id}/logs`).catch(()=>null);
 if (typeof logs !== 'string' || Buffer.byteLength(logs) > 2*1024*1024) return null;
 const revisions = new Set();
 for (const line of logs.split('\n')) {
  const match = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z (\{.*\})\r?$/u.exec(line);
  if (!match) continue;
  let record;
  try { record = JSON.parse(match[1]); } catch { continue; }
  if (['candidate-verified','skipped'].includes(record?.status) && record.controlSha === run.head_sha
   && /^[a-f0-9]{40}$/.test(record.targetSha ?? '')) revisions.add(record.targetSha);
 }
 return revisions.size === 1 ? [...revisions][0] : null;
}

function testBranchSource(pr, prs, commit, sha) {
 const head = singleLine(pr?.head?.ref);
 if (head) return 'origin/' + head;
 if (pr || !Array.isArray(prs) || prs.length >= 100) return '来源未确认';
 if (commit?.sha === sha && Array.isArray(commit.parents) && commit.parents.length > 1) {
  const message = singleLine(commit.commit?.message);
  const local = /^Merge branch '([^']+)'(?: into test)?$/u.exec(message);
  if (local) return 'local/' + local[1];
  const remote = /^Merge remote-tracking branch '([^']+\/[^']+)'(?: into test)?$/u.exec(message);
  if (remote) return remote[1];
 }
 return 'local/test';
}

export async function prepareNotification(event, read) {
 const repository = event.repository?.full_name;
 const run = event.workflow_run;
 validateRun(run, repository);
 if (event.repository.id !== repositories[repository].id) throw Error('NOTIFICATION_EVENT_INVALID');
 const verified = await read(`/actions/runs/${run.id}/attempts/${run.run_attempt}`);
 validateRun(verified, repository);
 for (const key of ['id','run_attempt','name','head_sha','event','head_branch','conclusion']) {
  if (verified[key] !== run[key]) throw Error('NOTIFICATION_EVENT_MISMATCH');
 }
 const github = 'https://github.com/' + repository;
 const passed = run.conclusion === 'success';
 const serverRelease = repository === 'kyriswu/huahuo-server' && run.name === 'Test server release';
 const details = await read(`/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`).catch(()=>null);
 const jobs = Array.isArray(details?.jobs) ? details.jobs : [];
 const displaySha = serverRelease ? await testReleaseSha(run,jobs,read) : run.head_sha;
 const displayBranch = serverRelease ? 'test' : singleLine(run.head_branch);
 const testUpdate = serverRelease || (displayBranch === 'test' && run.event === 'push');
 const [prs, commit] = displaySha ? await Promise.all([
  read('/commits/' + displaySha + '/pulls?per_page=100').catch(()=>null),
  testUpdate ? read('/commits/' + displaySha).catch(()=>null) : null,
 ]) : [null,null];
 const pr = Array.isArray(prs) ? prs.find(pr=>isPositiveId(pr?.number) && pr.merged_at
  && pr.base?.ref === displayBranch && pr.base.repo?.full_name === repository && pr.merge_commit_sha === displaySha) : null;
 let branchText = displayBranch;
 if (testUpdate) branchText = 'origin-test <- ' + testBranchSource(pr,prs,commit,displaySha);
 const failedJob = jobs.find(job=>isPositiveId(job?.id) && failureReasons.has(job.conclusion)
  && !['Server CI','Release impact report'].includes(job.name))
  ?? jobs.find(job=>isPositiveId(job?.id) && failureReasons.has(job.conclusion));
 const runUrl = `${github}/actions/runs/${run.id}/attempts/${run.run_attempt}`;
 const links = [failedJob ? `[查看失败任务](${github}/actions/runs/${run.id}/job/${failedJob.id})` : `[查看 Actions](${runUrl})`];
 if(pr) links.push(`[查看 PR #${pr.number}](${github}/pull/${pr.number})`);
 const elements = [];
 const textLine = content=>({tag:'div',text:{tag:'plain_text',content}});
 if (!passed && failedJob) {
  const step = Array.isArray(failedJob.steps) ? failedJob.steps.find(step=>failureReasons.has(step?.conclusion)) : null;
  elements.push(textLine('失败阶段  ' + [singleLine(failedJob.name),singleLine(step?.name)].filter(Boolean).join(' / ')));
  elements.push(textLine('失败原因  ' + failureReasons.get(failedJob.conclusion)));
 }
 const deploymentNames = {
  'kyriswu/huahuo-monitor': {'Monitoring test ACK':['Deploy to test ACK']},
  'kyriswu/huahuo-server': {'Test server release':['Deploy to test ACK']},
  'kyriswu/huahuo-auth': {'Auth shared service · test ACK':['Deploy the shared Auth to test ACK']},
 };
 const deployment = jobs.filter(job=>(deploymentNames[repository]?.[run.name] ?? []).includes(job.name));
 const jobsComplete = Array.isArray(details?.jobs) && (details.total_count ?? jobs.length) <= jobs.length;
 const deploymentText = !jobsComplete ? '部署状态未确认，查看 Actions' : !deployment.length ? '本次未执行部署'
  : deployment.slice(0,3).map(job=>singleLine(job.name) + '：' + (conclusions.has(job.conclusion) ? job.conclusion : 'unknown')).join('；')
   + (deployment.length > 3 ? `；另 ${deployment.length-3} 项，见 Actions` : '');
 const status = ({success:'通过',failure:'失败',cancelled:'已取消',timed_out:'超时',skipped:'已跳过',neutral:'中立',action_required:'需人工处理',stale:'已过期',startup_failure:'启动失败'})[run.conclusion];
 const kind = serverRelease ? '测试环境发布' : ['Server CI','Agent CI'].includes(run.name) ? 'CI' : singleLine(run.name);
 const revisionLabel = serverRelease ? (deployment.some(job=>job.conclusion === 'success') ? '**发布提交** ' : '**候选提交** ') : '**提交** ';
 const changes = serverRelease ? {head_commit:commit?.sha === displaySha ? commit.commit : null} : verified;
 elements.push(
  {tag:'markdown',content:[
   revisionLabel + (displaySha?.slice(0,7) ?? '未确认') + (run.run_attempt > 1 ? ' · 第 ' + run.run_attempt + ' 次运行' : ''),
   '**时间（北京时间）** ' + describeTime(verified),
   '**部署状态** ' + markdownLiteral(deploymentText),
  ].join('\n\n')},
  {tag:'markdown',content:'**本次变更重点**\n\n' + changeHighlights(pr,changes).map(point=>'- ' + markdownLiteral(point)).join('\n')},
  {tag:'markdown',content:links.join(' · ')},
 );
 const card = {schema:'2.0',header:{template:passed?'green':run.conclusion==='cancelled'?'grey':'red',
  title:{tag:'plain_text',content:repositories[repository].label + ' · ' + kind + ' ' + status},
  subtitle:{tag:'plain_text',content:'分支：' + branchText}},body:{elements}};
 if (Buffer.byteLength(JSON.stringify({card})) > 11000) throw Error('NOTIFICATION_CARD_TOO_LARGE');
 return {repository,repositoryId:repositories[repository].id,runId:run.id,attempt:run.run_attempt,sha:run.head_sha,conclusion:run.conclusion,card};
}
