import {execFileSync} from 'node:child_process';
import {readFile,writeFile,mkdir,chmod} from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
const repository='kyriswu/huahuo-server';
const shaPattern=/^[a-f0-9]{40}$/;
const marker='HUAHUO_TEST_SOURCE_V1\n';
const hookMarker='# HUAHUO_TEST_SOURCE_HOOK_V1';
function git(cwd,args,input) {
 return execFileSync('git',args,{cwd,input,encoding:'utf8',timeout:60000,maxBuffer:256*1024,stdio:['pipe','pipe','pipe']}).trim();
}
export function sourceRef(sha) {
 if(!shaPattern.test(sha))throw Error('SOURCE_SHA_INVALID');
 return 'refs/notes/huahuo-test-source/'+sha;
}
export function parseSourceMessage(message,sha) {
 if(typeof message!=='string'||message.length>4096||!message.startsWith(marker))return null;
 try {
  const data=JSON.parse(message.slice(marker.length));
  return data.version===1&&data.repository===repository&&data.targetRef==='refs/heads/test'&&data.targetSha===sha
   &&typeof data.source==='string'&&data.source.length<=160&&/^[A-Za-z0-9._-]+\/[^\s\p{Cc}\p{Cf}]+$/u.test(data.source)
   ?data.source:null;
 } catch{return null;}
}
function branchSource(cwd,name) {
 git(cwd,['check-ref-format','--branch',name]);
 let full='';
 try{full=git(cwd,['rev-parse','--symbolic-full-name',name]);}catch{}
 if(full.startsWith('refs/remotes/'))return full.slice('refs/remotes/'.length);
 if(full.startsWith('refs/heads/'))return 'local/'+full.slice('refs/heads/'.length);
 // A source branch may already have been deleted after a successful merge.
 if(/^[a-f0-9]{40}$/.test(name)||name==='HEAD')throw Error('SOURCE_BRANCH_NOT_RECORDED');
 const remotes=git(cwd,['remote']).split('\n');
 return remotes.some(remote=>name.startsWith(remote+'/'))?name:'local/'+name;
}
function localSource(cwd,ref,sha) {
 if(!ref.startsWith('refs/heads/'))throw Error('SOURCE_BRANCH_NOT_RECORDED');
 if(ref!=='refs/heads/test')return 'local/'+ref.slice('refs/heads/'.length);
 const entry=git(cwd,['reflog','show','-1','--format=%H%x00%gs',ref]);
 const [revision,action]=entry.split('\0');
 if(revision!==sha)throw Error('SOURCE_REF_MOVED');
 const merge=/^merge ([^:]+):/u.exec(action);
 if(merge)return branchSource(cwd,merge[1]);
 const created=/^branch: Created from (.+)$/u.exec(action);
 if(created)return branchSource(cwd,created[1]);
 if(/^commit(?: \([^)]*\))?:/u.test(action))return 'local/test';
 throw Error('SOURCE_BRANCH_NOT_RECORDED');
}
export function recordPushSources(cwd,input,remote,expectedUrl) {
 if(remote!=='origin'||!input.includes(' refs/heads/test '))return;
 if(input.length>16384)throw Error('SOURCE_PUSH_TOO_LARGE');
 const updates=input.trim().split('\n').filter(Boolean).map(line=>line.split(' '));
 const targets=updates.filter(row=>row[2]==='refs/heads/test'&&row[1]!=='0'.repeat(40));
 if(!targets.length)return;
 if(git(cwd,['remote','get-url','--push','origin'])!==expectedUrl)throw Error('SOURCE_REMOTE_CHANGED');
 for(const [localRef,sha,,before] of targets) {
  if(!shaPattern.test(sha)||!shaPattern.test(before))throw Error('SOURCE_UPDATE_INVALID');
  const source=localSource(cwd,localRef,sha);
  const record={version:1,repository,targetRef:'refs/heads/test',targetSha:sha,source};
  const body=JSON.stringify(record),message=marker+body;
  if(parseSourceMessage(message,sha)!==source)throw Error('SOURCE_RECORD_INVALID');
  const blob=git(cwd,['hash-object','-w','--stdin'],body+'\n');
  const tree=git(cwd,['mktree'],`100644 blob ${blob}\t${sha}\n`);
  const date=git(cwd,['show','-s','--format=%cI',sha]);
  const commit=execFileSync('git',['-c','user.name=Huahuo source metadata','-c','user.email=notifications@example.invalid','commit-tree',tree],{
   cwd,input:message+'\n',encoding:'utf8',timeout:10000,stdio:['pipe','pipe','pipe'],
   env:{...process.env,GIT_AUTHOR_DATE:date,GIT_COMMITTER_DATE:date},
  }).trim();
  // Publish the immutable source note first. The business SHA and history stay unchanged.
  // The nested hook only sees a notes ref and therefore does not recurse.
  git(cwd,['push','origin',`${commit}:${sourceRef(sha)}`]);
 }
}
export async function installSourceHook(repo) {
 const common=git(repo,['rev-parse','--path-format=absolute','--git-common-dir']);
 let custom='';try{custom=git(repo,['config','--get','core.hooksPath']);}catch{}
 if(custom)throw Error('SOURCE_EXISTING_HOOK_PATH');
 const hooks=join(common,'hooks'),hook=join(hooks,'pre-push');
 let existing='';try{existing=await readFile(hook,'utf8');}catch(error){if(error.code!=='ENOENT')throw error;}
 if(existing&&!existing.includes(hookMarker))throw Error('SOURCE_EXISTING_HOOK');
 const remoteUrl=git(repo,['remote','get-url','--push','origin']);
 if(/^https?:\/\/[^/]*@/u.test(remoteUrl))throw Error('SOURCE_REMOTE_CONTAINS_CREDENTIALS');
 await mkdir(hooks,{recursive:true});
 const installed=join(hooks,'huahuo-test-source.mjs');
 await writeFile(installed,await readFile(fileURLToPath(import.meta.url)),{mode:0o644});
 await writeFile(join(hooks,'huahuo-test-source.json'),JSON.stringify({remoteUrl})+'\n',{mode:0o600});
 const quote=value=>"'"+value.replaceAll("'","'\\''")+"'";
 await writeFile(hook,`#!/bin/sh\n${hookMarker}\nexec ${quote(process.execPath)} ${quote(installed)} --hook "$@"\n`);
 await chmod(hook,0o755);
 return hook;
}
if(import.meta.url===pathToFileURL(process.argv[1]??'').href) {
 try {
  if(process.argv[2]==='--install') {
   console.log('来源记录已启用：'+await installSourceHook(process.argv[3]??process.cwd()));
  } else if(process.argv[2]==='--hook') {
   const input=readFileSync(0,'utf8');
   const testPush=input.split('\n').some(line=>{const row=line.split(' ');return row[2]==='refs/heads/test'&&row[1]!=='0'.repeat(40);});
   if(testPush) {
    // Git does not pass --dry-run to pre-push hooks. Inspect only our direct Git
    // parent's flags; never interpret or execute text from its command line.
    const command=execFileSync('ps',['-p',String(process.ppid),'-o','args='],{encoding:'utf8',timeout:5000,maxBuffer:65536,stdio:['ignore','pipe','pipe']});
    const dryRun=/(?:^|\s)--dry-run(?:\s|$)|(?:^|\s)-(?!-)[A-Za-z]*n[A-Za-z]*(?:\s|$)/u.test(command);
    if(!dryRun) {
     const config=JSON.parse(await readFile(join(dirname(fileURLToPath(import.meta.url)),'huahuo-test-source.json'),'utf8'));
     recordPushSources(process.cwd(),input,process.argv[3],config.remoteUrl);
    }
   }
  } else throw Error('SOURCE_COMMAND_INVALID');
 } catch {
  console.error('未能保存本次更新的来源，已停止推送 test。请检查本地分支记录、网络或现有 Git hook。');
  process.exitCode=1;
 }
}
