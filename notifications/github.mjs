import {setTimeout as delay} from 'node:timers/promises';

export const serverCiWorkflow = 418996786;
export const serverCiPath = '.github/workflows/release-smoke-check.yml';
export const serverReleaseWorkflow = 419017189;
export const serverReleasePath = '.github/workflows/test-server-release.yml';
const candidateCiPath = /^\/actions\/workflows\/release-smoke-check\.yml\/runs\?branch=test&event=push&status=success&head_sha=[a-f0-9]{40}&per_page=10$/u;
const deploymentRunsPath = '/actions/workflows/test-server-release.yml/runs?branch=main&event=workflow_run&per_page=12';
const serverPrPath = /^\/pulls\/[1-9][0-9]{0,15}$/u;

const isId = value => Number.isSafeInteger(value) && value > 0;

export async function waitForTestDeployment(ci, read, {timeoutMs=55_000, intervalMs=4_000}={}) {
 const signal = AbortSignal.timeout(timeoutMs);
 const expectedTitle = `测试环境更新 · ${ci.head_sha} · CI ${ci.id}`;
 const repositoryId = ci.repository.id;
 try {
  while (!signal.aborted) {
   const {workflow_runs:runs} = await read(deploymentRunsPath,signal);
   const matching = runs.filter(run=>run?.display_title === expectedTitle && run.event === 'workflow_run'
    && run.workflow_id === serverReleaseWorkflow && run.head_branch === 'main'
    && run.path?.split('@',1)[0] === serverReleasePath && run.repository?.id === repositoryId
    && run.head_repository?.id === repositoryId && isId(run.id) && isId(run.run_attempt));
   const active = matching.find(run=>run.status === 'in_progress');
   if (active) {
    const {jobs} = await read(`/actions/runs/${active.id}/attempts/${active.run_attempt}/jobs?per_page=100`,signal);
    const job = jobs.find(item=>item?.name?.replaceAll('K8s','K8S') === '部署到测试 K8S 集群' && item.status === 'in_progress');
    const steps = job?.steps ?? [];
    const candidate = steps.find(step=>step.name === `发布候选 · ${ci.head_sha}` && step.conclusion === 'success');
    const deploy = steps.find(step=>step.name?.replaceAll('K8s','K8S') === '执行部署并核对测试 K8S 集群回执');
    if (candidate && deploy?.status === 'in_progress') return true;
    if (deploy?.status === 'completed') return false;
   } else if (matching.length && matching.every(run=>run.status === 'completed')) return false;
   await delay(intervalMs,undefined,{signal});
  }
 } catch {
  // A queued release or an unavailable status must not suppress the CI card.
 }
 return false;
}

export async function testCiRunId(sha, repositoryId, read) {
 const result = await read(`/actions/workflows/release-smoke-check.yml/runs?branch=test&event=push&status=success&head_sha=${sha}&per_page=10`).catch(()=>null);
 if (!Array.isArray(result?.workflow_runs)) return;
 return result.workflow_runs.find(run=>run?.head_sha === sha && run.head_branch === 'test'
  && run.event === 'push' && run.status === 'completed' && run.conclusion === 'success'
  && run.workflow_id === serverCiWorkflow && run.path === serverCiPath
  && run.repository?.id === repositoryId && run.head_repository?.id === repositoryId
  && Number.isSafeInteger(run.id) && run.id > 0)?.id;
}

async function readBounded(response) {
 const chunks=[];let size=0;
 try {
  for await(const chunk of response.body??[]) {
   size+=chunk.byteLength;
   if(size>2*1024*1024)throw Error('NOTIFICATION_GITHUB_READ_FAILED');
   chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
 } finally {await response.body?.cancel().catch(()=>undefined);}
}

export function githubReader(repository,token,fetcher=fetch) {
 if(!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)||!token)throw Error('NOTIFICATION_CONTEXT_INVALID');
 return async (path,signal)=>{
  if(!/^\/(?:actions\/runs\/[1-9]\d*(?:\/attempts\/[1-9]\d*(?:\/jobs\?per_page=100)?)?|actions\/workflows\/test-server-release\.yml|commits\/[a-f0-9]{40}(?:\/pulls\?per_page=100)?|git\/ref\/notes\/huahuo-test-source\/[a-f0-9]{40}|git\/commits\/[a-f0-9]{40}|actions\/jobs\/[1-9]\d*\/logs)$/.test(path)
   && !(repository === 'kyriswu/huahuo-server' && (candidateCiPath.test(path) || path === deploymentRunsPath || serverPrPath.test(path)))) {
   throw Error('NOTIFICATION_GITHUB_PATH_INVALID');
  }
  const logs=path.endsWith('/logs');
  const requestSignal = () => signal ? AbortSignal.any([signal,AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000);
  let response=await fetcher(`https://api.github.com/repos/${repository}${path}`,{
   headers:{Accept:'application/vnd.github+json',Authorization:`Bearer ${token}`,'X-GitHub-Api-Version':'2022-11-28'},
   redirect:'manual',signal:requestSignal(),
  });
  if(logs&&response.status===302) {
   const location=response.headers.get('location');
   await response.body?.cancel();
   const url=new URL(location);
   if(url.protocol!=='https:'||!url.hostname.endsWith('.blob.core.windows.net')||url.username||url.password||url.port||url.hash) {
    throw Error('NOTIFICATION_GITHUB_LOG_REDIRECT_INVALID');
   }
   // GitHub returns a short-lived signed URL. Never forward the repository token.
   response=await fetcher(url.href,{redirect:'error',signal:requestSignal()});
  }
  if(!response.ok){await response.body?.cancel();throw Error('NOTIFICATION_GITHUB_READ_FAILED');}
  const body=await readBounded(response);
  return logs?body:JSON.parse(body);
 };
}
