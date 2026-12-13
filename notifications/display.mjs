const steps=new Map([
 ['Check test deployment eligibility','发布前检查'],
 ['Deploy to test ACK','部署到测试 K8S 集群'],
 ['Verify trusted main control revision','检查发布工具版本'],
 ['Verify successful test CI and release intent','检查代码和本次发布内容'],
 ['Confirm the public test API before deploying','检查当前测试服务是否可用'],
 ['Install locked caller dependencies','安装发布工具'],
 ['Verify the ACK release target and OIDC claims','检查部署目标和发布权限'],
 ['Obtain temporary test-server credentials','获取本次发布权限'],
 ['核对待发布的测试提交','核对本次要发布的版本'],
 ['Build on Node01 and release the digest to test ACK','构建镜像并部署到测试 K8S 集群'],
 ['Confirm the public test API after deploying','检查更新后的服务是否正常'],
 ['Agent CI','代码与构建检查'],
 ['Server code checks','代码检查'],['PostgreSQL and Redis integration','数据库和缓存检查'],
 ['Test and build Auth','Auth 测试与构建'],
 ['Validate monitoring stack','监控组件校验'],
 ['Validate Docling CPU','Docling CPU 校验'],
 ['Validate API and image configuration','API 与镜像配置检查'],
 ['Lint','代码规范检查'],['ESLint','检查代码格式'],
 ['Typecheck','检查代码类型'],['Build','构建程序'],
 ['Set up job','准备运行环境'],['Complete job','结束本次检查'],
]);
export function displayText(value) {
 if(steps.has(value))return steps.get(value);
 if(/^Run actions\/checkout@/u.test(value))return '拉取本次代码';
 if(/^Run actions\/setup-node@/u.test(value))return '准备运行环境';
 if(/^Run .+@/u.test(value))return '运行发布工具（详情见运行记录）';
 if(/^Post /u.test(value))return '清理本次运行环境';
 return value.replace(/Node01 发布失败，查看 Actions 日志/gu,'构建或部署失败，请查看运行记录')
  .replace(/\bmigrate\s*/gu,'').replace(/数据库预检/gu,'数据库更新前检查')
  .replace(/测试数据库还有待执行的迁移/gu,'测试数据库还有需要执行的更新')
  .replace(/\bACK\b/gu,'K8S 集群').replace(/\bK8s\b/gu,'K8S').replace(/测试\s+RDS\b/gu,'测试数据库').replace(/\bRDS\b/gu,'数据库').replace(/数据库\s+的/gu,'数据库的')
  .replace(/\bOIDC\b/gu,'发布权限').replace(/\bCI\b/gu,'代码检查')
  .replace(/\bdigest\b/gu,'镜像版本').replace(/\bNode01\b/gu,'构建服务器')
  .replace(/origin-test/gu,'origin/test');
}
export function displayResult(value) {
 return ({success:'成功',failure:'失败',cancelled:'已取消',timed_out:'超时',action_required:'需要处理',neutral:'请核对',skipped:'未执行',stale:'已过期',startup_failure:'启动失败'})[value]??'结果待核对';
}
