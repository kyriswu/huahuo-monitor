import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {installSourceHook,sourceRef,parseSourceMessage} from './local-source.mjs';

async function fixture(t) {
 const root=await mkdtemp(join(tmpdir(),'huahuo-source-test-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const repo=join(root,'repo'),remote=join(root,'remote.git');
 const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 git('init','--bare',remote);git('init','--initial-branch=test',repo);
 const run=(...args)=>git('-C',repo,...args);
 run('config','user.name','Fixture');run('config','user.email','fixture@example.invalid');
 await writeFile(join(repo,'fixture.txt'),'initial');run('add','.');run('commit','-m','initial');
 run('remote','add','origin',remote);run('push','-u','origin','test');
 return {repo,remote,run,git};
}
test('a real fast-forward push preserves its local source without adding a business commit',async t=>{
 const {repo,remote,run,git}=await fixture(t);
 run('switch','-c','codex/fast-forward-source');
 await writeFile(join(repo,'fixture.txt'),'feature');run('commit','-am','feature');
 const sha=run('rev-parse','HEAD');
 run('switch','test');run('merge','--ff-only','codex/fast-forward-source');
 run('branch','-d','codex/fast-forward-source');
 await installSourceHook(repo);run('push','origin','test');
 assert.equal(git('--git-dir',remote,'rev-parse','refs/heads/test'),sha);
 assert.equal(run('rev-list','--count','test'),'2');
 const message=git('--git-dir',remote,'show','-s','--format=%B',sourceRef(sha));
 assert.equal(parseSourceMessage(message,sha),'local/codex/fast-forward-source');
 assert.equal(JSON.parse(git('--git-dir',remote,'notes','--ref=huahuo-test-source/'+sha,'show',sha)).source,'local/codex/fast-forward-source');
});
test('direct test commits are recorded as local/test and installation is idempotent',async t=>{
 const {repo,remote,run,git}=await fixture(t);
 await installSourceHook(repo);await installSourceHook(repo);
 await writeFile(join(repo,'fixture.txt'),'direct');run('commit','-am','direct test change');
 const sha=run('rev-parse','HEAD');run('push','origin','test');
 assert.equal(parseSourceMessage(git('--git-dir',remote,'show','-s','--format=%B',sourceRef(sha)),sha),'local/test');
});
test('an unrelated pre-push hook is preserved',async t=>{
 const {repo,run}=await fixture(t);
 const hook=join(run('rev-parse','--absolute-git-dir'),'hooks','pre-push');
 await writeFile(hook,'#!/bin/sh\nexit 7\n');
 await assert.rejects(()=>installSourceHook(repo),/EXISTING_HOOK/);
 assert.equal(await readFile(hook,'utf8'),'#!/bin/sh\nexit 7\n');
});
test('source records must match the exact target SHA and repository',()=>{
 const sha='a'.repeat(40);
 const record={version:1,repository:'kyriswu/huahuo-server',targetRef:'refs/heads/test',targetSha:sha,source:'local/codex/source'};
 assert.equal(parseSourceMessage('HUAHUO_TEST_SOURCE_V1\n'+JSON.stringify(record),sha),record.source);
 for(const patch of [{targetSha:'b'.repeat(40)},{repository:'other/repo'},{source:'local/source\nforged'}]) {
  assert.equal(parseSourceMessage('HUAHUO_TEST_SOURCE_V1\n'+JSON.stringify({...record,...patch}),sha),null);
 }
});
test('a dry-run does not publish source notes or change the remote test branch',async t=>{
 const {repo,remote,run,git}=await fixture(t);const before=run('rev-parse','HEAD');
 await installSourceHook(repo);
 await writeFile(join(repo,'fixture.txt'),'dry run');run('commit','-am','dry-run fixture');
 const sha=run('rev-parse','HEAD');
 for(const option of ['--dry-run','-n']) {
  run('push',option,'origin','test');
  assert.equal(git('--git-dir',remote,'rev-parse','refs/heads/test'),before);
  assert.equal(git('--git-dir',remote,'for-each-ref','--format=%(refname)',sourceRef(sha)),'');
 }
});
