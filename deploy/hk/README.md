# 香港 .cn 静态发布接收器（待真实服务器验收）

本程序只读公开 GitHub 发布回执和固定格式的 Pages 部署域，不持有 GitHub、Cloudflare、SSH 凭据。安装和首次切换由维护者完成，日常内容 Agent 无权修改本程序、Nginx、systemd 或审批发布。

## 信任链

- 只接受 `StefanZhang/blog-publisher` 的最新 `cn-pilot` deployment，作者必须 `github-actions[bot]`（固定 ID `41898282`、类型 Bot）；GitHub 实际 API 的 `performed_via_github_app` 可为空，若有值必须为 `github-actions`。
- 成功状态还不够。对应 controller run 必须已经 completed/success，main，workflow 为 `.github/workflows/publish-preview.yml` 或 `.github/workflows/publish-content.yml`，SHA、attempt、仓库与回执全部一致。运行尚未结束时在额度允许的下一轮再取。
- 清单和文件只从回执指定的 `https://<8–32个小写hex>.stefanzhang-com.pages.dev/` 下载。回执 URL 使用唯一无尾斜杠 origin，禁止 HTTP、别名域、重定向、外部域和任意 CLI origin 覆盖。预览别名仅用于下文的 HEAD 提示。
- Manifest SHA/bytes 来自 controller 回执；每个文件逐一核对 bytes/SHA256，不执行下载内容。没有 GitHub 签名公钥体系：受信 GitHub 仓库/审批工作流本身是信任根。
- 固定 header profile SHA 变更会拒绝，需维护者审阅后更新程序。路由只允许结构化 301 数据；当前 receiver 额外拒绝字面 `$`、attachment 保留字符的 percent 编码（当前实际数据均无这些项），不猜测未知语义。

## 首次安装：只使用已合并、CI 成功的固定版本

此目录属于可信 publisher 控制代码；它不是博客发布包，日常内容 Agent 不得持有节点 root/SSH 权限。节点上不接受未提交工作树 SCP 热改。维护者先将专用 PR 合并到受保护 main，确认同 commit 的 `check.yml` **push/main** CI 已成功，然后从该 commit 创建归档（不要求节点安装 Git）：

```sh
git fetch origin main
git archive --format=tar "$PUBLISHER_COMMIT" deploy/hk > publisher-hk.tar
shasum -a 256 publisher-hk.tar
```

`PUBLISHER_COMMIT` 必须是已审阅的 40 位固定 SHA；传输归档后复核上面的 SHA256，在新 root 专用目录解包。使用保留的固定版本归档入口执行：

```sh
/usr/bin/python3 -I /root/publisher-fixed/deploy/hk/bootstrap.py \
  --commit "$PUBLISHER_COMMIT" --ci-run "$PUBLISHER_CI_RUN"
# 上一步只验证；首次正式安装额外传入 --apply。
/usr/bin/python3 -I /root/publisher-fixed/deploy/hk/bootstrap.py \
  --commit "$PUBLISHER_COMMIT" --ci-run "$PUBLISHER_CI_RUN" --apply
```

每次验证使用 4 次匿名 GitHub API：精确 commit、main 祖先关系、指定 CI run、Git tree；逐个核对归档中本目录文件的 Git blob SHA。拒绝 PR CI、失败/未结束运行、其它 workflow、未合并 commit、改过的文件或额外文件。不要运行站点包中的脚本。

该 installer 只支持已审计的本次旧站：固定 `current`、vhost/health 脚本 SHA、旧镜像服务已退役、现有健康 timer active/enabled。任何漂移都拒绝安装，需重新审阅，不能在节点临时改脚本绕过。它备份被改文件，安装 root-owned `/usr/local/lib/stefan-blog-cn/<commit>/`（目录明确 0755），保留旧站 wrapper，接入 Nginx include 与健康探针，验证 **stefan 身份**能读取程序、写发布目录并使用现有 sudo 测试/重载接口。www 重定向至 apex，ACME 和 TLS 保留。

安装后 `stefan-blog-cn-pull.timer` **保持 disabled**，不运行 receiver、不下载站点、不切新包。首次批准 `cn-pilot` 回执且整个 controller run 成功后，由维护者按发布验收流程启用此 timer；正常更新再由接收器拉取同一封存包。不得由日常内容 Agent 启用、审批或修改服务。

异常时 installer 按保存的 CAS 和备份哈希恢复；中断后使用保留归档里的固定入口恢复（无需 GitHub 在线）：

```sh
/usr/bin/python3 -I /root/publisher-fixed/deploy/hk/bootstrap.py \
  --rollback /var/backups/stefanzhang-cn/bootstrap-<固定版本前12位>-<安装时间>
```

只接受 root-owned 安装备份。先停用 timer、等待 service 空闲；若配置或 active 已被维护者改变，CAS 会拒绝覆盖。**此为首次基础设施安装的恢复，不是新站发布后的版本回滚。** 安装成功后保留原归档和 backup，后续控制程序升级需独立审阅的仓库变更，不直接覆盖节点代码。

## 运行接口

systemd 使用 root-owned 固定版本目录，WorkingDirectory=/，清空 PYTHONPATH/PYTHONHOME，禁止用户 site-packages。`ProtectSystem=full`；不启用会阻断现有 sudo 的 `NoNewPrivileges`。程序本身不含部署或 SSH token。

固定站点根 `/var/www/stefanzhang.cn`；需预先存在非符号链接 `releases/`，以及 `active -> releases/<旧站wrapper>`。旧 `current`、旧 WordPress 静态目录、已有备份完全保留。wrapper 内 `nginx/http.conf`、`nginx/server.conf` 应能恢复原站；仅旧站 wrapper 允许 `site -> ../static-20261101T205114Z` 兼容链接，供现有健康探针比较首页字节。新发布目录绝不含此链接，Nginx root 仍使用旧版本真实绝对路径。接收器识别 wrapper/site 为 symlink 时拒绝缓存复用，改为完整下载并逐文件验证。

Nginx 主 `http {}` 作用域包含：

```nginx
include /var/www/stefanzhang.cn/active/nginx/http.conf;
```

现有 .cn HTTPS server 内包含：

```nginx
include /var/www/stefanzhang.cn/active/nginx/server.conf;
```

TLS、80→443、HSTS 及安全入口由既有可信配置负责；不要重复保留旧 `root`、`location /` 或互相覆盖的 `error_page`。生成的 root 是版本目录的绝对路径，旧 worker 在 reload 完成前仍读旧目录。`.cn` 不增加 noindex；页面 canonical 保持 .com。`/healthz` 保持 `/var/lib/static-node-monitor/ok`、`Cache-Control: no-store`、最多 1024 字节且以 `ok ` 开头，不移除 `static-node-health.timer`。

以 `stefan` 执行，只有以下受控提权接口：

```sh
sudo -n /usr/sbin/nginx -t
sudo -n /usr/bin/systemctl reload nginx.service
```

必须先核对真实 sudoers。程序不修改 sudoers。现有 systemd oneshot 结束 100 秒后再次运行，随机延迟最多 5 秒，精度 1 秒，执行超时仍为 20 分钟。

### 交接发现与 GitHub 请求预算

- 已安装的服务每轮先检查恢复记录和 GitHub 通知的暂停期限。正常情况下对固定的 `https://release-preview.stefanzhang-com.pages.dev/_delivery/manifest.json` 做一次 HEAD，超时 4 秒，不跟随重定向。只比较强 ETag 的摘要，不读正文，不从别名安装。提示变化时本轮就查 GitHub，接下来 12 分钟优先每轮检查。已发现的待确认交接也会开启这段时间。
- 首次运行、时间记录无效或时钟回拨时直接查 GitHub。其余空闲时间每满 300 秒在下一轮主动核对一次，正常约每小时 12 次。即使预览不可用、缓存未更新或同包重发，也能发现新交接。无提示时通常要等最多约三个定时周期，另计执行、限流和失败退避。
- 在站点锁内持久化 `.github-poll.json`，只调节查询时机。每个实际尝试的 GitHub 请求计 90 秒，累计未消化的时间超过 270 秒就暂缓下一批。稳定速率约 40 次/小时，允许有限突发。完整一批包含 1 次查询、待确认时的 2–3 次或轮换时最多 4 次。与其他同出口程序共享的匿名额度仍以 GitHub 返回值为准。
- 查看 `journalctl -u stefan-blog-cn-pull.service -o cat` 中的 `github-poll`。按 `requests` 汇总尝试次数。`remaining` 是 GitHub 最近一次返回的同出口剩余额度，可能来自缓存或缺失。`idle` 和 `budget` 表示本轮未查 GitHub，不能算作发布成功。先核对 `last-success.json` 与实际站点，再看独立验收结果。不要手工清空等待状态或另开定时器。

只有当前目录、已安装回执、成功记录和本地清单对应同一次交接时才能省去后两次查询。新交接仍额外核对成功状态和控制器，检查失败不安装。同包重新交接先完整核验，保留初次安装回执和时间，只在成功记录中缓存两份交接的合并摘要。API 限流/不可用/控制器未完成时不切站。错误进 journal，安装成功另有一条 JSON。锁冲突静默。告警沿用现有健康监控，不发送额外测试通知。健康脚本仅额外排除 `stefan-blog-cn-pull.service` 的 failed 状态：发布失败保留非零、journal 与 `.last-failure.json`，但不会把仍正常服务的旧站报成 DOWN；其它 failed units、资源阈值及 nginx 状态检查保留，首页通过实际 HTTPS 200、HTML 与 active 文件 SHA 验证。

匿名 API 的剩余量降至 6 次时，接收器把恢复时间写入 `.github-wait.json`，后续轮次不再发请求。遇到 403 或 429 尊重服务端要求，未给出时间时至少等待 5 分钟。等待不会解除安装失败的 30 分钟、2 小时、6 小时退避。接收器从不把 GitHub 访问令牌带到节点。

## 接收周期升级

沿用[固定版本检查](../../docs/CONTENT-PUBLICATION.md)和现有 timer。只有从 `2f7537a29cdbcf6500d7f22881f7eb0f27a38252` 升级，且旧 service、timer 字节完全一致、timer 已启动且启用、两个单元均无覆盖配置时，才允许在验证和正式升级时同时指定 `--faster-poll`。普通升级仍拒绝周期漂移。升级前核对没有进行中的交接或恢复，记录 active 和清单 SHA。确认匿名 API 余量足够进行两次验证，每次 4 个请求。

升级在站点锁内备份两个单元并留存 `upgrade.json`，通过 systemd 校验才重新加载。验证、加载或启动失败时检查当前字节并恢复两个单元和原定时状态。若存在并发更改或恢复本身失败，停止并检查日志，不覆盖第三方修改。安装后核对 timer 仍为 active/enabled、服务仍以原非特权用户运行、站点指针与清单未动，观察两个自然轮次和下一次双站真实交接。不要额外启用手工同步任务。

## 原子激活与恢复

接收器限制清单内资源合计 768 MiB，单文件 25 MiB，清单自身 8 MiB。已有节点只有按 [控制程序升级流程](../../docs/CONTENT-PUBLICATION.md) 安装通过 main CI 的固定版本后，新预算才生效；旧节点仍会拒收超过 450 MiB 的清单。不要通过修改节点文件放宽限制。

下载前按接收器账号能用的磁盘块和 inode 估算完整新版本，含本地复制的旧文件、目录、清单、Nginx 配置和回执。按健康检查的 `df -P` 口径，使用率向上取整达到 85% 会影响 `/healthz`；在发布目录文件系统 84% 上限之下另留 128 MiB 和 128 个 inode。预计达到 80% 或放不下下一份等量版本时向 journal 预警。写入同步后、激活前复查；超限不切站，不会因容量告警自动删历史。维护时用 `df -P / /var/www/stefanzhang.cn/releases` 和 `df -Pi /var/www/stefanzhang.cn/releases` 核对余量。

下载写 `releases/.building-*`；校验全部成功后改名 `releases/cn-<artifactHash>`。旧文件只有重新验 SHA 才复制复用，禁止符号链接复用。已有同版本目录必须全部字节和配置相同，否则拒绝覆盖。

完整 stage 与父目录先 fsync；切换前写 `.activation.json`，进程中断后的下一轮持锁优先恢复先前版本，成功或完成回滚才删除恢复日志。若维护者已把 active 改成第三个版本，停止并要求检查，绝不覆盖。更新 active 的原子 symlink → nginx -t → reload → 本机 HTTPS 读取真实 manifest、首页、RSS、搜索页、一个优化图、healthz。校验失败会把 active 恢复到先前 wrapper/版本并 test/reload。恢复 reload 失败会明确报错，不宣称恢复已经完成。无法获得可靠远端控制台时，应由现有监控检测实际可用性。

下载失败只删除本次 `mkdtemp` 创建、尚未改名的 `.building-*`；不扫描或删除其它 stage、已完成版本、旧 WordPress static-*、current 或 wrapper。磁盘不足拒绝发布。`.last-failure.json` 仅保存 deployment ID、controller run、简短错误和下次重试时间；同 deployment 失败后依次退避 30 分钟、2 小时、6 小时，继续失败保持 6 小时。新 deployment 可立即尝试，成功清除失败状态；退避仍返回非零，避免把未解决的发布失败伪装成健康。

人工回滚必须先停止并禁用接收器 timer，等待其 service 空闲；在同一 `.pull.lock` 下保存当前指针、原子切 active、nginx -t/reload，再做 HTTPS 验收。确认应恢复自动发布前不要重新启用 timer，否则最新已批准的 deployment 会再次上线。无需停止或更改 `static-node-health.timer`。

## 已验收版本的本地轮换

日常只保留两份完整的受管副本，分别是当前版和上一已验收版。安装中会多一份。接收器升级本身不启用删除。首次启用由维护者逐份恢复并校验私有 Release，核对站点摘要、磁盘清单、当前与上一版的独立双站验收和兼容基线、固定清单。旧包没有完整线上记录时，只认可它的恢复结果，不把它冒充为已验收的回滚目标。原始 WordPress、未知目录及备份不参与。

由非特权站点账号运行已安装的固定版本 `puller.py --retention-plan`，从标准输入传入仓库外的私有清单。清单包含 `schema=1`、两份稳定版的有序 `stable` 哈希、`pins`、按交接编号降序的 `restored` 数组。每项含 `zipSHA`、`attempt` 和 `row`。row 只含快照中的 hash、deployment、manifest、commit、run、controller、controllerAttempt、controllerCommit。输入摘要绑定整份清单。仅在核对输出、站外恢复、当前与前版身份、固定和排除项后按授权用相同输入执行 `puller.py --retention-apply <计划摘要>`。这个一次性入口不会重复初始化。计划中的 pins 在节点独立保留，私有电脑上新增的固定项不会自动传给节点。如需调整，先停用接收器并按维护流程同步，不能只修改离线清单。

此后仅在原定时任务的空闲路径检查新版本。安装至少三分钟后，每六分钟最多查询一次独立验收。原发布器身份、版本哈希、清单和上一稳定版必须匹配。只有 verify-cn.yml 对同一发布器及尝试号执行完成且成功，确认两个正式域和服务，且该次尝试产生匹配的无正文摘要，才会替换稳定记录。静态文件和自动生成的配置在同一把锁内复核，候选先改名再清理。验收失败、未完成、重复包、固定版本、冲突、额外文件、异常链接或不连续的升级均不会触发对应目录的删除。验收未完成又发下一版时先保留现场，维护者须对照两次交接恢复连续性。已稳定时不增加 API 请求。保留七天旧 JS/CSS 的机制独立运行。

紧急暂停轮换时由维护者停用 timer 并等待 service 空闲。若存在 `.activation.json`、`.last-failure.json`、`.retention-hold`、`.building-*` 或 `.retiring-*`，先核对 active、last-success、.retention.json、私有恢复记录和现场，禁止根据目录时间批量删除。失败只影响轮换，不能据此重复发布网站。

## 本地与 CI 验证

从 publisher 仓库根目录执行：

```sh
python3 -m unittest discover -s deploy/hk -p 'test_*.py'
python3 deploy/hk/nginx_fixture.py --synthetic \
  --work /tmp/cn-nginx-fixture-unique --nginx /usr/sbin/nginx --port 18743
```

单元测试覆盖身份/源域/编码/配置注入、流长度和 SHA、锁、复用与 symlink 拒绝、激活/中断/回滚、健康响应、失败退避和定向清理。CI 在现有 required `check` job 内执行，Ubuntu 24.04 安装发行版 nginx-core，使用仅含合成路由与 dummy bytes 的公开 fixture；不用站点 manifest、真实历史路径或私有文章。

真实 Nginx 实验只监听 localhost:18743，并仅终止自己的子进程，不操作生产 pid/reload。验证路由顺序、编码、query 首值与优先级、404、MIME、缓存及安全响应头；不证明发布内容 SHA。默认每条案例必须最终 200，单独明确标注 `status:404` 才验收缺页边界。输出 syntax.txt、result.json、process.log 到所指定的新临时目录，均不提交。

维护者可以在仓库外传入 `--manifest <临时文件> --cases <临时文件>` 做真实站点路由验收；不要把实际 manifest、1124 个实际案例或结果日志加入公开仓库。正式上线还必须完成 sealed artifact → controller → Pages → receiver 的完整字节身份验收和真实入口验证。

路由生成依据 Nginx 官方 [map 的首个匹配正则优先级](https://nginx.org/en/docs/http/ngx_http_map_module.html) 保留原顺序；不用无序 exact map 替代有前后关系的 `_redirects`。
