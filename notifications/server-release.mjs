import {displayResult, displayText} from './display.mjs';
import {cardField, describeDuration, metadataColumn, notificationHeader} from './card-layout.mjs';
import {testCiRunId} from './github.mjs';
import {describeServerServices} from './server-services.mjs';

const phase = /^(等待维护窗口|等待发布前置条件|等待人工验收|验收通过，发布成功|发布成功) · ([a-f0-9]{40})$/u;
const candidate = /^发布候选 · ([a-f0-9]{40})$/u;
const receipt = /^部署回执 · ([1-9][0-9]{9}):([1-9][0-9]{9}):([a-z0-9,-]+)$/u;
const failure = new Set(['failure', 'timed_out', 'startup_failure']);
const beijingTime = new Intl.DateTimeFormat('sv-SE', {timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'medium'});

function readDeployment(steps) {
  const receipts = steps.filter(step=>step.name?.startsWith('部署回执 · '));
  const match = receipts.length === 1 ? receipt.exec(receipts[0].name) : null;
  if (!match) return;
  const [, start, end, roles] = match;
  const services = describeServerServices(roles);
  if (start > end || !services) return;
  const finished = new Date(Number(end) * 1000);
  return {finished, duration:describeDuration(Number(start) * 1000,finished), services, voiceprint:roles === 'voiceprint'};
}

function deploymentTiming(deployment) {
  if (!deployment) return [];
  return [
    {tag:'column_set',flex_mode:'stretch',columns:[
      metadataColumn('部署完成时间（北京时间）',beijingTime.format(deployment.finished)),
      metadataColumn('部署耗时',deployment.duration),
    ]},
    {tag:'hr'},
  ];
}

function acceptanceCheck(status, steps, deployment) {
  if (status === '验收通过，发布成功') return '负责人已确认后台发码、App 兑换和后台核销通过';
  if (status === '等待人工验收') return '等待后台发码、App 兑换和后台核销';
  if (status !== '发布成功') return;
  const api = steps.some(step=>step.name === 'Confirm the public test API after deploying');
  const h5 = steps.some(step=>step.name === 'Confirm the public test H5 after deploying');
  const checks = [];
  if (deployment?.voiceprint) checks.push('声纹服务启动与鉴权');
  if (api || h5) checks.push('公开' + (api && h5 ? ' API 与 H5' : api ? ' API' : ' H5') + ' 检查');
  if (checks.length) return checks.join(' · ') + '通过';
}

export async function serverReleaseCard(run, repository, label, read) {
  const runUrl = `https://github.com/${repository}/actions/runs/${run.id}`;
  const details = await read(`/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`).catch(() => null);
  const jobs = Array.isArray(details?.jobs) ? details.jobs : [];
  const complete = Array.isArray(details?.jobs) && (details.total_count ?? jobs.length) === jobs.length;
  if (run.event === 'workflow_run' && run.conclusion === 'skipped' && complete && jobs.length &&
    jobs.every(job => job.conclusion === 'skipped')) return null;
  const successfulSteps = job => Array.isArray(job.steps) ? job.steps.filter(step => step.conclusion === 'success') : [];
  const records = jobs.filter(job => job.conclusion === 'success').flatMap(job => {
    const steps = successfulSteps(job);
    return steps.map(step => phase.exec(step.name)).filter(Boolean).map(match => ({match, steps}));
  });
  const candidates = new Set(jobs.flatMap(successfulSteps).map(step => candidate.exec(step.name)?.[1]).filter(Boolean));
  const failedJob = jobs.find(job => failure.has(job.conclusion) && Number.isSafeInteger(job.id) && job.id > 0);
  const elements = [];
  let sha = complete && candidates.size === 1 ? [...candidates][0] : undefined;
  let detailUrl = `${runUrl}/attempts/${run.run_attempt}`;
  let title = '发布结果待核对';
  let template = 'grey';
  if (run.conclusion !== 'success') {
    title = '发布' + displayResult(run.conclusion);
    template = failure.has(run.conclusion) ? 'red' : 'grey';
    if (failedJob) {
      const step = Array.isArray(failedJob.steps) ? failedJob.steps.find(item => failure.has(item.conclusion)) : null;
      const location = [failedJob.name, step?.name].filter(name => typeof name === 'string')
        .map(name => displayText(name.split(/[\r\n]/u, 1)[0]).slice(0, 160)).join(' / ');
      if (sha && successfulSteps(failedJob).some(item => candidate.exec(item.name)?.[1] === sha)) {
        elements.push(...deploymentTiming(readDeployment(successfulSteps(failedJob))));
      }
      if (step?.name === 'Confirm the public test API after deploying') elements.push(...cardField('验收结果', '公开 API 检查未通过'));
      if (step?.name === 'Confirm the public test H5 after deploying') elements.push(...cardField('验收结果', '公开 H5 检查未通过'));
      elements.push(...cardField('失败位置', location));
      detailUrl = `${runUrl}/job/${failedJob.id}`;
    }
  } else if (complete && records.length === 1) {
    const {match: [, status, releaseSha], steps} = records[0];
    sha = releaseSha;
    title = {
      '等待维护窗口': '检查通过，等待维护窗口',
      '等待发布前置条件': '检查通过，等待发布前置条件',
      '等待人工验收': '已部署到 K8s，等待人工验收',
      '验收通过，发布成功': '部署成功',
      '发布成功': '部署成功',
    }[status];
    const published = status.endsWith('发布成功');
    template = published ? 'green' : 'orange';
    if (status === '等待发布前置条件') {
      elements.push(...cardField('下一步', '请在部署记录中查看待确认的兼容性或待完成的前置条件。'));
    } else if (status !== '等待维护窗口') {
      const deployment = readDeployment(steps);
      elements.push(...deploymentTiming(deployment));
      if (published && deployment) elements.push(...cardField('影响服务',deployment.services));
      const acceptance = acceptanceCheck(status, steps, deployment);
      if (acceptance) elements.push(...cardField('验收结果', acceptance));
    }
  } else if (complete && records.length === 0 && jobs.length &&
    jobs.every(job => job.conclusion === 'skipped' || (job.name === '核对测试发布条件' && job.conclusion === 'success'))) {
    return null;
  }
  const ciId = sha ? await testCiRunId(sha, run.repository.id, read) : undefined;
  const links = [`[部署记录](${detailUrl})`];
  if (ciId) links.push(`[对应检查](https://github.com/${repository}/actions/runs/${ciId})`);
  if (elements.length) elements.push({tag:'hr'});
  elements.push({tag:'markdown',content:links.join(' · ')});
  return {schema:'2.0', header:notificationHeader(template, `${label} · ${title}`, '环境：测试环境', repository, 'test'),
    body:{vertical_spacing:'8px',elements}};
}
