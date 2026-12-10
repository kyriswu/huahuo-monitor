import {test} from 'node:test';
import assert from 'node:assert/strict';
import {githubReader,waitForTestDeployment} from './github.mjs';

test('reads exact attempt JSON and follows a signed log redirect without forwarding credentials',async()=>{
 const calls=[];
 const read=githubReader('kyriswu/huahuo-server','fixture-token',async(url,options)=>{
  calls.push({url,options});
  if(url.endsWith('/attempts/2'))return Response.json({id:17});
  if(url.endsWith('/logs'))return new Response(null,{status:302,headers:{location:'https://fixture.blob.core.windows.net/logs?sig=fixture'}});
  return new Response('candidate log');
 });
 assert.deepEqual(await read('/actions/runs/17/attempts/2'),{id:17});
 assert.equal(await read('/actions/jobs/31/logs'),'candidate log');
 assert.equal(calls[1].options.headers.Authorization,'Bearer fixture-token');
 assert.equal(calls[2].options.headers,undefined);
 assert.equal(calls[2].options.redirect,'error');
});
test('rejects unknown log redirects and oversized data',async()=>{
 for(const location of ['http://fixture.blob.core.windows.net/logs','https://evil.invalid/logs',
  'https://fixture.blob.core.windows.net.evil.invalid/logs','https://user:pass@fixture.blob.core.windows.net/logs']) {
  const read=githubReader('kyriswu/huahuo-server','token',async()=>new Response(null,{status:302,headers:{location}}));
  await assert.rejects(()=>read('/actions/jobs/31/logs'));
 }
 const read=githubReader('kyriswu/huahuo-server','token',async()=>new Response('x'.repeat(2*1024*1024+1)));
 await assert.rejects(()=>read('/actions/jobs/31/logs'));
});
test('rejects unbounded API paths and failed responses without exposing provider details',async()=>{
 const read=githubReader('kyriswu/huahuo-server','token',async()=>new Response('private detail',{status:403}));
 await assert.rejects(()=>read('/actions/runs/17/attempts/2'),/NOTIFICATION_GITHUB_READ_FAILED/);
 await assert.rejects(()=>read('/actions/jobs/31/logs?redirect=https://evil.invalid'));
});

test('allows only the fixed successful test CI lookup for Server',async()=>{
 const candidate = 'a'.repeat(40);
 const path = '/actions/workflows/release-smoke-check.yml/runs?branch=test&event=push&status=success&head_sha='+candidate+'&per_page=10';
 const fetcher = async url => {
  assert.equal(url, 'https://api.github.com/repos/kyriswu/huahuo-server'+path);
  return Response.json({workflow_runs:[]});
 };
 const read = githubReader('kyriswu/huahuo-server','token',fetcher);
 assert.deepEqual(await read(path),{workflow_runs:[]});
 await assert.rejects(()=>read(path.replace('branch=test','branch=main')), /NOTIFICATION_GITHUB_PATH_INVALID/);
 const other = githubReader('kyriswu/huahuo-agent','token',fetcher);
 await assert.rejects(()=>other(path), /NOTIFICATION_GITHUB_PATH_INVALID/);
});

const ci = {id:17,head_sha:'a'.repeat(40),repository:{id:1415659399}};
const deploymentPath = '/actions/workflows/test-server-release.yml/runs?branch=main&event=workflow_run&per_page=12';
const release = {
 id:18,run_attempt:2,head_branch:'main',workflow_id:419017189,
 path:'.github/workflows/test-server-release.yml',event:'workflow_run',status:'in_progress',
 repository:ci.repository,head_repository:ci.repository,
 display_title:`测试环境更新 · ${ci.head_sha} · CI ${ci.id}`,
};
const candidate = {name:`发布候选 · ${ci.head_sha}`,conclusion:'success'};
const execute = {name:'执行部署并核对测试 K8s 集群回执',status:'in_progress'};
const activeJob = {name:'部署到测试 K8s 集群',status:'in_progress',steps:[candidate,execute]};

test('finds the active deployment step for the same Server CI and candidate',async()=>{
 let polls = 0;
 const read = async path => {
  if (path === deploymentPath) return {workflow_runs:++polls === 1 ? [] : [release]};
  assert.equal(path,'/actions/runs/18/attempts/2/jobs?per_page=100');
  return {jobs:[activeJob]};
 };
 assert.equal(await waitForTestDeployment(ci,read,{timeoutMs:200,intervalMs:1}),true);
 assert.equal(polls,2);
});

test('never reports deployments from a different run, commit or repository',async()=>{
 const unrelated = [
  {...release,display_title:release.display_title.replace('CI 17','CI 19')},
  {...release,display_title:release.display_title.replace(ci.head_sha,'b'.repeat(40))},
  {...release,head_repository:{id:1}}, {...release,event:'workflow_dispatch'},
 ];
 const read = async path => {
  assert.equal(path,deploymentPath);
  return {workflow_runs:unrelated};
 };
 assert.equal(await waitForTestDeployment(ci,read,{timeoutMs:12,intervalMs:1}),false);
});

test('does not report skipped, queued, or completed deployment as underway',async()=>{
 const terminal = async path => {
  assert.equal(path,deploymentPath);
  return {workflow_runs:[{...release,status:'completed'}]};
 };
 assert.equal(await waitForTestDeployment(ci,terminal),false);
 for (const steps of [[candidate,{...execute,status:'queued'}],
  [candidate,{...execute,status:'completed'}],
  [{...candidate,conclusion:'skipped'},execute]]) {
  const read = async path => path === deploymentPath ? {workflow_runs:[release]} : {jobs:[{...activeJob,steps}]};
  assert.equal(await waitForTestDeployment(ci,read,{timeoutMs:12,intervalMs:1}),false);
 }
 assert.equal(await waitForTestDeployment(ci,async()=>{throw Error('API unavailable');}),false);
});

test('limits the deployment list lookup to the Server repository and the fixed path',async()=>{
 const fetcher = async (url,options) => {
  assert.equal(url,'https://api.github.com/repos/kyriswu/huahuo-server'+deploymentPath);
  assert.ok(options.signal);
  return Response.json({workflow_runs:[]});
 };
 const read = githubReader('kyriswu/huahuo-server','token',fetcher);
 assert.deepEqual(await read(deploymentPath,AbortSignal.timeout(100)),{workflow_runs:[]});
 await assert.rejects(()=>read(deploymentPath.replace('event=workflow_run','event=workflow_dispatch')),/NOTIFICATION_GITHUB_PATH_INVALID/);
 const other = githubReader('kyriswu/huahuo-agent','token',fetcher);
 await assert.rejects(()=>other(deploymentPath),/NOTIFICATION_GITHUB_PATH_INVALID/);
});

test('reads a recorded PR number through the Server repository only',async()=>{
 const fetcher = async url => {
  assert.equal(url,'https://api.github.com/repos/kyriswu/huahuo-server/pulls/195');
  return Response.json({number:195});
 };
 const read = githubReader('kyriswu/huahuo-server','token',fetcher);
 assert.deepEqual(await read('/pulls/195'),{number:195});
 await assert.rejects(()=>read('/pulls/195?state=all'),/NOTIFICATION_GITHUB_PATH_INVALID/);
 await assert.rejects(()=>read('/pulls/195/commits'),/NOTIFICATION_GITHUB_PATH_INVALID/);
 const other = githubReader('kyriswu/huahuo-agent','token',fetcher);
 await assert.rejects(()=>other('/pulls/195'),/NOTIFICATION_GITHUB_PATH_INVALID/);
});
