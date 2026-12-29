import {test} from 'node:test';
import assert from 'node:assert/strict';
import {prepareNotification} from './card.mjs';
import {productionWorkflows} from './production.mjs';

function fixture(project, conclusion, log = '') {
  const full_name = 'kyriswu/huahuo-' + project;
  const repository = {full_name, id: project === 'server' ? 1415659399 : 1427064230};
  const workflow = productionWorkflows.get(full_name);
  const run = {id: 42, run_attempt: 1, workflow_id: workflow.id, path: workflow.path,
    status: 'completed', conclusion, event: 'workflow_run', head_branch: 'main',
    head_sha: '12345678' + 'a'.repeat(32), repository, head_repository: repository};
  const job = {id: 55, run_id: run.id, run_attempt: 1, name: workflow.job, status: 'completed',
    head_sha: run.head_sha, conclusion, steps: [{name: workflow.deploy, conclusion}]};
  if (project === 'server' && conclusion === 'success') {
    job.steps.push({name: '发布成功 · ' + run.head_sha, conclusion});
  }
  const read = async path => {
    if (path.endsWith('/logs')) return log;
    if (path.includes('/jobs?')) return {total_count: 1, jobs: [job]};
    return run;
  };
  return {run, job, notify: () => prepareNotification({repository, workflow_run: run}, read)};
}

for (const project of ['server', 'agent']) {
  test(project + ' reports only the verified rollout and its exact version', async () => {
    const {notify, job} = fixture(project, 'success');
    const data = await notify();
    assert.match(data.card.header.title.content, /正式部署成功/);
    assert.match(data.card.header.subtitle.content, /12345678/);
    assert.match(JSON.stringify(data.card), /runs\/42\/job\/55/);
    job.head_sha = 'b'.repeat(40);
    await assert.rejects(notify(), /INVALID/);
  });

  test(project + ' skips preview, skipped deployment and cancelled approval', async () => {
    const {notify, job} = fixture(project, 'success');
    job.conclusion = 'skipped';
    assert.equal(await notify(), null);
    job.conclusion = 'cancelled';
    assert.equal(await notify(), null);
    job.name = 'candidate';
    assert.equal(await notify(), null);
  });

  test(project + ' keeps failure location when logs are unavailable', async () => {
    const {notify} = fixture(project, 'timed_out');
    const card = JSON.stringify((await notify()).card);
    assert.match(card, /正式部署超时/);
    assert.match(card, /失败原因/);
  });
}

test('reports the Server check and reason without sending raw log lines', async () => {
  const {notify} = fixture('server', 'failure',
    '##[error]TEST_ACK_SERVER_FAILED / 正式集群发布失败，请核对阶段和回执 / verify / api/db-verify / VERIFIER_FAILED / private-data');
  const card = JSON.stringify((await notify()).card);
  assert.match(card, /api\/db-verify · 验收任务失败/);
  assert.doesNotMatch(card, /private-data/);
});

test('maps an Agent failure code and ignores unrelated output', async () => {
  const {notify} = fixture('agent', 'failure', 'private-data\nError: ROLLOUT_UNVERIFIED\n');
  const card = JSON.stringify((await notify()).card);
  assert.match(card, /未能核实 Agent 滚动更新/);
  assert.doesNotMatch(card, /private-data/);
});
