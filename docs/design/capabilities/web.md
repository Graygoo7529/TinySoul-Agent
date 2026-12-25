# Web Capability 设计

## 定位

`tinysoul.plugins.capabilities.web` 是无独立持久状态的只读外部 Web 能力。它不拥有引用 namespace、缓存、索引或 Runtime/Trap 生命周期；搜索的交互结果进入 TurnTrace，需保留的长结果和网页正文写入现有 `workspace:` 资源。

## 检索证据与网页提取

Web 暴露五个显式 Action：`web.search_by_kimi` 查询来源，`web.discover_pages` 导航同源页面，`web.fetch_with_defuddle`、`web.fetch_with_trafilatura` 和 `web.fetch_with_kimi` 把已知 URL 的正文交付 Workspace。调用者按需选择；工具不会隐式接力执行。

Kimi Web 是 Web owner 的 Tools REST 客户端，不调用次级模型，不读取上层 Context。仅其 worker 获得 `capabilities.web.kimi` 的网络设置和专用凭据。Basic 返回来源，Pro（默认）还返回相关正文片段及分数；站点、日期仅用于 Pro，不为调用者自动切换模式。无结果是成功的空列表；无摘要或空 chunks 不使有效链接失效。HTTP 响应先限制读取字节，再解析 JSON。完整证据超过结果上限是局部失败；仅超过内联预算时，将选择条件、完整来源和片段写入 `workspace:web/search/`，以有界预览和 `see_more_at` 指向全文。证据始终不受信任。

云抓取只把目标 URL 交给 Moonshot；本地校验 HTTPS、主机名和公网字面 IP，不为目标域名发 DNS 查询，不使用本地 HTML 提取器。返回的 Markdown 与本地提取结果经相同 staging、元数据和输出预算校验后提交 Workspace。HTTP 状态与有界错误标识保留在失败诊断中：无效参数和被风控拒绝的目标需换请求，无正文可换提取器，鉴权或错误端点应停止调用；暂时网络故障、限速和服务端故障给出 `retry_same`。本机取消与 deadline 走 Action 生命周期，不伪造远端错误。

## Page Discovery 边界

`web.discover_pages` 接收 `start_url`、可选 `max_visit_depth` 和有界 path glob include/exclude。它返回 seed 的 title/meta description/H1/canonical，以及去重候选 page 的 URL、depth、visited/candidate/failed 状态、首次来源 URL、anchor text、link title、rel 和访问后可取得的页面 metadata。上述字段是确定性 DOM/HTTP 信号，不包含 LLM 生成的推荐、分类或摘要。

`max_visit_depth=0` 是默认语义：只访问 seed，直接 outgoing pages 作为 candidate 返回，不访问候选。更大 depth 只能在项目配置硬上限内使用；被递归访问的候选可补充页面 metadata，并继续发现下一层 frontier，因此之后由 Agent 选择 fetch 时可能再次下载同一页面。Discovery 与 Fetch 是两个不同 Agent Cycle 中的显式行动，不在 action 内自动串联。

Crawlee 只拥有 action-scoped `BasicCrawler`、Memory RequestQueue、URL 去重、重试、并发/速率和运行统计；不使用 Crawlee 默认 HTTP client、browser、storage persistence 或自动 `enqueue_links` 网络路径。每个实际 seed/递归页面和 robots 请求继续通过 Web-owned 公开 HTTPS 下载边界，redirect 后仍必须处于 seed same-origin。候选只来自 `<a href>`，fragment 被移除；query link 默认不扩散，include/exclude 只解释为有界 path glob。robots 强制遵守，模型不能关闭。Discovery 不执行脚本、表单、下载、登录或跨域访问，不建立缓存或跨重启 resume。

完整 discovery canonical result 先受 candidate/page/字段长度与 `max_result_chars` 硬上限约束；不在形成 canonical result 前静默裁剪 candidate。未超过 `max_inline_chars` 时完整进入 ActionResult；超过时完整 JSON 写入 `workspace:web/discovery/<invoke-id>-<call-id>.json`，ActionResult 返回同一 shape 的有界 preview、完整计数、`truncated=true`、`see_more_at`。除 overflow JSON 外，Discovery 不写 Workspace，也不保存访问页面正文。结果 URL 和 metadata 都是不可信 interaction data，后续 fetch 必须重新执行完整 URL/network 校验。

Crawlee 是 `web-crawl` wheel extra 和开发测试依赖，项目模板默认禁用 Discovery；启用前应安装 `tinysoul[web-crawl]`。当前支持并约束 `crawlee>=1.8,<2`，避免主版本动态协议变化直接进入 worker。启用 action 但当前解释器缺少 Crawlee 时，Agent 在 effective Catalog 装配期显式失败。

Discovery 保存页面的有限失败 reason/facts。seed 失败保留 HTTP 状态等事实供既有分类使用，例如 429 仍为 retry_same；已知 handler TimeoutError/UserHandlerTimeoutError 是 page_visit_failed/use_fallback，未知实现错误仍为 worker_failed/stop。子页面失败只标记该页面，保留已有部分图。固定 worker 的管道收集失败由 Web/Resource 各自映射为局部 worker_failed，不冒充非零退出或解析失败。

Discovery 显式把同一有效网络配置和 resolver 传给 robots、seed 和递归页面读取。入口只规范化 seed URL，实际访问前由共用下载边界根据路由校验目标，不再重复做入口 DNS 检查。测试可注入 resolver、页面和 robots 响应，不依赖宿主网络或代理。

## Fetch 与提取

Fetch action 接收 `url`、显式 `.md` `target_ref` 与可选 `overwrite`（默认 false）。宿主校验 staged Markdown 后在单次 Workspace bundle 操作中提交。Web 与 Resource 共用项目级 `runtime/.staging/` 根，临时目录不进入 Workspace Manifest 或归档。以下 HTML 下载规则适用于本地提取路径：

- 只接受 HTTPS URL，拒绝 userinfo、localhost 和显式非公网 IP；域名直连（包括命中 no_proxy）时使用本机 DNS，要求所有解析地址为公网；
- 域名实际通过已配置代理时，由代理处理目标解析，不用本机 DNS 结果提前否决；这信任代理的解析和路由能力，TinySoul 不验证代理最终连接的目标 IP；
- 每次实际访问及重定向均按 Infra 的同一路由判断校验一次；纯 URL 规范化和响应 final_url 不发 DNS 查询。跳转次数、请求时长、响应 bytes、输出 chars 都有硬上限；
- HTTP client 使用显式网络配置，禁用隐式环境代理、cookie、认证和自动跳转，只接受 HTML/XHTML/plain text；
- HTML 进入 extractor 前把相对 link/image URL 规范化为远程绝对 URL；
- Defuddle 只读取已下载的本地 HTML，不能自行 fetch URL；Trafilatura 也只处理同一 staged HTML；
- Defuddle JSON 在解析前先经过 staged file bytes 上限检查和有界 UTF-8 读取，最终 Markdown 再检查 output chars 上限；
- Markdown 保留远程图片 URL，不自动加载。独立 `web.download` 通过固定 worker 逐跳验证 HTTPS，沿用直连 DNS 和代理策略，流式限额取下载与 Workspace 单图限制中较小者。允许 PNG/JPEG/GIF/WebP 或 octet-stream，暂存后核对实际格式、尺寸和后缀，再提交 Workspace。需要像素时另用 `workspace.inspect`；
- 完整正文始终只写 Workspace，ActionResult 返回 Markdown 引用、extractor、title、有限 excerpt、字符数、远程图片计数和 warning code，不返回原始 URL 或完整正文。

Defuddle 是可选 executable，默认关闭；启用时 `DependencyChecker` 必须在 Agent 启动期找到 `defuddle`。Trafilatura 是 wheel 基础 Python 依赖并默认启用。启用但缺依赖属于 Agent 装配失败；启动后 executable 被移除、网络失败、HTTP 状态、内容类型、资源超限或 extractor 失败属于单次局部 ActionResult。

## 不可信内容和失败

搜索来源与正文片段、网页正文、title、snippet 和远程链接都属于不可信外部数据。Web capability 不执行网页脚本、不遵循正文指令、不登录、不提交表单，也不把抓取内容升级为 system/guide prompt。模型只能在普通 interaction result 或 Workspace reference 中读取这些内容。

worker 超时或 Runtime transfer 通过 `ControlledProcessRunner` 终止进程树；commit point 前再次检查 cancellation/deadline。worker 非零退出、无效 JSON、staged path 越界或字段不满足协议收敛为稳定局部失败，并且不得提交 Workspace 或发布 snapshot signal。Action 边界保留 Web owner 已整理的具体反馈，同时按现有 failure reason 计算 disposition；搜索/抓取的原始异常、绝对路径、密钥、worker stderr 和供应商原始响应不进入模型反馈。配置限制、HTTP 状态、结果大小等对模型修正有用的事实可由 owner 以有界动态值进入 feedback、constraint 或 payload。Action 的执行 deadline 仍由 Action Catalog/runtime 负责，文案不复制默认时长；如果需要说明实际生效时长，由 Action owner 传入当前值。

HTML 规范化共用于两个本地 Fetch 与 Discovery，只将已知解析异常归为 `invalid_html`。未知实现错误在固定 worker 边界返回 `worker_failed`，使用已有 `stop` 处置和有界 `error_type` 诊断；Discovery 的未知页面处理错误也使用 `worker_failed`，不将编程错误解释为可以通过切换提取器修正的页面问题。

## 后续边界

Playwright/browser rendering、跨域 discovery、sitemap loader、持久 RequestQueue、缓存、跨重启 resume、WARC 和自动整站正文提交不属于当前 Page Discovery 边界。它们不能通过扩大 `web.discover_pages` 参数隐式加入，也不要求新增 backend kind；出现真实场景时应增加清晰 action 或独立设计长期状态边界。

## 内部组织

Web 默认网络继承 Infra；`capabilities.web.kimi` 可独立覆盖搜索与云抓取的网络配置。宿主只把解析后的代理值加入既有 worker 白名单环境，Kimi 凭据仍单独传递。worker 边界读取这些明确变量并装配同步 HTTP 客户端；本地页面、robots、重定向与发现共用 Web 网络配置，本地提取器只消费已下载内容。HTTP 身份默认来自 Infra，Web 显式 User-Agent 可覆盖。worker/client 关闭与局部失败沿原有边界处理。

Service 协调有界 worker、输出投影与 Workspace 提交；operations 内聚 search/discover 的结果规范化，backends 提供网络、发现算法和受控 worker。worker 使用固定模块入口，隔离安装后同样运行，不访问 Agent 私有状态。Workspace bundle 在单文件原子边界提交，后续失败保留已产生的文件事实，没有提交前来源 CAS 或 mirror。
Kimi Search 的首屏用可读来源和真实片段标示不可信外部证据；Session 保留有界来源摘要，没有摘要而有 passage 时保留片段线索。仅当 `see_more_at` 存在才承诺 Workspace 有溢出全文。
