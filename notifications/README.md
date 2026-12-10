# 统一 Actions 通知

六个花火仓库通过共享 action 把检查结果发到飞书。检查卡片统一使用「项目名 · 检查通过／失败／超时」，标题旁显示仓库名和分支标签，第二行保留完整分支关系。正文分栏显示提交人和耗时。检查详情直接展示实际检查内容，失败时标出失败位置。底部直接放 Actions 和带编号的 PR 链接。测试发布另发一张状态卡片。

分支标签使用红色标记 `main`，其他分支使用蓝色。PR 标签按目标分支配色。

| 仓库 | 飞书卡片依据 |
| --- | --- |
| Server | Server CI，保留 PR 检查和 test 分支的单独 CI 结果 |
| Agent | Agent CI |
| Auth | `Test and build Auth` |
| Monitor | `Validate monitoring stack` |
| Doc Parse | `Validate Docling CPU` |
| FunASR | `Validate API and image configuration` |

对于同时包含检查和部署的 workflow，仍在该次运行结束后发卡片，标题和耗时来自该次尝试的检查任务。检查被跳过或尚未生成时略过推送。Server CI 结束即可报告结果。

Server 检查的预估影响保留在 Actions 的影响报告中。部署成功卡的「影响服务」来自部署回执，列出实际更新并通过镜像核对的服务。

Server 的 test 分支 push 检查通过后，通知最多等待 55 秒，在同一提交实际进入部署步骤时于检查卡加入「代码检查通过，已开始部署，请稍候几分钟」。如果部署跳过、排队超过上限或无法读取状态，按正常格式发检查卡。部署结果仍单独通知。

PR 检查和已合并 PR 的通知统一显示 `origin/目标分支 <- origin/来源分支`，目标取该次检查的真实 PR 元数据，分别保留 test、main 等实际分支，不默认猜成 test。优先读取 GitHub 已核验 run 关联的 PR，后续新提交不会使旧检查丢失合并方向；缺少运行关联时，用准确运行 SHA 的关联 PR 列表匹配来源分支，只接受唯一结果，无法确认就明确显示“目标未确认”。test 更新的本地合并来源继续显示 `origin/test <- 来源端/来源分支`；本地普通 merge 使用合并记录，本地快进 merge 使用推送时捕获的 reflog 来源记录。实际业务 SHA 不变，不新增业务合并提交。未记录的历史来源不冒充 local/test。提交人从本次检查对应提交的 GitHub 记录核对。

本地捕获安装一次，作用于该 Git 仓库及其全部 worktree：

```sh
node notifications/local-source.mjs --install /path/to/huahuo-server
```

安装器保留已有第三方 pre-push hook 和自定义 hooksPath，遇到它们会拒绝覆盖。已安装后，正常 `git merge --ff-only 分支`、`git push origin test` 自动从本地 reflog 捕获实际来源；直接提交 test 才记录 local/test。来源作为标准 Git notes 数据写到不可变的 `refs/notes/huahuo-test-source/<业务 SHA>`，先同步记录再推业务更新；来源缺失或记录同步失败会停止该次 test push，不静默丢失来源。其他分支和 notes 推送不受影响；不使用 force、不新增 token，也不改发布准入规则，现有 PR/清单要求继续有效。其他开发者的独立 clone 需各自安装一次。

记录包含固定仓库、test ref、准确业务 SHA 和来源分支；通知只读、校验后作为纯文本展示，不作为部署授权。

## 调用与权限

通知 workflow 在默认 main 分支运行，只使用自身代码或固定 SHA 的本 action，独立读取准确 run attempt 的 GitHub API 元数据。不执行触发分支代码，不读取其缓存或产物，不持有飞书机器人 Webhook/签名密钥，也不需要新增 GitHub token。

沿用 `github-actions-release` OIDC 角色和已有信任范围。Server/Agent 保留 test environment 身份，设置 `deployment:false`，不生成部署记录。其他四仓库使用 main 身份。这个共享角色本来就有发布权限；新增策略只允许通知命令以 `huahuo-notify` 身份运行，不把整个共享角色声称为仅有发送权限。

固定云助手命令来自 `command.sh`，明确指定 Launcher `/bin/bash`。程序先以 exec 启动 Python；参数只放在不可执行的脚本尾部，由 Python 从文件读取为 base64url JSON。发送器安装在 Node01 的 `/etc/huahuo-auth-notify/sender.py`，root 所有，通知用户只读；同目录的 `endpoint` 是仅限 github-actions → elon 的 Auth 项目凭据，组只读，不进入 Git 或 Actions。

首次安装由授权管理员创建无登录、无附加组的 `huahuo-notify` 系统用户，将程序安装为 root:huahuo-notify 0640、目录 0750；保存命令并为既有角色附加只覆盖该命令、既有实例和 `ecs:CommandRunAs=huahuo-notify` 的权限。改程序后先运行下列隔离测试，再按审核版本安装，不能只更新仓库后假定宿主也已更新。

## 花火服务端测试发布通知

「发布到测试环境」完成后，通知从 GitHub 读取同一次运行的发布步骤。标题旁显示仓库名与 test 分支。部署完成时间和耗时来自已核对的回执。部署成功后，卡片列出实际更新的服务。常规发布展示实际通过的公开入口检查。维护验收展示负责人的确认结果，并沿用原部署时间。历史运行缺少回执时省略对应字段。底部链接到部署记录和同一候选 SHA 的成功 test push CI。

## 部署端通知入口

支持通过部署端发送的仓库在实际测试部署结束后，使用部署端已经核对的结果发送第二条卡片。通过部署回执区分成功以及已进入迁移或容器切换后的失败。部署卡片继续走现有群渠道，由既有通知账号发送。

环境负责人将本目录的发送脚本按现有属主和权限安装到固定位置后，Server 部署入口可以通过标准输入提交经校验的结果。检查和部署分别使用各自的幂等键。部署卡片附同一提交链接，现有群渠道的投递回执用于核对是否已送出。

## 投递与失败处理

Auth 使用 `actions:<repository-id>:<upstream-run-id>:<attempt>` 持久化去重。发送器只提交一次，要求 Auth 返回 deliveryId；网络超时、结果未知或云命令失败不自动重试。先检查原云调用及 Auth 回执再恢复，防止重复投递。GitHub 日志只显示调用 ID、固定错误和投递回执，不输出项目凭据或上游响应正文。

自测不发送真实消息：

```sh
node --test notifications/*.test.mjs
python3 -m unittest discover -s notifications -p 'test_*.py'
```

公开复用仓库是为了让已有公开 huahuo 仓库直接引用 action；Auth 仍可保持私有。

卡片以中文显示检查项目与结论。失败卡片直接链接到对应的检查任务。
