import {test} from 'node:test';
import assert from 'node:assert/strict';
import {githubReader} from './github.mjs';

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
