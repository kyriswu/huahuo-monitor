import {parseSourceMessage,sourceRef} from './local-source.mjs';
import {displayText,displayResult} from './display.mjs';
import {productionWorkflows, productionCard} from './production.mjs';
import {serverReleaseCard} from './server-release.mjs';
import {serverCiWorkflow, serverCiPath, serverReleaseWorkflow, serverReleasePath} from './github.mjs';
import {cardField, cardHeading, cardText, describeDuration, metadataColumn, notificationHeader} from './card-layout.mjs';
const serverRepo = 'kyriswu/huahuo-server';
// A run with run-name can expose the title as name in the GitHub run API.
const smokeWorkflow = 418998333;
const serverWorkflows = new Map([
 [serverCiWorkflow, serverCiPath],
 [serverReleaseWorkflow, serverReleasePath],
 [smokeWorkflow, '.github/workflows/release-smoke.yml'],
]);
// Shared formatter. Only GitHub API data from the default-branch workflow is used.
const repositories = {
 [serverRepo]: {
  id:1415659399,label:'花火服务端',
 },
 'kyriswu/huahuo-agent': {
  id:1427064230,label:'花火 Agent',workflow:'Agent CI',path:'.github/workflows/agent-ci.yml',
 },
 'kyriswu/huahuo-auth': {
  id:1475357115,label:'花火 Auth',workflow:'Auth shared service · test ACK',path:'.github/workflows/test-ack.yml',
  checkJob:'Test and build Auth',
 },
 'kyriswu/huahuo-monitor': {
  id:1466054194,label:'花火监控',workflow:'Monitoring test ACK',path:'.github/workflows/test-ack.yml',
  checkJob:'Validate monitoring stack',
 },
 'kyriswu/huahuo-doc-parse': {
  id:1458152419,label:'花火文档解析',workflow:'Docling CPU',path:'.github/workflows/publish-acr.yml',
  checkJob:'Validate Docling CPU',
 },
 'kyriswu/huahuo-funasr': {
  id:1460054211,label:'花火语音识别',workflow:'SenseVoiceSmall CPU',path:'.github/workflows/publish-acr.yml',
  checkJob:'Validate API and image configuration',
 },
};
const isPositiveId = value => Number.isSafeInteger(value) && value > 0;
const conclusions = new Set(['success','failure','cancelled','timed_out','action_required','neutral','skipped','stale','startup_failure']);
const failures = new Set(['failure', 'timed_out', 'startup_failure']);
const prContextPattern = /^PR 检查记录 · ([1-9][0-9]{0,15}) · (\S{1,160}) · (\S{1,160}) · ([a-f0-9]{40}) · ([1-9][0-9]{0,15})$/u;

function singleLine(value) {
  if (typeof value !== 'string') return '';
  const line = value.split(/\r\n|[\r\n\u2028\u2029]/u, 1)[0].replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim();
  return Array.from(line).slice(0, 160).join('');
}

function validateRun(run, repository) {
 const config = repositories[repository];
 const production = productionWorkflows.get(repository);
 const path = production && run?.workflow_id === production.id ? production.path
  : repository === serverRepo ? serverWorkflows.get(run?.workflow_id)
  : run?.name === config?.workflow ? config?.path : undefined;
 if (!path || run?.repository?.full_name !== repository || run.repository.id !== config.id
  || typeof run.path !== 'string' || run.path.split('@', 1)[0] !== path
  || !isPositiveId(run.id) || !isPositiveId(run.run_attempt) || !/^[a-f0-9]{40}$/.test(run.head_sha)
  || run.status !== 'completed' || !conclusions.has(run.conclusion)) throw Error('NOTIFICATION_EVENT_INVALID');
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

async function recordedPullRequest(run, details, read) {
 const jobs = details?.jobs;
 if (!Array.isArray(jobs) || (details.total_count ?? jobs.length) !== jobs.length) return null;
 const checks = jobs.filter(job=>job?.name === 'Server code checks' && isPositiveId(job.id));
 const steps = checks.length === 1 ? checks[0].steps : null;
 const records = Array.isArray(steps) ? steps.filter(step=>step?.name?.startsWith('PR 检查记录 · ')) : [];
 if (records.length !== 1 || records[0].conclusion !== 'success') return null;
 const match = prContextPattern.exec(records[0].name);
 if (!match) return null;
 const [, prNumber, target, source, sha, sourceRepositoryId] = match;
 const number = Number(prNumber);
 const sourceId = Number(sourceRepositoryId);
 if (!isPositiveId(number) || !isPositiveId(sourceId) || singleLine(target) !== target
  || source !== run.head_branch || sha !== run.head_sha || sourceId !== run.head_repository?.id) return null;
 const pr = await read('/pulls/' + number).catch(()=>null);
 if (pr?.number !== number || pr.base?.repo?.id !== run.repository.id
  || pr.head?.ref !== source || pr.head?.repo?.id !== sourceId) return null;
 // The current PR may have moved to a new target or received more commits.
 return {number,base:{ref:target},head:{ref:source}};
}

function commitAuthor(commit, run) {
 const exactCommit = commit?.sha === run.head_sha ? commit : null;
 const login = singleLine(exactCommit?.author?.login);
 if (login) return login;
 const verifiedHead = run.head_commit?.id === run.head_sha ? run.head_commit : null;
 const names = [exactCommit?.commit?.author?.name, verifiedHead?.author?.name].map(singleLine);
 return names.find(name => name && !name.includes('@')) ?? '未确认';
}

export async function prepareNotification(event, read, {deploymentInProgress}={}) {
 const repository = event.repository?.full_name;
 const run = event.workflow_run;
 validateRun(run, repository);
 const config = repositories[repository];
 if (event.repository.id !== config.id) throw Error('NOTIFICATION_EVENT_INVALID');
 const verified = await read('/actions/runs/'+run.id+'/attempts/'+run.run_attempt);
 validateRun(verified, repository);
 const production = productionWorkflows.get(repository);
 const isProduction = production && production.id === run.workflow_id;
 const workflowKey = repository === serverRepo || isProduction ? 'workflow_id' : 'name';
 for (const key of ['id','run_attempt',workflowKey,'head_sha','event','head_branch','conclusion']) {
  if (verified[key] !== run[key]) throw Error('NOTIFICATION_EVENT_MISMATCH');
 }

 if (isProduction) {
  const card = await productionCard(verified, repository, config.label, production, read);
  return card ? notification(run, repository, config, card) : null;
 }
 const pullRequestRun = ['pull_request','pull_request_target'].includes(verified.event);
 if (repository === serverRepo && verified.workflow_id === serverReleaseWorkflow) {
  if (verified.head_branch !== 'main' || verified.head_repository?.id !== config.id ||
   !['workflow_run','workflow_dispatch'].includes(verified.event)) throw Error('NOTIFICATION_EVENT_INVALID');
  const card = await serverReleaseCard(verified, repository, config.label, read);
  return card ? notification(run, repository, config, card) : null;
 }
 if (repository === serverRepo && verified.workflow_id === serverCiWorkflow && run.head_branch === 'main' && !pullRequestRun) return null;

 const details = await read('/actions/runs/'+run.id+'/attempts/'+run.run_attempt+'/jobs?per_page=100').catch(()=>null);
 let jobs = Array.isArray(details?.jobs) ? details.jobs : [];
 if (config.checkJob) {
  if (!Array.isArray(details?.jobs) || (details.total_count ?? jobs.length) > jobs.length) {
   throw Error('NOTIFICATION_CHECK_JOBS_UNAVAILABLE');
  }
  jobs = jobs.filter(job=>job?.name === config.checkJob && isPositiveId(job.id));
  if (jobs.length > 1) throw Error('NOTIFICATION_CHECK_JOB_AMBIGUOUS');
  if (!conclusions.has(jobs[0]?.conclusion) || jobs[0].conclusion === 'skipped') return null;
 }
 const check = config.checkJob ? jobs[0] : null;
 const conclusion = check?.conclusion ?? run.conclusion;
 const passed = conclusion === 'success';
 const displayBranch = singleLine(run.head_branch);
 const testUpdate = displayBranch === 'test' && run.event === 'push';
 const deploymentHint = passed && testUpdate && repository === serverRepo && verified.workflow_id === serverCiWorkflow
  ? deploymentInProgress?.(verified,read) : null;
 const hasPrContext = repository === serverRepo && verified.workflow_id === serverCiWorkflow && verified.event === 'pull_request';
 const commitResponse = read('/commits/' + run.head_sha).catch(()=>null);
 const recordedPr = hasPrContext ? await recordedPullRequest(verified,details,read) : null;
 const [prs, commit] = await Promise.all([
  recordedPr ? null : read('/commits/' + run.head_sha + '/pulls?per_page=100').catch(()=>null),
  commitResponse,
 ]);
 const requestPr = pullRequestRun ? recordedPr ?? pullRequestSource(verified,prs,repository) : null;
 const pr = Array.isArray(prs) ? prs.find(pr=>isPositiveId(pr?.number) && pr.base?.repo?.full_name === repository
  && (pullRequestRun ? pr.number === requestPr?.number
   : pr.merged_at && pr.base.ref === displayBranch && pr.merge_commit_sha === run.head_sha)) ?? requestPr : requestPr;
 const branchPr = pullRequestRun ? requestPr : pr;
 let branchText = displayBranch;
 if (singleLine(branchPr?.base?.ref) && singleLine(branchPr?.head?.ref)) {
  branchText = 'origin/' + singleLine(branchPr.base.ref) + ' <- origin/' + singleLine(branchPr.head.ref);
 } else if (pullRequestRun) branchText = '目标未确认 <- origin/' + displayBranch;
 else if (testUpdate) branchText = 'origin/test <- ' + await testBranchSource(pr,prs,commit,run.head_sha,read);

 const failedJob = !passed && (jobs.find(job=>isPositiveId(job?.id) && failures.has(job.conclusion)
  && !['Server CI','Release impact report'].includes(job.name))
  ?? jobs.find(job=>isPositiveId(job?.id) && failures.has(job.conclusion)));
 const github = 'https://github.com/' + repository;
 const job = failedJob || check;
 const runUrl = github + '/actions/runs/' + run.id;
 const detailUrl = job ? runUrl + '/job/' + job.id : runUrl + '/attempts/' + run.run_attempt;
 const links = ['[Actions](' + detailUrl + ')'];
 if (pr) links.push('[PR #' + pr.number + '](' + github + '/pull/' + pr.number + ')');

 const duration = check ? describeDuration(check.started_at,check.completed_at) : describeDuration(verified.run_started_at,verified.updated_at);
 const columns = [metadataColumn('提交人',commitAuthor(commit,verified))];
 if (duration) columns.push(metadataColumn('耗时',duration));
 if (run.run_attempt > 1) columns.push(metadataColumn('运行次数','第 ' + run.run_attempt + ' 次'));
 const elements = [{tag:'column_set',flex_mode:'stretch',columns}];
 const checkNames = check ? [check.name] : jobs.map(job=>job?.name)
  .filter(name=>['Server code checks','PostgreSQL and Redis integration','Agent CI'].includes(name));
 if (checkNames.length || failedJob) {
  elements.push({tag:'hr'},cardHeading('检查详情'));
  if (checkNames.length) elements.push(cardText([...new Set(checkNames.map(displayText))].join(' · ')));
  if (failedJob) {
   const step = Array.isArray(failedJob.steps) ? failedJob.steps.find(step=>failures.has(step?.conclusion)) : null;
   const labels = [failedJob.name,step?.name].map(name=>displayText(singleLine(name))).filter(Boolean);
   elements.push(...cardField('失败位置',labels.join(' / ')));
  }
 }
 if (await deploymentHint) elements.push(cardText('代码检查通过，已开始部署，请稍候几分钟'));
 elements.push({tag:'hr'},{tag:'markdown',content:links.join(' · ')});

 const status = passed ? '通过' : displayResult(conclusion);
 const subject = repository === serverRepo && verified.workflow_id === smokeWorkflow ? '部署后 API 验证' : '检查';
 const branchTag = pullRequestRun ? singleLine(requestPr?.base?.ref) || '目标未确认' : displayBranch || '分支未确认';
 const template = passed ? 'green' : conclusion === 'cancelled' ? 'grey' : 'red';
 const header = notificationHeader(template, config.label + ' · ' + subject + status, '分支：' + branchText, repository, branchTag);
 const card = {schema:'2.0',header,body:{vertical_spacing:'8px',elements}};
 return notification(run, repository, config, card);
}

function notification(run, repository, config, card) {
 if (Buffer.byteLength(JSON.stringify({card})) > 11000) throw Error('NOTIFICATION_CARD_TOO_LARGE');
 return {repository,repositoryId:config.id,runId:run.id,attempt:run.run_attempt,sha:run.head_sha,conclusion:run.conclusion,card};
}
