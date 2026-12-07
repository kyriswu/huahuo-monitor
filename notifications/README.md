# 统一 Actions 通知

六个已有 Actions 的 huahuo 仓库通过本仓库的共享 composite action 把业务 workflow 的完成结果发送到 Auth 的 `github-actions` 项目、`elon` 渠道。没有 workflow 的仓库目前不添加空流程；后续新增业务 workflow 时，把名称与路径加入 `card.mjs` 和对应仓库的 `workflow_run.workflows`。

结果卡片包含仓库、分支、提交、北京时间、耗时、变更重点、失败阶段和 Actions/PR 链接。部署摘要按实际 job conclusion 展示；纯 CI 不声称完成了部署。PR 标题、正文、分支和 job 名称均只作为有界文本处理。

Server 测试发布和 test push CI 统一显示 `origin-test <- 来源端/来源分支`：合并 PR 为 `origin-test <- origin/codex/xxx`，标准 Git 本地合并记录为 `origin-test <- local/codex/xxx`，本地直接推送 test 为 `origin-test <- local/test`。标准 remote-tracking 合并保留记录中的远端名。快进合并或改写合并说明不保留原分支名时，按本地 test 推送显示，不猜来源。

测试发布卡片展示本次候选/发布提交及对应业务 PR 的变更，不显示 main 的控制提交或流程改动。候选 SHA 取自该 run attempt 的 `Check test deployment eligibility` job 核验记录，不能取通知运行时的 test HEAD。GitHub 数据读取失败时明确标记未确认，不能用控制提交冒充发布提交。日志只解析固定 JSON 核验行，不执行日志内容；签名日志下载仅允许 GitHub 使用的 Azure Blob HTTPS 地址，且不携带 GitHub token。

## 调用与权限

通知 workflow 在默认 main 分支运行，只使用自身代码或固定 SHA 的本 action，独立读取准确 run attempt 的 GitHub API 元数据。不执行触发分支代码，不读取其缓存或产物，不持有飞书机器人 Webhook/签名密钥，也不需要新增 GitHub token。

沿用 `github-actions-release` OIDC 角色和已有信任范围。Server/Agent 保留 test environment 身份，设置 `deployment:false`，不生成部署记录。其他四仓库使用 main 身份。这个共享角色本来就有发布权限；新增策略只允许通知命令以 `huahuo-notify` 身份运行，不把整个共享角色声称为仅有发送权限。

固定云助手命令来自 `command.sh`，明确指定 Launcher `/bin/bash`。程序先以 exec 启动 Python；参数只放在不可执行的脚本尾部，由 Python 从文件读取为 base64url JSON。发送器安装在 Node01 的 `/etc/huahuo-auth-notify/sender.py`，root 所有，通知用户只读；同目录的 `endpoint` 是仅限 github-actions → elon 的 Auth 项目凭据，组只读，不进入 Git 或 Actions。

首次安装由授权管理员创建无登录、无附加组的 `huahuo-notify` 系统用户，将程序安装为 root:huahuo-notify 0640、目录 0750；保存命令并为既有角色附加只覆盖该命令、既有实例和 `ecs:CommandRunAs=huahuo-notify` 的权限。改程序后先运行下列隔离测试，再按审核版本安装，不能只更新仓库后假定宿主也已更新。

## 投递与失败处理

Auth 使用 `actions:<repository-id>:<upstream-run-id>:<attempt>` 持久化去重。发送器只提交一次，要求 Auth 返回 deliveryId；网络超时、结果未知或云命令失败不自动重试。先检查原云调用及 Auth 回执再恢复，防止重复投递。GitHub 日志只显示调用 ID、固定错误和投递回执，不输出项目凭据或上游响应正文。

自测不发送真实消息：

```sh
node --test notifications/*.test.mjs
python3 -m unittest discover -s notifications -p 'test_*.py'
```

公开复用仓库是为了让已有公开 huahuo 仓库直接引用 action；Auth 仍可保持私有。
