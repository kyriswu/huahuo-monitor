import {cardField, describeDuration, notificationHeader} from './card-layout.mjs';
import {displayResult} from './display.mjs';

export const productionWorkflows = new Map([
  ['kyriswu/huahuo-server', {
    id: 419300434, path: '.github/workflows/main-release-readiness.yml',
    job: '部署到正式 K8S 集群', deploy: '执行部署并核对正式 K8S 集群回执',
  }],
  ['kyriswu/huahuo-agent', {
    id: 471505308, path: '.github/workflows/production-release.yml',
    job: 'release', deploy: 'Verify main again, invoke fixed command once and check receipt',
  }],
]);

const failures = new Set(['failure', 'timed_out', 'startup_failure']);
const reasons = new Map([
  ['MAIN_MOVED', '主线提交已变更'],
  ['CI_CHANGED', '主线 CI 与审批记录不一致'],
  ['REQUIRED_JOB_FAILED', '主线必需检查未通过'],
  ['PRODUCTION_REVIEW_REQUIRED', '发布清单需要复核'],
  ['PRODUCTION_NOT_ARMED', '正式发布参数或执行次数校验未通过'],
  ['CLOUD_RESULT_UNKNOWN_CHECK_BEFORE_RETRY', '云助手请求失败，执行结果待核实'],
  ['SUBMISSION_UNKNOWN', '云助手未确认命令提交'],
  ['TIMEOUT_CHECK_BEFORE_RETRY', '等待正式发布回执超时'],
  ['AMBIGUOUS_RESULT', '云助手返回多条执行记录'],
  ['WRONG_TARGET', '执行目标与审批记录不符'],
  ['ROLLOUT_UNVERIFIED', '未能核实 Agent 滚动更新及镜像回执'],
  ['TEST_ACK_TIMEOUT', '等待集群回执超时'],
  ['TEST_ACK_REMOTE_FAILED', '远端执行失败，未返回具体原因'],
  ['TEST_ACK_POLL_FAILED', '查询云助手结果失败'],
  ['TEST_ACK_RESULT_MISMATCH', '回执与本次执行不符'],
  ['TEST_ACK_OUTPUT_INVALID', '集群回执格式无效'],
  ['TEST_ACK_STS_REQUIRED', '缺少临时发布凭据'],
  ['TEST_ACK_TARGET_INVALID', '发布目标校验失败'],
  ['TEST_ACK_SUBMISSION_UNKNOWN', '云助手未确认命令提交'],
  ['TEST_ACK_CLOUD_RESPONSE_INVALID', '云助手查询结果无效'],
  ['TEST_ACK_SERVER_FAILED', 'Server 远端发布失败'],
  ['INSUFFICIENT_CPU', '节点可用 CPU 不足'],
  ['INSUFFICIENT_MEMORY', '节点可用内存不足'],
  ['IMAGE_PULL_FAILED', '集群拉取镜像失败'],
  ['DATABASE_PREFLIGHT_FAILED', '数据库前置检查失败'],
  ['MIGRATION_JOB_FAILED', '数据库迁移未完成'],
  ['MIGRATION_SCOPE_CHANGED', '待执行迁移与清单不符'],
  ['INVALID_CONFIGURATION', '应用配置校验失败'],
  ['DEPENDENCY_NOT_READY', '运行依赖未就绪'],
  ['ROLLOUT_FAILED', '滚动更新失败'],
  ['VERIFIER_FAILED', '验收任务失败'],
  ['CREDENTIAL_VERIFY_FAILED', '发布身份或读取权限校验失败'],
]);
const phases = new Map([
  ['source', '提交核验'], ['baseline', '发布基准核验'], ['build', '镜像构建或推送'],
  ['credentials', '集群凭据刷新'], ['verify', '集群验收'], ['registry', '镜像仓库配置'],
  ['gateway-preflight', '网关预检'], ['gateway-smoke', '网关部署后验收'],
  ['public-smoke', '公网入口验收'], ['record', '写入发布回执'], ['setup', '初始化'],
  ['h5-preflight', 'H5 预检'], ['h5-rollout', 'H5 更新'], ['h5-smoke', 'H5 验收'],
  ['web-preflight', 'Web 预检'], ['web-rollout', 'Web 更新'], ['web-smoke', 'Web 验收'],
]);

// Only known diagnostics from the verified deployment job may reach the group.
function failureReason(log, server) {
  if (server) {
    const match = /(?:##\[error\]|::error::)(TEST_ACK_[A-Z_]+) \/ 正式集群发布失败，请核对阶段和回执([^\r\n]*)/u.exec(log);
    if (!match) return;
    const [, code, details] = match;
    const parts = details.split(' / ').filter(Boolean);
    const phase = phases.get(parts[0]);
    const check = parts.find(p => /^(api|worker|scheduler|admin|migrate)\/(config|db-preflight|db-verify|external|runtime|migrate|maintenance-baseline)$/u.test(p));
    const reason = parts.find(p => reasons.has(p));
    const message = reasons.get(reason ?? code);
    if (message) return [phase, check, message, reason ?? code].filter(Boolean).join(' · ');
    return phase;
  }
  const code = [...log.matchAll(/\bError: ([A-Z_]+)\s*$/gmu)].map(match => match[1]).find(key => reasons.has(key));
  if (reasons.has(code)) return reasons.get(code) + ' · ' + code;
}

export async function productionCard(run, repository, label, workflow, read) {
  if (run.head_branch !== 'main' || run.head_repository?.id !== run.repository.id ||
      !['workflow_run', 'workflow_dispatch'].includes(run.event)) throw Error('NOTIFICATION_EVENT_INVALID');
  const url = `https://github.com/${repository}/actions/runs/${run.id}`;
  const result = await read(`/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`);
  const jobs = result.jobs?.filter(job => job.name === workflow.job);
  if (result.total_count !== result.jobs?.length || !jobs || jobs.length > 1) throw Error('NOTIFICATION_EVENT_INVALID');
  const job = jobs[0];
  if (!job || !['success', ...failures].includes(job.conclusion)) return null;
  if (job.run_id !== run.id || job.run_attempt !== run.run_attempt || job.head_sha !== run.head_sha ||
      job.status !== 'completed' || !Number.isSafeInteger(job.id) || job.id < 1) throw Error('NOTIFICATION_EVENT_INVALID');

  const success = job.conclusion === 'success';
  const server = repository === 'kyriswu/huahuo-server';
  const steps = job.steps ?? [];
  const completed = name => steps.some(step => step.name === name && step.conclusion === 'success');
  if (success && (run.conclusion !== 'success' || !completed(workflow.deploy) ||
      (server && !completed('发布成功 · ' + run.head_sha)))) throw Error('NOTIFICATION_EVENT_MISMATCH');
  const status = success ? '成功' : displayResult(job.conclusion);
  const header = notificationHeader(success ? 'green' : 'red', label + ' · 正式部署' + status,
    '生产环境 · 版本 ' + run.head_sha.slice(0, 8), repository, 'main');
  const elements = [];
  const duration = describeDuration(job.started_at, job.completed_at);
  if (duration) elements.push(...cardField('部署耗时', duration));
  if (!success) {
    const step = steps.find(item => failures.has(item.conclusion));
    const location = step?.name === workflow.deploy ? '执行部署并核对集群回执'
      : step?.name?.startsWith('Run aliyun/configure-aliyun-credentials-action@') ? '获取正式发布凭据'
      : step?.name ?? workflow.job;
    const log = await read(`/actions/jobs/${job.id}/logs`).catch(() => '');
    const reason = failureReason(log, server) ?? (job.conclusion === 'timed_out' ? '任务超时' :
      location === '核对正式公网入口' ? 'API、H5 或 Web 公网验收未通过' : '请查看部署记录中的失败步骤');
    elements.push(...cardField('失败环节', location), ...cardField('失败原因', reason));
  }
  elements.push({tag:'hr'}, {tag:'markdown', content:
    `[部署记录](${url}/job/${job.id}) · [对应提交](https://github.com/${repository}/commit/${run.head_sha})`});
  return {schema:'2.0', header, body:{vertical_spacing:'8px', elements}};
}
