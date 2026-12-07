import {test} from 'node:test';
import assert from 'node:assert/strict';
import {displayText,displayResult,displayFailure} from './display.mjs';
test('uses reader-facing deployment steps and Chinese results',()=>{
 assert.equal(displayText('Deploy to test ACK'),'部署到测试 K8s 集群');
 assert.equal(displayText('Build on Node01 and release the digest to test ACK'),'构建镜像并部署到测试 K8s 集群');
 assert.equal(displayText('Verify the ACK release target and OIDC claims'),'检查部署目标和发布权限');
 assert.equal(displayResult('success'),'成功');assert.equal(displayResult('timed_out'),'超时');
});
test('explains a known release failure without copying raw error codes or log content',()=>{
 assert.equal(displayFailure('2026-12-07T11:00:00Z {"status":"failed","code":"TEST_RELEASE_MERGED_PR_REQUIRED"}'),'这次更新没有对应的合并记录，发布已停止。');
 assert.equal(displayFailure('2026-12-07T11:00:00Z {"status":"failed","code":"UNKNOWN_PRIVATE_VALUE"}'),null);
});
test('explains database failures and change highlights without internal shorthand',()=>{
 assert.equal(displayText('migrate 数据库预检失败（测试数据库还有待执行的迁移）'),'数据库更新前检查失败（测试数据库还有需要执行的更新）');
 assert.equal(displayText('修复 App 展示配置在测试 RDS 的权限验收'),'修复 App 展示配置在测试数据库的权限验收');
 assert.doesNotMatch(displayText('发布到测试 ACK，CI 通过，检查 OIDC 与 digest'),/\bACK\b|\bCI\b|\bOIDC\b|\bdigest\b/);
});
