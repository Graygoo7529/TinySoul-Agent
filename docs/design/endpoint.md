# Endpoint 设计

## 定位

`gateway/endpoint` 是本地客户端协议适配层，与 Console 共用同一个 Agent 和业务 Engine。它负责鉴权、请求 schema、请求映射、Observation replay 和服务生命周期；不拥有 Agent、Turn、Context、Session、Workspace、Action 或配置事实。

Endpoint 的稳定外观是 `EndpointEngine`。它只装配各领域 engine：

```text
endpoint.engine.runtime
endpoint.engine.reflection
endpoint.engine.events
endpoint.engine.configuration
endpoint.engine.network
endpoint.engine.workspace
endpoint.engine.resources
endpoint.engine.presentation
```

v2 协议通过 `AgentCommands` 处理结构化 Turn 请求：新建、追加、问题回复、预算补额和取消均携带显式请求身份，Endpoint 内不设终端命令解析器。`init`/`reset`/`start` 仍为 CLI 进程命令；HTTP `restart` 请求宿主重建运行世代，不替换 `EndpointHost`、事件缓冲、日志索引或实例身份。

presentation engine 直接接收独立的 [PresentationService](presentation.md)，服务由 Host 绑定项目目录并跨 generation 保留。其配置保存与资产读取不通过 Agent 可用性门禁，也不激活 generation；接口见 [presentation](../endpoint/presentation.md)。其它领域仍遵循上述 Context 与 lease 边界。


CLI 在 Agent factory 中绑定稳定 host，外部单独启动/停止 HTTP server；Agent.wait_for_exit 跨越重启，重建失败不会关闭 Endpoint。单 generation 的嵌入式装配可使用 mount_endpoint 随 Assembly 启停；需要跨 restart 的嵌入方应显式持有 EndpointHost 并按 CLI 的宿主生命周期装配。

### 启动配置与认证

Endpoint 的部署配置属于 Gateway 进程边界。项目目录中的 `.env` 可提供
`TINYSOUL_ENDPOINT__BIND_HOST` 和 `TINYSOUL_ENDPOINT__PORT`，默认监听
`127.0.0.1:1430`；显式 bind host 必须是 IP 地址，也可以是受信主机的非
loopback 地址。`tinysoul init` 生成同一项目的 `.auth` 文件，其中唯一的
`token=` 值是稳定 Bearer 凭据；普通 `start` 只读取它，缺失或无效时启动失败。
`reset` 原样保留已有 `.env` 和 `.auth`，不会因为重置或普通重启轮换 token。

前端只保存用户输入的 `{address, token}`，浏览器和 Tauri 走同一连接路径。进程
锁和 `instance_id` 仍用于防止重复运行及识别运行实例，但不再发布含 token 的
租约或承担前端发现职责。

依赖绑定与业务可用性分开表达：bind 只替换候选 facade 和 Observation route，EndpointEngineContext 通过显式注入的同步只读函数获取 owner 可用性。CLI 使用 Agent 的 running 状态；单 Assembly 挂载使用其激活完成且仍受理工作的投影。Host 尚未接入可用性来源时不放行业务访问，status、health、replay 和宿主 restart 仍可使用。业务入口集中检查同一可用性，不保存平行 ready 状态；active_day 不作为 activation 完成的替代条件。

HTTP restart 只等待 SDK 已有的共享重启任务并投影结果，不逐请求解绑。重叠请求加入同一操作，等待者取消不改变成功绑定；操作结束之后的新请求可再次重启。观察 route 可记录启动与收尾，故障隔离仍由 Observation owner 负责。

## Turn 与 Job 投影

TurnSnapshot 由 Agent 从保留的 TurnHandle 构造；完成结果通过 TurnResult 投影 owner outcome，包含正式输出、必要提交失败与独立清理诊断，不包含运行时 trace 或 transfer。排队、等待和完成没有 Endpoint 状态副本；句柄淘汰后返回明确的未找到。Reflection 请求进入同一结构化受理与查询路径。

Turn 目录同样经 SDK 投影已保留句柄，向界面提供生命周期、执行日和 Reflection 来源摘要。目录只用于发现与定位，详细问题、预算和结果仍由单 Turn 快照提供；Endpoint 不由事件 replay 拼接任务目录。

问题与预算请求可同时待决，reply 与 grant 分别传入同一个 Inbox；断开连接不改变等待或取消状态。Job 查询/停止经 Agent 服务和 JobControl 进入唯一 JobRegistry，不暴露 backend。Job owner 串行处理外部停止与 Turn 收尾，停止失败保留可由 Turn sync/Trap 消费的事实；Job 在 Turn 清理后不被 Endpoint 另行保留。ACP Job 应答由 S6 adapter 按权限请求协议实现，不预建通用 Endpoint 状态或回应路由。

## 目录边界

```text
tinysoul/gateway/endpoint/
  auth.py, config.py, errors.py, failures.py, host.py, runtime_bridge.py
  engine/
    contracts.py, context.py, runtime.py, reflection.py
    events.py, configuration.py, network.py, workspace.py
    resources.py, presentation.py
  events/
    models.py, buffer.py, journal.py
  http/
    app.py, auth.py, errors.py, server.py
    schemas/{turns,reflection,configuration,workspace,presentation,responses}.py
    routes/{health,runtime,turns,reflection,events,configuration,workspace,inspection,resources,presentation}.py
```

HTTP route 只做路径参数/schema 转换和 engine 调用，不直接访问业务私有状态。`http/app.py` 集中注册 middleware、认证、统一错误处理和 routes；`http/server.py` 在 Agent 的事件循环上运行 uvicorn task，异步等待启动与停止，不创建独立服务器线程，也不接管宿主信号处理。

## Observation

`events.buffer` 是进程级 EndpointHost 的 Observation sink，维护有界 sequence replay；`events.journal` 是可选的 best-effort 分段 NDJSON 持久索引。Journal 失败只降级为 memory-only，并由 status 暴露摘要，不改变业务结果。`EndpointEventsEngine` 只提供 `replay`、`wait_after`、`latest_sequence` 和 journal status，事件写入仍属于 ObservationRouter。generation 切换只重绑 route，不重置 instance/cursor。

WebSocket 在首帧完成 token、cursor 和 mode 认证；HTTP replay 与 WebSocket 都使用实例身份和序号续传。实例变化、超前游标或已淘汰区间通过 gap 明确呈现；客户端重新获取 owner 状态，不能把事件丢失当作业务丢失。Observation 不参与业务提交和 Runtime 控制流。

Search 的 verbose 观测按 search_id 与 step_index 关联各步骤；LLM 调用通过 retrieval.model.invoked 连接既有 task_id，decision model/Embedding 的 model.call 连接 call_id，query 通道标为 source 阶段。重复 rerank 仍可区分，无需 Endpoint 另存评估历史。SearchPage 中来源覆盖、内容快照覆盖、模型实际输入覆盖和页面覆盖各有含义，客户端不能把“页面摘录”显示为“来源不完整”。真实片段保留资源 ref、位置和代表性命中；模型依据 ID 不是跨 Turn 链接。

## 配置与 Action projection

`EndpointConfigurationEngine` 读取 ConfigController 的 status/catalog，并 await Agent 服务的 action_catalog 投影。Action catalog 的数据所有权仍属于 ActionEngine；Endpoint 不扫描 TOML、不缓存副本。它通过 `GET /v2/config/actions` 暴露给 Settings 配置工作流，不将其定义为聊天运行时 Action API。

`PATCH /v2/config` 把 typed `set`/`delete` mutation 交给 ConfigController。ConfigController 负责候选环境、owner validator、持久化事务和 Runtime activation；Endpoint 不自行重建 Generation。PATCH 只校验并保存候选，返回 saved/pending_reload；POST /v2/config/reload 在 idle 时显式构造并激活新 Generation。活跃或等待 work 不阻止保存候选，但会阻止激活。进程外壳配置保持只读。

action.retrieval 在配置 catalog 中是整体 object，内部 home.search、core.context.search 等含点 Action ID 为原子 key。设置页修改其中一项时，以 path=action.retrieval 提交完整 map，不拆为多个点路径。Action catalog 的 retrieval capability 和实际 tool schema 共同描述可用来源、属性条件与操作；日期比较及 Memory document_ref query 来自公共 typed 契约。Endpoint 复用配置候选验证、保存和 reload，无特殊搜索配置路由。

配置 reload 全链异步等待候选构造、失败候选关闭与旧资源退休。退休失败返回有限 cleanup diagnostics，响应仍明确表示新世代已经 active；它不进入“原世代仍生效”的激活失败路径。

## Workspace

`EndpointWorkspaceEngine` 通过 WorkspaceService 的 async operation 作用域调用唯一 Workspace owner，负责活动日写入；manifest/text/blob/trash 的当前日、归档日只读投影由 Agent SDK lease 暴露给 inspection/resources routes。Endpoint 不提供任意文件 API。

对话上传只返回当日临时凭据，不是文件变更；队列提供附件数量，正式交互返回按位置排列的文件与日期。受管输入可下载和另存，不能移动。Copy 与 Move 使用同样的来源、目标引用，前者可对有正文的归档文件执行只读复制，后者同时承担活动工作文件的重命名；目标必须是活动普通路径。详见 [Workspace 接口](../endpoint/workspace.md)。

AgentRuntimeServices 统一绑定 generation/day lease，并组合 Context、Session、Home、Memory、Workspace、Job、ACP/MCP 和 ResourceLocator 读取；只读 GET 不 reconcile、connect、discover、seal 或提交事实。历史动态资源没有真实 binding 时返回 unresolved_origin。

## 失败边界

请求 schema、鉴权、配置冲突和 Workspace 请求冲突映射为稳定的 `EndpointRequestError` HTTP envelope。模块 I/O 错误只在所属 engine 归类；HTTP 最外层将未知异常收敛为 `endpoint.internal`，不暴露 traceback、绝对路径或敏感值。只有 EndpointHost/Runtime bridge 生命周期错误才进入 Runtime failure 语义。
