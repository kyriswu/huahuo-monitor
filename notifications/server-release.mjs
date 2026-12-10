import {displayResult, displayText} from './display.mjs';

const phase = /^(等待维护窗口|等待人工验收|验收通过，发布成功|发布成功) · ([a-f0-9]{40})$/u;
const failure = new Set(['failure', 'timed_out', 'startup_failure']);

export async function serverReleaseCard(run, repository, read) {
  const runUrl = `https://github.com/${repository}/actions/runs/${run.id}`;
  const details = await read(`/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`).catch(() => null);
  const jobs = Array.isArray(details?.jobs) ? details.jobs : [];
  const complete = Array.isArray(details?.jobs) && (details.total_count ?? jobs.length) === jobs.length;
  const records = jobs.filter(job => job.conclusion === 'success')
    .flatMap(job => Array.isArray(job.steps) ? job.steps : [])
    .filter(step => step.conclusion === 'success')
    .map(step => phase.exec(step.name))
    .filter(Boolean);
  const failedJob = jobs.find(job => failure.has(job.conclusion) && Number.isSafeInteger(job.id) && job.id > 0);
  const lines = [];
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
      lines.push(`失败位置 ${location}`);
      detailUrl = `${runUrl}/job/${failedJob.id}`;
    }
  } else if (complete && records.length === 1) {
    const [, status, sha] = records[0];
    title = {
      '等待维护窗口': '检查通过，等待维护窗口',
      '等待人工验收': '已部署到 K8s，等待人工验收',
      '验收通过，发布成功': '验收通过，发布成功',
      '发布成功': '发布成功',
    }[status];
    template = status.endsWith('发布成功') ? 'green' : 'orange';
    lines.push(`提交 ${sha.slice(0, 7)}`);
    if (status === '等待人工验收') lines.push('请验收后台发码、App 兑换与后台核销，由负责人确认结果。');
  } else if (complete && records.length === 0 && jobs.length &&
    jobs.every(job => job.conclusion === 'skipped' || (job.name === '核对测试发布条件' && job.conclusion === 'success'))) {
    return null;
  }
  return {
    schema: '2.0',
    header: { template, title: { tag: 'plain_text', content: `花火服务端 · 测试环境 · ${title}` } },
    body: { elements: [
      ...lines.map(content => ({ tag: 'div', text: { tag: 'plain_text', content } })),
      { tag: 'markdown', content: `[查看本次运行](${detailUrl})` },
    ] },
  };
}
