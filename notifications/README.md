# 统一 Actions 通知

六个已有 Actions 的 huahuo 仓库通过本仓库的共享 composite action 把业务 workflow 的完成结果发送到 Auth 的 `github-actions` 项目、`elon` 渠道。没有 workflow 的仓库目前不添加空流程；后续新增业务 workflow 时，把名称与路径加入 `card.mjs` 和对应仓库的 `workflow_run.workflows`。

结果卡片包含仓库、分支、提交、北京时间、耗时、变更重点、失败位置和运行记录/代码变更链接。部署摘要按实际 job conclusion 展示；纯 CI 不声称完成了部署。PR 标题、正文、分支和 job 名称均只作为有界文本处理。

Server 的通知以业务分支更新为单位：test 的成功 push CI 不先发一张“通过”卡片，由最终 `Test server release` 汇总“代码检查 → 发布前检查 → 部署到测试 K8s 集群”。CI 失败/超时立即通知；其后全跳过的发布流程不再补发成功通知。未启用发布 workflow 时保留 CI 结果。与本次业务更新无关的 main CI/准备摘要保留在 Actions，不单独推群。没有增加任何跨 workflow 的等待或部署依赖，终态失败、取消和超时均明确展示。

PR 检查和已合并 PR 的通知统一显示 `origin/目标分支 <- origin/来源分支`，目标取该次检查的真实 PR 元数据，分别保留 test、main 等实际分支，不默认猜成 test。优先读取 GitHub 已核验 run 关联的 PR，后续新提交不会使旧检查丢失合并方向；缺少运行关联时，用准确运行 SHA 的关联 PR 列表匹配来源分支，只接受唯一结果，无法确认就明确显示“目标未确认”。test 更新的本地合并来源继续显示 `origin/test <- 来源端/来源分支`；本地普通 merge 使用合并记录，本地快进 merge 使用推送时捕获的 reflog 来源记录。实际业务 SHA 不变，不新增业务合并提交。未记录的历史来源不冒充 local/test。候选 SHA 优先读取同一发布 attempt 的核验记录，早期核验失败时使用固定 run-name 中的原始 test SHA/CI ID；始终避免读取当前 test HEAD 代替历史候选。

本地捕获安装一次，作用于该 Git 仓库及其全部 worktree：

```sh
node notifications/local-source.mjs --install /path/to/huahuo-server
```

安装器保留已有第三方 pre-push hook 和自定义 hooksPath，遇到它们会拒绝覆盖。已安装后，正常 `git merge --ff-only 分支`、`git push origin test` 自动从本地 reflog 捕获实际来源；直接提交 test 才记录 local/test。来源作为标准 Git notes 数据写到不可变的 `refs/notes/huahuo-test-source/<业务 SHA>`，先同步记录再推业务更新；来源缺失或记录同步失败会停止该次 test push，不静默丢失来源。其他分支和 notes 推送不受影响；不使用 force、不新增 token，也不改发布准入规则，现有 PR/清单要求继续有效。其他开发者的独立 clone 需各自安装一次。

记录包含固定仓库、test ref、准确业务 SHA 和来源分支；通知只读、校验后作为纯文本展示，不作为部署授权。日志和 notes 数据均不执行。签名日志下载只允许 GitHub 使用的 Azure Blob HTTPS 地址，且不携带 GitHub token。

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

卡片文案统一使用面向读者的中文：部署到测试 K8s 集群、成功/失败/超时、发布前检查、数据库更新前检查等。ACK/OIDC/digest/Node01 等内部名称及 GitHub job 名称不原样推送；详细技术记录通过链接查看。来源分支名和实际业务 SHA 保持原值。
