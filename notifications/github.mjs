export const serverCiWorkflow = 418996786;
export const serverCiPath = '.github/workflows/release-smoke-check.yml';
const candidateCiPath = /^\/actions\/workflows\/release-smoke-check\.yml\/runs\?branch=test&event=push&status=success&head_sha=[a-f0-9]{40}&per_page=10$/u;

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
 return async path=>{
  if(!/^\/(?:actions\/runs\/[1-9]\d*(?:\/attempts\/[1-9]\d*(?:\/jobs\?per_page=100)?)?|actions\/workflows\/test-server-release\.yml|commits\/[a-f0-9]{40}(?:\/pulls\?per_page=100)?|git\/ref\/notes\/huahuo-test-source\/[a-f0-9]{40}|git\/commits\/[a-f0-9]{40}|actions\/jobs\/[1-9]\d*\/logs)$/.test(path)
   && !(repository === 'kyriswu/huahuo-server' && candidateCiPath.test(path))) {
   throw Error('NOTIFICATION_GITHUB_PATH_INVALID');
  }
  const logs=path.endsWith('/logs');
  let response=await fetcher(`https://api.github.com/repos/${repository}${path}`,{
   headers:{Accept:'application/vnd.github+json',Authorization:`Bearer ${token}`,'X-GitHub-Api-Version':'2022-11-28'},
   redirect:'manual',signal:AbortSignal.timeout(10000),
  });
  if(logs&&response.status===302) {
   const location=response.headers.get('location');
   await response.body?.cancel();
   const url=new URL(location);
   if(url.protocol!=='https:'||!url.hostname.endsWith('.blob.core.windows.net')||url.username||url.password||url.port||url.hash) {
    throw Error('NOTIFICATION_GITHUB_LOG_REDIRECT_INVALID');
   }
   // GitHub returns a short-lived signed URL. Never forward the repository token.
   response=await fetcher(url.href,{redirect:'error',signal:AbortSignal.timeout(10000)});
  }
  if(!response.ok){await response.body?.cancel();throw Error('NOTIFICATION_GITHUB_READ_FAILED');}
  const body=await readBounded(response);
  return logs?body:JSON.parse(body);
 };
}
