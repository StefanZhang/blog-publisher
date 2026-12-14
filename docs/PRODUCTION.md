# 网站维护发布

日常文章、样式和合规的前端功能仍按 [内容与前端发布](CONTENT-PUBLICATION.md) 自动更新两站。以下入口只用于已审阅的维护版本。域名和 DNS 不随发布变更。

## 发布前提

- 两份私有归档都要通过同一源码主线的 GitHub 构建。维护者通过单独 PR 审阅并固定 `content-policy.json` 的源码提交、代码树摘要以及两个策略中的工具链和控制文件哈希。不能让工作流从待发布包自动学习新值。
- 仅允许受保护的发布器 main，有可信 check，禁止强推和删除。所有网站维护请求通过明确的 `workflow_dispatch` 发起。初始发起账号与重跑账号必须均为指定所有者，复核账号 ID。见 [GitHub 的发起账号和重跑规则](https://docs.github.com/en/actions/reference/workflows-and-actions/contexts#github-context)。
- 网站预览使用受保护的 `content-auto` 环境，只把 Pages 账号和令牌交给固定上传步骤。原 `preview` 人工保护继续用于独立 Worker 和凭据维护。`production` 仍要求 StefanZhang 本人批准。所有环境仅允许保护分支、禁止管理员绕过。不要往源库放 Cloudflare 凭据，不得使用审批接口代点。
- 输入是源库的构建编号和完整的 `artifactHash`，不能使用 `latest`、ZIP 摘要、Git 提交或另一站的包。核对项目、分支、Git 树、构建尝试、私有归档、封存清单与本地验收。所用维护入口只接受发布器已审阅的基线本身。
- `content-policy.json` 的 `enabled` 必须为 `true`。关闭时，日常自动发布和本页三个维护入口都停用。可用只读的 `npm run -s ci -- status <合并提交>` 查询已有发布。
- 共用 Pages 发布锁。等待一项操作完成再请求下一项，发布期间暂停更新两个仓库的主线。共享预览别名会变，查证请以各自固定地址、构建与回执为准。

## .com

使用私库 `build-production.yml` 对应的包。在受信任的维护终端填入已核对的构建编号 `COM_RUN` 和摘要 `COM_HASH`。下列命令要分步执行。

```sh
# 正常维护。自动上传预览并验收，只有 production 需要确认。
gh workflow run publish-production.yml -R StefanZhang/blog-publisher --ref main \
  -f mode=stage -f build_run_id="$COM_RUN" -f artifact_hash="$COM_HASH"
```

1. 预览上传到 `release-preview`，固定部署和别名必须逐文件及历史地址验收通过。两端检查 noindex，服务单独只读验收。需要只看预览时，把上面的 `mode=stage` 换为 `mode=preview`，任务在预览结束后停止，不能据此提升。
2. 维护提升只接受当前任务、同一次尝试的 24 小时内预览回执。本人批准 `production` 后重新下载同一封存包，并重查服务、来源和覆盖范围。上传到 Pages main 后验证部署和项目别名。
3. 只有第 2 步成功才运行以下正式域只读复验。核对完整文件、历史路径、查询串、服务和首页索引状态。此任务不接收 Pages 凭据。

```sh
gh workflow run publish-production.yml -R StefanZhang/blog-publisher --ref main \
  -f mode=verify-domain -f build_run_id="$COM_RUN" -f artifact_hash="$COM_HASH"
```

## .cn

**此命令授权更新正式 .cn。** 核对 .com 正式验收通过，再使用私库 `deploy.yml` 对应的同提交归档，按以下方式发起。`target` 由发起程序固定填写，无需另点审批。旧的 `request-preview` 命令没有这个参数，GitHub 不接受该请求。只看预览请用上面的 `mode=preview`。

```sh
gh workflow run publish-preview.yml -R StefanZhang/blog-publisher --ref main \
  -f target=stefanzhang.cn -f build_run_id="$CN_RUN" -f artifact_hash="$CN_HASH"
```

验证固定 Pages 地址与别名、全部静态文件和历史路径、noindex、服务、接收器清单与容量约束。交接前重查来源和构建尝试。香港接收器只接受整个控制工作流完全成功的交接，不执行包内脚本。交接后需等 `verify-cn.yml` 对应本次 controller 的安装身份和全量验收。这个任务只证明 .cn，.com 以上一步正式域结果为准。

## 失败与恢复

- 拒绝未知版本、过期预览、构建尝试或摘要不一致、任一服务或字节核验失败的请求。修复根因再验原包。已登记的 CN 请求在核对旧任务和现场后，才可对相同输入加 `-f retry=true`。检查源库的 `npm run -s ci -- status <合并提交>`，跳过和排队都不代表交付。
- 如果上传后验收失败，Pages 可能已更新。保留部署 ID、成功版本、私有归档和两站日志，定位后按已审阅的恢复程序处理，不自动降级、清盘或切换 DNS。撤销预览自动化可通过独立 PR 同步回退工作流、受信任检查和文档。原环境的保护与密钥一直保留。
- 新增文章 ID 仍须在发布网站前通过原有流程处理 Worker 名单。独立服务、密钥与主机维护不在网站维护入口执行。

## 首切前说说图片门禁

2026-11-02 在旧包预览通过后发现：原始说说的 5 张图片未出现在内容/渲染中，11 个链接也丢失了目标，旧资源测试没有覆盖这类缺失。因此取消 run 41504929235 的待审 production，不改变 DNS。source PR 恢复图片并新增源/渲染身份检查；两个 policy 固定新增检查器的源码 SHA，production 同步审阅 prepare 的新检查步骤。该 policy 版本只接受修复后的 CI 包，不能复用旧 hash 或旧预览回执。

## 跨版本脚本与样式

正式包在来源 CI 中已经封好七天兼容集。发布器只核验，不向包内添加文件。两站原生与保留的指纹 JS、CSS、退役记录必须一致。生产提升前核对该站当前的交付清单 SHA-256，只接受构建时锁定的前一版或已在线的同一封包。固定预览与别名仍须按完整清单逐个取回，保留原有 MIME、CSP、缓存和历史路径检查。

维护发布按 COM 提升、正式域验证、CN 交付、独立线上验证的顺序进行。在发出 CN 交付前再次核对两个正式域，COM 还没提供同一套脚本与样式时停止。若旧基准已经变化，先确定最新成功交付及两个域的当前内容。未完成的发布优先用同一已验收封包重试，不得拼接旧目录。发生新一次成功切换后应从新基准重新构建。无需更改节点、DNS 或清理历史文件。

### 固定部署的附件路由就绪

新固定地址可能先提供静态文件，部分附件跳转仍返回 404。只对固定 Pages 地址，在正式验收前按封包的 `_routes.json` 选中旧附件，连续两遍检查每条精确的站内 301，两遍成功之间至少间隔 20 秒。就绪阶段只有 404 可以重新观察，最多六轮、总计两分钟。目标错误、其他状态、超时或跨域都失败。回执的 `timing.readiness.pendingByPass` 记录各轮待就绪个数。

就绪探测不计入通过数，不替代正式验收。接下来的全部文件、历史地址、404、缓存及服务验证照常执行，任何一次正式检查失败都会停止。别名和正式域不享受等待中的 404 宽限。需要诊断时先检查同一固定地址，区分部署接口、路由可用性与实际包内容。
