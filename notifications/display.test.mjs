import {test} from 'node:test';
import assert from 'node:assert/strict';
import {displayText,displayResult} from './display.mjs';
test('uses reader-facing validation names and Chinese results',()=>{
 assert.equal(displayText('Test and build Auth'),'Auth 测试与构建');
 assert.equal(displayText('Validate monitoring stack'),'监控组件校验');
 assert.equal(displayText('Validate Docling CPU'),'Docling CPU 校验');
 assert.equal(displayText('Validate API and image configuration'),'API 与镜像配置检查');
 assert.equal(displayResult('success'),'成功');assert.equal(displayResult('timed_out'),'超时');
});
test('explains database checks and diagnostics without internal shorthand',()=>{
 assert.equal(displayText('migrate 数据库预检失败（测试数据库还有待执行的迁移）'),'数据库更新前检查失败（测试数据库还有需要执行的更新）');
 assert.equal(displayText('修复 App 展示配置在测试 RDS 的权限验收'),'修复 App 展示配置在测试数据库的权限验收');
 assert.doesNotMatch(displayText('发布到测试 ACK，CI 通过，检查 OIDC 与 digest'),/\bACK\b|\bCI\b|\bOIDC\b|\bdigest\b/);
});
