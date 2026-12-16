# 一次合并，自动发布两站

内容、样式和允许范围内的前端交互使用所有者授权的本地合并入口，无需另点环境审批。其它代码和配置按 [维护发布](PRODUCTION.md) 指定已审阅版本，按精确双包发起一次请求即自动完成双站发布和验收。独立服务和凭据维护仍按原有环境审批。

## 发布容量

2026-12-11，香港接收器通过 [主分支 CI 48886883847](https://github.com/StefanZhang/blog-publisher/actions/runs/48886883847) 的固定版本 2f7537a 安装入口升级。Git 归档、运行文件摘要、网站指针、健康探针及定时器已核对。交付上限 768 MiB（单文件 25 MiB），ZIP 展开 816 MiB、压缩包 832 MiB、21,000 项。两站提升前先验 CN 清单，再于交接时复验。香港节点独立核验实际磁盘与 inode；不足时保留旧版并报错，容量告警不触发清理。已启用[本地轮换](../deploy/hk/README.md#已验收版本的本地轮换)的节点只在双站完整验收成功后轮换。回退接收器前必须先恢复对应容量门禁。

## 日常维护者和 LLM

1. LLM 在私库 `StefanZhang/stefans_blog` 创建分支、修改允许范围内的前端、正文或新增本地原图、提交 PR；不直接推 main，不改发布器，不持有部署、SSH、DNS、D1 或 owner 凭据。
2. 两份可信 PR CI 均通过后，使用私库的 `scripts/release/merge-content.mjs` 入口合并该 PR。入口核对待发 head 与当前 main，使用已授权账号操作。Stefan 也可在 GitHub 使用 squash merge 或 merge commit。凭据留在本地受控环境，发布器仅持有私库读权限。
3. main CI 从同一个源码 commit 分别构建 `.com` 和 `.cn`。每套候选归档作业在本机验收后直接写入源码私库 Release，再下载核对 ZIP。两套作业都成功后，发布器按运行编号、重试次数、源码提交和 SHA-256 读取各自的包。
4. 本机合并入口通过 workflow_dispatch 立即通知 `publish-content-dual`，携带合并后的完整 SHA。只对仍是 main 的合规提交等待最多 50 分钟，核对两条 push 工作流最新一次成功的 archive，不回退旧成功记录。定时检查每 15 分钟计划一次，作为网页手工合并及事件漏发的兜底，实际可能延迟。发布锁共用，并发排队可能由更新的任务替代。兜底检查遇到尚无发布记录的合规新内容时也等待同一对归档，发布阶段立即复核。无变化退出，不要求每天点审批。受保护的固定发布器检查指定账号的合并记录、整棵维护基线的代码摘要与前端变更证据、私有包 SHA、工具链、控制文件、两包 commit 和文章 ID 集合。
5. 如有新文章 ID，先以固定已审阅 Worker 代码更新 known-ids（不改 SALT、数据库、schema、路由、定时清理）；ID 不变则不上传 Worker。之后分别做两包固定预览和 alias 的完整资源/历史路径验收、noindex 和互动服务检查。
6. 上传原 `.com` 封存包到 Pages main，逐文件检查；通过后把 `.cn` 固定预览、manifest、来源和 hash 交给香港接收器。接收器等待整个发布 run 成功，匿名取回并验证文件，原子切换站点目录。无 SSH 发布密钥。
7. 独立工作流先验证香港安装身份、首页、健康端点和 www，随后上传 `cn-installation-identity-<run>`。前三分钟每 15 秒重查尚未匹配的清单，之后每 30 秒，等待上限仍为 15 分钟。安装证据可供进度查询，无法据此宣布验收成功。即便上传证据失败，安装检查成功时仍继续双站全检，并保留整项任务失败。只有当前 run 和 attempt 成功、两站完整检查与互动服务均通过、`dual-online-<run>` 的 `passed=true`，才算两站通过。

两个站点依次写入同一个预览别名。每次写入后，固定地址要先通过两轮附件跳转检查。随后同时核验这次部署的固定地址和别名，两个地址分别读取所有文件和历史路径，单独保存回执。并发检查前后还要核对别名的清单摘要。任一失败都会停止后续发布。Pages 主分支的固定地址和项目地址采用相同方式，正式域及独立线上复验仍单独执行。

香港正式域全检同时读取至多 10 个文件，其中大于 256 KiB 的文件最多 4 个，优先开始传输。文件全部核对完再检查历史路径，同时最多 10 条。两轮不会叠加。每个文件仍按清单校验字节数和 SHA-256，每个历史地址实际发起请求并检查最终位置。保留每个请求的超时限制和整站 25 分钟上限。其他站点和本地测试的并发数保持不变。

自动流程不会向 GitHub “代点批准”。它使用单独的 `content-auto` Environment：仅受保护 main，禁止管理员 bypass，无 required reviewer。网站维护的双站请求也使用这一自动环境，要求指定账号、精确双包和本仓库已审阅的基线。定时器、文章事件不会发布维护基线。原 `preview` 用于独立服务与凭据维护，`production` 用于备用的分站 `.com` 提升，二者保留人工保护。本地合并入口与手动合并共用同一套发布资格校验。

互动验收按固定顺序检查三个来源。每个来源内同时最多读取两个评论列表，逐页检查评论、页面键与跨域响应。首次失败后停止发新请求，等已发请求结束，本轮失败。保留每个请求的超时、5 分钟总预算和回执时效。GitHub 日志中每个成功来源有一条 `Comment list timings (ms)`。`wallMs` 是这一轮列表的实际耗时，`busyMs` 是各请求耗时之和。两者之差表示这次重叠的时间，不能用来承诺下次发布耗时。日志只记录数量和时间。

正式域回执的 `timing.network` 分别统计文件和历史路径。每个真实请求含重定向各跳，`headersMs` 记录收到响应头的耗时，`noHeaders` 统计未收到响应头就失败的请求。`itemMs` 记录逐个文件或整条路径的耗时，包括读取、校验或取消响应体。`sent` 和 `connections` 来自 Node 实际发送请求时的观测，连接按每个阶段使用的不同套接字计数，可能含上阶段复用的连接。没有发送事件时连接数为 `null`。新增统计不保存地址、请求头或响应内容，不参与放行。

## 当前接入状态与边界

第 20 号内容 PR 合并后，旧流程在上传环节中断。为恢复这一次发布，`chapterMigrationCommit` 仅可钉住紧接该合并的归档维护提交，并须与当前维护基线相同。两套源码 CI 重新向 GitHub 读取原 PR 的合并账号、第一父提交及每一个变动文件，分别把证明封入各自的私有归档。发布器另行从 Git 树核对原 PR 的 111 项新增文件，逐项比较维护提交与原合并，仅容许列出的归档和本地合并工具相关文件发生变动。它随后执行普通双站发布的全部验收与回执流程。后续维护基线没有这次首发资格。

`content-policy.json.enabled` 是唯一启用开关；为 false 时不发布。首次启用前须完成下述接入验收。`.com` 正式 DNS 尚未切换时，`comVerificationBase` 必须是 `https://stefanzhang-com.pages.dev`，回执 `formalCOMVerified=false`；不能称正式 `.com` 已更新。正式切域需独立备份/回退/验收，随后经 PR 把该字段改为正式域。`.cn` 使用现有香港入口，不改 DNS。

纯内容允许修改 `src/content/posts/<数字ID>.md`（1–20 位，首位非零）、`src/content/notes/note-<数字>.md`（2–10 位），新增 `assets/uploads/` 内的 PNG、JPEG、WebP 或单帧 GIF。先在私库运行 `npm run author:check`，确认已有引用、内容日期、系列与锚点。原图会公开，不提交不需要的元数据和工作稿。禁止删除/改名历史文章、覆盖已有源图、SVG、可执行内容文件、symlink。换图使用新文件名。新增分类/标签、服务、依赖、构建程序及配置仍走维护 PR。图片和 HTML 仍必须通过现有解码、净化、迁移/资源/语义检查；文件路径白名单不是恶意 agent 沙箱。

### 样式和前端交互

与内容共用私库可信 main 的 `node scripts/release/merge-content.mjs <PR编号> <完整head提交SHA>`，传入 `--check` 只检查。发布时核对最新 PR 构建，按 SHA 合并并触发当前 main，浏览器合并由定时检查兜底。只有独立双站验收成功才算完成。

- 可改既有 Astro 页面、主布局和阅读、点赞、评论的客户端模块，可增改专用样式、Astro 组件及客户端 JS/TS。精确范围见 [frontend-policy.mjs](../scripts/frontend-policy.mjs)。支持与正文同一 PR。禁止新增路由、删除、改名、符号链接、可执行文件及范围外改动。
- 涉及前端时必须是同仓且指定账号创建、合并的 PR。发布器校验源码完整基线，按顺序重建每个前端文件的 Git 身份，逐一匹配当前 Git 树；两份封存包的合并记录必须一致，ID 必须与实际内容文件一致。
- 发布前复核新增前端 PR 的两套最新检查、PR 编号、父提交和 head。检查到本版受保护发布器已查验的祖先记录为止。该记录只证明通过检查。多个 PR 连续合并也不能用后面的内容 PR 掩盖失败。
- 私库 CI 临时离线构建，可信宿主重新检查输出后封存，发布器只读取静态数据。正常页面仍在读者浏览器执行 JS，发布前应检查实际行为。网页托管和香港接收方式不变。
- 回退前端可通过合规新 PR 修正已有文件。若要删除新增文件或调整基础设施，请走维护发布。紧急停止所有自动发布见下方停用开关。

从最近一次固定维护基线到待发布源码的每个 first-parent 变化，都必须有指定账号合并的合规 PR。直接 main 推送、机器人合并或混入范围外文件均拒绝。最多连续 49 次日常合并，下一次前审阅新基线（第 50 个历史查询保留给基线）。维护 PR 合并后，自动流程阻断，维护者在 publisher PR 更新 `baselineCommit`、非内容树摘要和有关源码/控制 hash，不能自动信任新 main。

## 一次性接入（只能由维护者）

1. 源库 CI 合并凭证脚本经 PR/main CI 通过；publisher 固定该源码版本的工作流/程序 SHA 和完整非内容树身份。源码 CI 使用临时 `pull-requests:read` 收集证据，无部署 secret；发布器现有私库 token 仍只有 Contents/Actions read。
2. 建立 `content-auto` main-only 环境，不改旧审批环境；把该环境 API 返回的**公钥**固定在 `content-secret-recipient.json`，不提交任何秘密。
3. 合并 publisher PR，通过精确 main CI。运行 `bootstrap-content-secrets.yml`，由人批准现有 preview 环境。GitHub 内部使用 libsodium sealed box 把三项现有 CF 配置加密到固定的 content-auto GitHub 公钥，只导出密文（保留1天）。维护者核对精确 run/commit/attempt、公钥未变，用 GitHub owner CLI 提交 `encrypted_value` 和 `key_id` 到对应环境的三个 secret。不得解密、打印明文或把 owner 凭据交给 CI。
4. 从 GitHub 下载已通过精确 main push CI 的 `deploy/hk` 源码，运行 `upgrade.py --package <目录> --previous <当前安装40位SHA> --commit <新40位SHA> --ci-run <成功run>` 做只读验证，再加 `--apply`。入口复核 Git blob、main 祖先和 CI，持同一站点锁、备份/CAS替换固定 systemd service 路径；保留网站指针、Nginx、监控、证书、timer 启用状态和旧程序目录。失败恢复旧 unit；版本目录已存在或 receiver 忙时拒绝，不用手工覆盖绕过。具体到从旧五分钟版本升级，验证和安装都需显式指定 `--faster-poll`，详见[迁移前提和恢复](../deploy/hk/README.md#接收周期升级)。
5. 验证节点新 service 路径、timer、站点/监控未变，环境只含约定 secret 名称；经 publisher PR 设置 enabled=true，CI 通过后合并。首次真实纯内容 PR 由 Stefan 在网页合并，验证全链路线上回执。没有真实发布样本前，仅能声称代码/接入检查完成。
6. 一次性 secret bootstrap 完成后禁用该 workflow；密钥轮换时由维护者按同样审批流程临时启用。密文 artifact 不含博客内容，只有 GitHub 持有解密私钥。

## 失败、部分完成与回退

两目标不是跨云原子事务。Pages 更新成功而香港安装失败时，Pages 可能已新、香港仍旧；最终线上验收必须红灯，不能宣称“一次更新两站成功”。不自动回退用户内容、删除旧包或覆盖历史评论。Worker ID 已更新而预览失败时，保留新增白名单不影响旧文章。

`dual-request` Deployment 是防重复尝试账本；queued/in_progress 不代表线上完成，最终以独立线上工作流及回执为准。失败后不每15分钟重试写入；维护者检查失败阶段、两站实际来源及回执后，可执行：

```sh
gh workflow run publish-content.yml -R StefanZhang/blog-publisher --ref main -f retry=true
```

只重试当前 main，重新下载原封存包并重新验收，不重建。新 main 到来时拒绝旧提升；多个内容合并可合并为最新 commit 一次发布。发布期间维护者不要同时合并代码基线/发布器升级，否则精确版本检查会停止。网站维护首选 [reviewed_pair](PRODUCTION.md)，分站流程保留为备用入口。独立 Worker 的 `deploy-likes.yml` 保持人工审批。

关闭自动化：通过 reviewed PR 把 enabled 设为 false（紧急停止可由维护者先禁用 workflow，随后记录）；不会改已上线站点。恢复节点旧 unit 使用升级备份和精确 CAS，经维护授权执行，不改网站内容指针。回退网站版本仍使用既有已封存、已验证版本的维护流程。

## 接入证据与只读连通验收

- 源库 PR #11 已合并为 `ce9ea98d19b699f9e95519eae8faedefdb741ee8`；publisher PR #13 合并为 `05b791edc0d49771084634cc3d4e831e1dfad850`，精确 main CI `41531876155` 成功。
- 香港节点已通过固定升级入口安装 `05b791e`；备份 `/var/backups/stefanzhang-cn/upgrade-05b791edc0d4-20261102T215404059797Z`。站点 active 指针、Nginx/health/timer 摘要与升级前一致，发布与监控 timer 均 active。
- 人工批准的凭据迁移 run `41532234250` 成功；三个环境 secret 名称已核对，一次性 bootstrap workflow 已禁用。密钥明文没有离开 GitHub runner。
- 启用前在精确 main CI 成功后运行以下只读集成检查；它使用真实 environment credentials，但只有 GET 和私有归档下载，不调用部署接口。成功不能冒充真实内容发布验收。

```sh
gh workflow run publish-content.yml -R StefanZhang/blog-publisher --ref main -f readiness_only=true
```

### GitHub 定时触发的边界

定时任务可能延迟；[GitHub 官方规则](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)还规定，公开仓库60天没有活动时会停用 scheduled workflows。不能把私库文章更新视为公开 publisher 的可靠保活证据，也不能承诺定时器永久运行。维护者需关注 GitHub 的停用通知；若被停用，检查原因后 `gh workflow enable publish-content.yml -R StefanZhang/blog-publisher`，再手动触发同一受门禁保护的入口。通知由本机已登录的受信身份发送，不给源码 CI 增加跨库写权限；GitHub 接受事件后即可关闭本机。若合并后网络中断，按相同 PR 与 head 重跑本机命令，不能用 retry=true 代替漏发恢复。过期事件、维护基线、已有发布记录均不会新建发布。


## 启用验收（2026-11-02）

- 源 main `ce9ea98` 的 CN CI/私有归档 `41531650556`、COM CI/私有归档 `41531650316` 均成功。
- 只读集成 run [41534117764](https://github.com/StefanZhang/blog-publisher/actions/runs/41534117764) 成功：两个真实归档及合并凭证、固定源码策略、Pages 项目/主分支、Worker 版本和124个现有 ID 健康全部通过；部署/DNS写入为0。
- 在上述证据完成后通过独立 PR 将 enabled 设为 true；源 baseline 本身不是新的内容 PR，启用不会凭空重发维护版本。以后通过授权入口合并纯内容 PR 后，等待两目标 CI/归档与定时发现，不再点 preview/production。
- 正式 `.com` DNS 已切到 Pages，`comVerificationBase` 已经 reviewed PR 改为正式域；`.cn` 同一维护源码已安装。切换、失败项与回退记录见 [COM-2026-11-02](cutovers/COM-2026-11-02.md)。第一条真实内容 PR #12 已由 Stefan 本人合并为 `2ba81cd`；自然 schedule run `41570766257` 完成双站自动发布，独立 run `41578061932` 各验3319文件/1117历史query、0失败且formalCOMVerified=true。此前超时失败与后续修复保留在 LOSSLESS-DELIVERY.md；日常链路已获该版本的完整实证，后续版本仍须重新验收。
