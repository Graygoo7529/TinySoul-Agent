# Action 设计

## 定位

Action 模块负责 TinySoul 的行动语义、模型侧工具暴露、行动参数生成、行动执行和结果回放。

Action 不负责构造基础语境，不负责模型供应商适配，不负责运行时陷入控制。它依赖 `llm` 提供消息栈、工具消息和任务调用抽象，依赖 `runtime` 提供运行位置、信号和异常转移协议。

Action 的核心职责是把“可选择的域”和“可执行的动作”组织成稳定的 catalog，并把 Phase1 / Phase2 / Phase3 的行为切成清晰的边界。

## 设计目标

1. Phase1 只选择域，不暴露全部 action 细节。
2. Phase2 只在已选域内选择动作并生成参数。
3. Phase3 统一执行一批动作，支持并发、超时、hook 校验和结构化结果。
4. 所有 LLM 调用都基于语境模块构造的 `MessageStack`，Action 只追加临时任务提示。
5. Action 定义使用 TOML 存放，入口动态校验后尽早转换为内部类型。
6. 去掉旧设计中的冗余字段，保持模型侧可见描述和框架内运行配置分离。
7. 内置 Action Catalog 随 TinySoul 包版本发布为 init/reset 模板；运行实例只使用项目中物化的 catalog。
8. ActionResult 的 trace 生命周期由 Catalog 声明，业务 executor 只提供结果内容及必要的 compact projection 数据。

各插件与外部能力统一沿用这套 Action 边界：

- `memory` 域通过 `register_memory_actions` 接入 `memory.memorize`、`memory.search`、`memory.inspect`，分别对应活动记忆 patch、候选发现/反链查询和精确文档披露；持久写使用同域内的 `memory.write_daily`、`memory.write`，只向 Memory Reflection 授权——domain 决定规划分组，不赋予服务权限。
- `core.session.organize` 是 Session-owned Action，只在 User 情景获得写服务，接收有界节点/关系 upsert 和撤回，在 owner 原子提交后发段刷新 Signal，不调用额外 LLM、不修改原始事实；`core.context.inspect` 继续负责统一只读导航。
- `subagent.agents/connect/delegate/respond/collect/disconnect` 使用共享 JobControl 监督 ACP 外部 Agent，`expand.inspect/search/call` 使用单一 MCP 目录 owner；远端协议对象不会成为内核 Action，结果先归一化为有限 ActionResult，长内容通过实际 Workspace 引用继续读取。

## 分层模型

### Phase1: 域选择

Phase1 面向模型暴露的是域，而不是 action 列表。

域的作用只有两个：

1. 让模型先判断当前任务应进入哪个工具选择方向。
2. 为 Phase2 限定可见 action 集合。

Phase1 暴露的工具是少量内部控制工具，例如：

- 选择一个或多个 action domain
- 请求加载某些顶层上下文
- 记录当前轮次的方向意图

Phase1 不输出二级 action 描述，也不直接提供 action 参数 schema。

### Phase2: 动作选择与参数生成

Phase2 只接收 Phase1 选中的 domain，并在这些 domain 内暴露具体 action。

Phase2 的输出不叫 draft。它就是一个规范化的 action call，已经足够进入执行阶段。

Phase2 面向模型暴露的 action 信息只保留两类内容：

1. 工具调用直接需要的结构：`name`、`description`、`schema`
2. 补充语义：`use_when`、`avoid_when`、`effects`、`examples`

Catalog 中的 action `name` 是 Action 模块的稳定 identity，并使用 dotted namespace 表达 domain 与 action 归属；它不是某个供应商请求中的原生 function name。Action scope、归一化、执行、结果回放和 prompt mount 始终使用该 identity，不在 Action 模块中清洗或重命名。供应商字符集、长度和碰撞约束由 LLM provider 适配层以请求内可逆映射处理。

`edge_cases` 不再由 action definition 承担，交给 hook 和执行结果表达。

### Phase3: 批次执行

Phase3 将 Phase2 产出的多个 action call 统一装配成一个执行批次。

Phase3 负责：

- 将框架内信息和业务参数拆开
- 对每个 action 执行输入 hook
- 按 batch 维度处理并发和超时
- 将每个 action 的执行结果结构化
- 等待 Action 收敛并整理 `ActionResult` 序列；Runtime transfer 出现时取消并收回同组工作，保留实际执行事实后原样传播。

Phase3 不保留长期运行或 ongoing Action。正常完成以成功、失败或超时结果反馈；取消、尚未执行和结果未知由独立的执行事实表达，不伪造模型工具结果。

ActionExecutor 统一提供异步执行入口。runner 拥有已启动任务直到其收敛：Action deadline 取消异步 I/O 并生成 timeout；Turn 取消保持取消身份。短本地 owner 调用通过 JoinedOperations 保留并等待 worker 结果，结果先交付 Trace，再传播取消；迟到的真实成功不改写为超时。

Home、Memory 与 Workspace Action 通过注入的 async Service 调用 owner；短文件操作由 ServiceScope 复用 Action 的 JoinedOperations，结果和通知先交付执行事实，再由 runner 传播取消。Workspace 的混合动作分为有界读取、异步模型任务、owner 提交；提交包含 Workspace snapshot 通知。Home 搜索由 owner 提供 effective 候选，再按登记的 RetrievalPolicy 执行模型排序或选择。Reflection 使用按用途授权的写服务，长进程使用受控进程机制；不把含网络或长期进程工作的整个 executor 投入线程适配。

并行组按完成就绪处理任务；同一批同时失败按提交顺序选择主失败。未知 executor 异常、非法结果身份和 trace policy 错配由 Action bridge 转为模块失败；已知业务拒绝保持局部结果。RuntimeException 与 RuntimeTransferInterrupt 保持原身份，同批工作回收后传播。执行事实独立于模型视图提交，因此部分批次失败不抹去已提交结果。runner 不保留失联线程 grace 或“泄漏后继续”策略；受控进程的停止仍由进程 owner 负责。

## 定义结构

域定义保持很薄，只服务于 Phase1 的方向选择。域默认运行配置不进入模型可见语义，只作为具体 action 的运行配置合并来源。

具体 action 定义分为四个语义层次：

1. 模型侧工具协议，用于构造 Phase2 可见工具。
2. 模型侧补充语义，用于帮助模型判断何时使用或避免某个 action。
3. 可见性与框架内运行配置，分别控制情景选择和超时、并发、hook、结果 trace 生命周期。
4. 后端执行配置，用于描述真实执行落点。

模型侧补充语义不参与执行控制。环境影响语义只描述只读、新增或修改。

executor 定义动作的业务实现；模型用途通过显式绑定取得依赖，输入与输出语义仍由所属 Action 管理。

### Activation 与 Runtime Support

一份 catalog 由 `assets/common/configs/action/catalog` 提供项目模板，按 domain/action 独立 TOML 维护。运行时通过 ConfigDocumentSet 加载项目定义；三个情景共用同一候选文档，不额外读取 Reflection 包资源。`visibility` 按动作当前情景、域当前情景、动作 default、域 default、true 的顺序选择首个配置值。domain 是可覆盖默认值。`runtime.enabled` 和 loop/reflection 中的平行开关表已删除。

配置 activation 与当前 Generation 的 runtime support 是两个独立事实：Capability 或其它业务
owner 负责依赖、凭据、服务和 executor，并在不支持 Action 时通过
`mark_actions_unsupported()` 明确声明；隐藏 Action 不能跳过 owner 的装配校验。最终关系为：

```text
available = granted && visibility && supported
```

Builder 因此保留 configured catalog、exact include view、supported identities 和 effective catalog。
Phase1/Phase2、执行 identity、executor 完整性校验与 Home prompt mount reconciliation 只消费
effective catalog；设置与 Endpoint 投影遍历 configured catalog，使关闭或暂不支持的 Action 仍可读。
授权来自代码中的动作身份与执行绑定注册。可编辑 executor 绑定不能借用其它动作的执行能力，catalog 成员身份不会自动成为授权。显式启用未授权的情景动作、未知情景或未声明动作均在候选边界拒绝。配置查询按情景返回选择来源、granted、supported、available 和不可用原因，候选校验覆盖三个情景。

## 执行语义

### 输入

一次 action 执行输入分两层：

1. 框架内信息
2. 模型生成参数

框架内信息描述调用关联、批次关联、运行位置、超时边界和所属域。模型生成参数只保留 action schema 对应的业务参数。

`ActionExecution` 是 Phase3 的自包含执行输入：它同时携带已解析的 `ActionSpec`、规范化后的 `ActionCall` 和 `ActionFramework`。runner、hook 和 executor 不再在执行时重新查询 catalog；catalog 一致性在 builder/engine 准备阶段完成。

行动调用使用 TinySoul 归一化后的模型侧 tool call id 作为后续工具结果回放的相关性字段；执行期另有框架内部观测标识，用于 trace 和调度。

### Hook

每个 action 可以复用通用 hook，也可以定义专用 hook。hook 按 action 生命周期分为 normalize hook 和 execution hook。

normalize hook 发生在 Phase2，用于检查模型侧 action tool call 是否能成为 ActionCall。schema 参数检查属于内置 normalize hook，默认对所有 action 启用；action 也可以追加自己的 normalize hook，用于检查参数组合、链接格式或领域约束。

有多种对象形态的读取工具在公共 `properties` 声明字段类型，`oneOf` 仅收紧可用组合。模型与本地校验共用同一工具定义；先报告字段类型错误，不把字符串猜成整数或 JSON 对象。`core.answer` 和 `core.reason` 的参数传递成文或分析指令，不预写产物；内部生成任务使用当时可见的 Context。

execution hook 发生在 Phase3，用于检查 ActionExecution 是否可以真实执行，例如工作区状态、资源存在性或运行上下文限制。

每个阶段内 hook 顺序为：

1. 全局 hook
2. domain hook
3. action hook

hook 只做输入检查、上下文约束和可执行性裁剪，不执行真实动作。

hook 失败应转为结构化 action result，而不是直接升级成 Runtime 陷入。`HookOutcome.success()` 只表示放行，不能携带 payload/frame data，也不产生独立结果；实际 action call 最终仍恰好收敛为一个执行结果。普通拒绝由 `HookOutcome.failure` 直接携带完整 `ActionLocalFailure`，可选 payload 只承载模型可见的有界业务数据，可选 frame data 只承载诊断；`failure is None` 即通过，不再维护平行 `ok` 或 `model_feedback` 状态，也不提供从 primitive feedback 猜测失败 scope/disposition 的工厂。`reject` 在运行时要求 typed failure，`HookOutcome.frame_data` 禁止携带 pipeline-owned hook identity 或 failure/reason/scope/disposition/feedback/constraint 等重复失败事实。pipeline 校验 hook 的实际返回类型，并把 failure/payload/frame data 一次性映射到最终 `ActionResult`；非 `HookOutcome` 返回与普通实现异常一样收敛为既有阶段 hook failure。pipeline 最后写入真实 hook identity，不能以通用 rejected reason 覆盖 owner failure，也不能让 owner frame data 覆盖注册身份。注册缺失和 hook 实现异常由 pipeline 自己构造 typed failure，不产生第二个反馈字段。

这里的 hook 失败只指普通拒绝、注册缺失或实现异常。hook 抛出的 `RuntimeException` 与 `RuntimeTransferInterrupt` 已经表达全局恢复或运行转移，normalize/execution hook pipeline 必须原样传播，不能降级为局部 ActionResult。

normalize hook 的未知 hook、hook 自身异常和 hook 拒绝都收敛为 normalize 阶段的 ActionResult。execution hook 的未知 hook、hook 自身异常和 hook 拒绝都收敛为 hook 阶段的 ActionResult。

### 批次执行

Phase3 使用 map-reduce 风格执行：

- map：每个 invoke 独立执行
- reduce：只负责等待收敛并整理 `ActionResult` 序列

Batch 只是执行编排容器，runner 的核心输出是 `ActionResult` 序列。

单个 action result 只收敛为三类：

- `success`
- `failed`
- `timeout`

批次内允许部分成功，但不需要额外定义 batch result。

Phase2 的模型侧 action tool call 即使无法归一化，也必须产出局部 ActionResult。因此一个 action tool call 在 Action 模块内总是对应一个局部结果：normalize failed、prepare failed、hook failed、schedule failed、execute failed、timeout 或 success。

上述局部收敛规则不包含 Runtime 控制异常。并行 worker 一旦产生 Runtime transfer，批次不再为未完成 sibling 伪造局部 ActionResult，而是先执行取消清理，再把同一个控制异常交回 Runtime 边界。

超时结果有两类来源：runner 发现 deadline 已过并给出 timeout；后端执行器在自身边界内发现 timeout 并给出 timeout。协作执行先于 runner 定时器发现到期时，runner 同样收敛为 timeout，当前 Catalog 生效时限可通过 failure.constraint 反馈；已有的 Turn 取消或 Runtime transfer 原因不被超时覆盖。短 owner 操作已提交并返回的真实结果先交付 Trace，迟到的成功不改写为 timeout；尚未产生局部结果的取消保留类型化执行事实。

无法绑定到具体 action tool call 的阶段性框架问题不伪造成 ActionResult，而是产出 phase-level result，供 Context 记录为 cycle phase 执行反馈。

### 输出

core.ask 的问题来源是结构化说明、核心问题、选项与回答约束。QuestionContent 从说明和核心问题派生完整 text，ActionResult 的可读叙事直接呈现完整正文与有序选项；正式待答、Endpoint 卡片和 Session 复用同一问题值。回复叙事关联完整正文，输入事实只记录用户回答。默认等待没有截止时间，显式等待期限与创建问题的 Action 执行时限分别处理。普通 answer 输出 Markdown 正文，不从代码块解析交互问题。

Inspect 的 ActionResult 从同一语义页面取得实际 payload/model_text 与精简 Trace projection。页面预算包括标题、引用、覆盖和续页说明；超长正文按实际范围分页。精简事实保存读了什么及实际覆盖，不保存旧全文或额外续页令牌。活动 Action 事实仍可读取实际结果，本次回忆 Action 的结果独立参与折叠。

Action result 需要同时表达三类信息：

1. 给模型看的反馈
2. 框架内状态
3. 执行可观测数据

结果中应保留：

- `result_id`
- `call_id`
- 成功/失败/超时
- 所处阶段
- 原始 call 顺序 `sequence`
- 可选的 `invoke_id` / `batch_id` / `domain`
- 结构化 payload
- 可选的 typed `ActionLocalFailure(reason, scope, disposition, feedback, constraint)`
- frame data

大块文件内容、隐式整文件内容和无界文本不直接塞回结果，改用资源句柄或摘要。明确 inspection action 可以返回受 owner 配置硬限制的文本片段；这类正文必须使用 foldable trace 生命周期，不能成为 Session 持久化正文。

`ActionResult` 是具体 action call 的局部事实记录，不等同于 LLM message。Action phase result 是 action 模块某个 phase 的局部执行记录，用于表达无法绑定到具体 action call 的框架性问题。

`ActionResultRenderer` 负责把 action result 渲染为：

1. 给模型看的统一 `action/status/stage/payload?/failure?` envelope，或由 executor 从同源事实提供的可读 `model_text`；
2. 给 trace/log 使用的同一 envelope 加执行标识和 frame data；
3. 可由 Context 加入下一 Cycle MessageStack 的 visible/canonical `ToolResultMessage`。

Renderer 不是失败事实源，不从业务 payload 或 frame data 推断失败。`ActionResult.failure` 是 failed/timeout 的唯一通用失败事实；success 禁止 failure，failed/timeout 必须携带 failure。payload 只承载业务数据，frame data 只承载诊断，因此不存在 `payload.failure`。`ActionResult`、`ActionResultEnvelope` 和 foldable `ActionTraceProjection` 在构造边界拒绝业务 payload 顶层 `failure`；`HookOutcome` 在更早的 hook owner 边界执行同一检查，避免重复失败事实进入 pipeline。

Context 模块决定渲染结果如何进入 TurnTraceHeap；Action 模块不直接维护 MessageStack。Catalog 的 `[runtime.result] trace_mode` 只支持 `standard` 和 `foldable`：standard 的 visible/canonical message 相同；foldable 只允许成功结果提供非空 `canonical_payload` 和有界、去重的 `origin_refs`。可读文字与折叠能力独立：例如 ask 使用 standard 结果，问题、完整选项和说明通过 model_text 直接可见，payload 继续保存类型化事实。foldable 的实际内容和精简投影分别可提供自己的文字；未提供文字时，Renderer 使用相应 payload 构造 envelope。ToolResult 的调用关联和成功/失败状态始终保留，不从文字反向解析事实。

完整返回内容作为当前 Turn visible overlay。它进入一次取得响应的 Phase1/Phase2 请求后，Context 才允许按容量移除该展示层，不立即折叠，也不修改 canonical message。Turn 结束时 Session 直接从已验证 call/result 的精简事实投影不可变记录，与活动展示层是否已消费、是否曾压缩无关；不保存 ToolResultMessage 或完整 Context trace。standard action 返回 projection、foldable 成功结果缺少 projection 或 failed/timeout 携带 projection，均属于模块内部不变量违背（`ActionInvariantError`），记录未知执行事实并经 Action bridge 进入 Runtime，而不伪装成局部模型反馈。

Catalog 只声明生命周期策略，不能从任意 JSON 自动推断 canonical 字段。业务 payload 的投影选择属于 executor；Loop 只把已验证的完整 visible/canonical message 转成 Context signal。`core.context.inspect` 和各 owner 的 Inspect/Search 共用该框架生命周期；`workspace.inspect` 保留资源解释、目标和实际覆盖范围，不持久保存旧正文。读取另一个 Action 的 Inspect 产生自己的结果，不删改目标 Action 的原结果。

Phase-level result 没有模型侧 tool call id，因此不渲染为 ToolResultMessage，只渲染为普通模型反馈 payload 或 trace payload，由 Context 写入对应 phase 的执行记录。

### 失败与异常边界

Action 模块的正常执行流不应把可反馈失败暴露为普通异常。能够绑定到具体 action tool call 的可修正问题应收敛为 action result，例如参数无法归一化、normalize hook 拒绝、batch prepare 阶段某个 call 无法装配、execution hook 拒绝、executor 返回的局部业务失败以及执行超时。

无法绑定到具体 action tool call、但仍属于当前 Action phase 局部流程的问题，应收敛为 phase-level result，例如 Phase2 无法准备可用 action scope，或 Phase3 的批次准备出现无法归因到单个 call 的问题。Context 模块可以把这类结果记录为当前 cycle phase 的执行反馈，并在后续 message stack 中按需呈现给模型。

防御性不变量异常和模块调用契约错误（包括 executor 返回非法结果对象、结果标识与当前调用错配或违反 `trace_mode` 投影契约）不属于可继续的 action flow。它们表示 Action 模块内部对象关系、catalog、执行输入或公共边界被破坏，应在模块公共边界记录未知执行状态并通过 Runtime bridge 映射为 Runtime 语义异常，由 Trap 决定结束当前 Turn 或采取其他运行转移。Action bridge 位于自身 `runtime_bridge.py`，区分调用契约与内部不变量。Runtime payload 只携带模块名、稳定失败类型和必要摘要，不携带原始异常文本、大块上下文或完整消息栈。

因此 Action 失败处理分为三层：action call 级局部结果、phase 级局部结果、Runtime 语义异常。前两者服务于 Context 记录和模型反馈，后者服务于运行控制流。

## 执行实现与模型依赖

Catalog 的 `execution.executor` 是显式注册的实现身份；`runtime` 管理 Action 总时限、并发、hook 与结果生命周期。executor 负责参数的业务解释、输入准备、调用服务和结果提交。模型请求是 executor 内的一项依赖，不构成第三种执行后端。

宿主内执行（in_process）与受控进程（controlled_process）是实现使用的承载机制，不是和 executor 并列的 Catalog 选择。所有 Action 经过同一个 ActionBatchRunner。短本地 owner 操作用 JoinedOperations 完整 join 后交付结果，网络与模型等待使用 async 取消。需要进程的能力使用 ControlledProcessRunner 和 infra/process；业务 owner 构造固定 worker 请求、解释输出并负责提交，不从可编辑 Catalog 生成任意进程命令。

执行的长期监督属于 Turn-owned Job。execution 的 run/start/collect 使用同一 ProcessJobBackend；JobRegistry 管理受理、终态、容量与 Turn 回收，Action 不另建执行状态机。Windows Job Object 或 POSIX process group 负责进程树回收。

### 模型用途

自动 action guidance 由已注册用途的消费路径决定。除生成任务外，检索的 select/rerank 可将指导传入 LLM 或 decision 输入；不按本次选中的后端删除 mount。纯确定性动作的协议应在 Action schema、域提示与返回结果中表达。

代码通过 ModelUseDescriptor 声明真实 consumer、所属 Action、操作语义和支持的实现。项目 `action.models.bindings` 为 consumer 选择 `llm_task`、`decision` 或允许的 `embedding_similarity`，并引用 LLM task profile 或专用 model use；ActionCall 不能指定 provider/model。用途、配置绑定和实际调用 Observation 分离。

core.reason/core.answer 与 Workspace compose/describe/analyze 各自拥有 generate 用途。ActionTaskFactory 只准备 TaskCall：挂载 domain/action Skill、按 executor 选择构造 Context/TaskPrompt、传入输出约束和外层 cancellation。它不调用供应商或解释业务结果。唯一 LLMTaskRunner 的 invoke 返回 TaskResult 或可组合的 LLMInvocationFailure，run 在相同管线上增加 Runtime bridge，供 Phase1/2 使用。生成 Action 保留容量恢复和业务提交边界；Search 的有界 selector 使用局部容量反馈，由调用方缩小范围。

core.reason/core.answer 通过 guide_blocks 和可选 input_blocks 描述本次任务，直接使用已组装的 Context；缺少材料时先由所属 owner 的 Inspect 或分析行动取得。reason 还使用 output_blocks 描述 JSON 对象结果。answer 的内部任务生成文本正文，由 Core 封装 text 和正文明确引用的内部 Markdown 链接 references；无需模型额外生成 JSON 包装或引用数组。普通文字、代码块和已加载但未引用的资源不自动成为引用来源。

Workspace 的目标与参考资源在自身 Action 内通过 owner 服务读取，文本或图片只进入该任务的临时提示。compose 接受生成文本后在写入前校验完整工件上限，成功只返回引用和必要元数据。ActionTaskOutput 处理模型协议失败，具体 executor 负责业务结果；文件字符限制由工件 owner 显式提供，answer 不套用文件限制。取消和 deadline 沿同一 Action control 传播，迟返工件不能在取消后提交；不另设模型专属 Action 超时。

局部失败沿现有 ActionResult 返回。参数反馈给出字段及期望形式，内部生成失败标明任务来源，资源准备失败保留 owner 提供的简短原因；reason、scope、disposition 与必要约束仍用于解释失败和下一步选择。生成被截断、过滤或未完成时，不把残缺正文发布为成功回答。

`max_output_tokens` 属于 model-use binding；工件字符上限属于真实提交 owner。生成 Action 在 catalog 的 runtime 中显式保留有效时限。core.answer 成功只结束当前 User Turn，可以交付成果或提出进一步问题，不宣告多轮目标或全部 todos 完成。

### 检索与披露

Home、Memory、Context、MCP 和 Workspace 的 Search executor 调用公共 SearchSession，来源读取仍归各 owner。每个 Action 的 retrieval policy 编译六个来源/操作函数及其 Context、属性和预算 schema，并由同一策略校验请求。候选输入、模型操作和分页使用有界协议；详情见 [模型使用与检索](action-model-retrieval.md)。

`home.search` 覆盖 effective Home 的 agent/skills，`home.inspect` 读取已知 Home ref；局部 prompt mounts 不进入这些来源。`memory.search` 负责 query/directory/refs/backlinks 及候选管道；`memory.inspect` 只读取内容/direct refs。`core.context.search` 使用 Trace/Session 原始可读事实，`core.context.inspect` 继续确定性披露。辅助模型不会解除决策请求的 Inspect 展示保护。

`query` 来源中可选召回通道（如 Embedding）发生可恢复失败时保留已完成通道并在 `coverage.missing_stages` 中明确标注缺失；显式请求的 `select` 或 `rerank` 步骤失败则返回局部 `SearchFailure`，不会静默退回未评估候选；来源全部不可用也不能伪装成成功空页。配置、认证或内部契约异常经所属模块 bridge 进入 Runtime；取消原样传播。SDK 使用同一服务和模型协议，但无活动 Turn 的 Trap 权限。

## 组装入口

`ActionEngine` 是 action 模块面向 Loop/Context 的唯一调用门面，位于 `tinysoul/kernel/action/engine.py`。它以私有字段持有 catalog、scope builder、normalizer、execution builder、runner 和 result renderer，不把内部组件作为公共状态暴露，不改变结果模型，也不引入 batch result。

上层模块应通过 `ActionEngine` 获取 action scope、执行批次和结果渲染，不直接调用 action 内部 builder、runner 或 renderer。`ActionEngine` 提供 action result、phase result 与 tool result replay 的渲染门面；renderer 仍是模块内部组件，用于保持结果模型和模型回放格式集中。

Action 顶层包同时暴露业务模块实现 executor 所需的公共 SPI：`ActionExecution`、`ActionExecutionContext`、`ActionExecutor`、Action 结果类型和模块错误基类。Workspace、Home、Memory 与 Loop 只从顶层包引用这些协作类型；catalog 负责定义与 schema，planning 负责作用域/参数归一化/渲染，execution 负责批次准备、hook 与调度；call/result 保持跨子系统公共协议，内部散件只服务 Action 与对应测试。公共 SPI 不取代 `ActionEngine` 的调用门面，上层仍不直接调用 runner、hook pipeline 或 execution builder。

`ActionEngine.domain_names()` 与 `action_identifiers()` 提供只读 catalog identity snapshot，供 Agent 在装配期把 domain/action 逻辑 prompt mount 交给 Agent Home reconciliation。该接口不暴露可变 `ActionCatalog`、tool schema 或 executor registry；Action 不解释 Home 路径，Home 不读取 catalog TOML。

`ActionEngine.catalog_json()` 提供当前 Generation 所选情景的配置投影：domain/action 语义、visibility 与 selection 来源、runtime policy、executor support、granted/available 和编辑文档绑定。配置关闭或未授予的动作仍可查询，投影只包含 executor 身份、model uses、search modes 与配置，不暴露运行对象、不重新读取文件。模型侧 tool scope 只接收可用动作，配置展示与模型语义不混用。

`ActionCatalogLoader.load_documents()` 从 Infra 的候选 ConfigDocumentSet 解析并校验统一 catalog，保留 domain/action 文档绑定、运行默认值和 timeout 来源。ActionEngineBuilder 接收已验证 catalog、显式注册 executor/hook，按 grants、情景选择与 executor support 构造有效视图；不隐式打开配置路径，不由 registrar 动态改写 schema。

业务 owner 可在装配时通过 with_action_hint 提供一条运行时能力说明，在 profile 语义覆盖后附加到有效工具 description。它不替换原说明或 semantic，不改 schema，也不写回 configured Catalog；配置展示仍保留可编辑原文。Execution 的可用解释器名单使用该入口。

## 情景动作策略

ActionPolicy 从同一 domain/action TOML 的 visibility 读取选择，按动作情景→域情景→动作 default→域 default→true 取首个已配置值。domain 是可覆盖默认值；TurnProfile 不维护平行选择表。最终集合为 grants、visibility 与 executor support 的交集；显式越权启用在候选配置阶段拒绝。每个情景生成独立 immutable catalog 视图；Phase1、Phase2、normalize、prepare_batch 与 run_batch 使用同一有效集合。执行入口复验 ActionSpec，伪造 executor 或借自其他情景的批次在副作用前拒绝。

## Action Schema

Action tool schema 使用 TinySoul 支持的 JSON Schema 子集。加载 TOML 时必须检查 schema 自身，运行时再校验模型生成参数。

当前支持的 keyword：

- `type`
- `oneOf`
- `description`
- `properties`
- `required`
- `additionalProperties`
- `minProperties` / `maxProperties`
- `items`
- `enum`
- `minimum`
- `maximum`
- `minItems` / `maxItems`
- `minLength` / `maxLength`
- `default`

`minimum` 与 `maximum` 只用于 `integer`/`number`，schema 定义边界和运行时参数都必须满足数值关系。`default` 是模型可见的 JSON Schema 注解，其值必须通过所在 schema；通用参数校验器不负责向缺失参数注入值，需要默认行为的 Action owner 从同一有效 `ActionSpec` 编译 typed policy 并由 executor 消费。等待 Action 校验正数时限并返回意图，实际计时与恢复由 Loop 负责，不在 executor 内阻塞。

数组与文本的长度边界必须是非负整数，且上下限一致；定义校验与运行时参数校验使用同一 schema。它们控制一次实际小批调用，不增加独立配额治理层。

当前支持的 type：

- `object`
- `array`
- `string`
- `number`
- `integer`
- `boolean`
- `null`

不支持的 keyword 必须在加载期抛出配置错误，避免 action TOML 写了 schema 但运行时静默忽略。

## LLM 调用原则

所有 LLM 调用都从语境模块已经构造好的 `MessageStack` 出发。

Action 只负责追加临时 task prompt overlay，不重新发明消息栈。

因此一个 action 相关的 LLM task 由两部分组成：

1. 上层语境提供的 base message stack
2. Action 追加的 phase-specific task prompt

Phase1 和 Phase2 只是在这个基础上选择不同的工具作用域和不同的 prompt overlay。

## 目录组织

`tinysoul/kernel/action` 保存通用执行机制、契约与 core executor。catalog/planning/execution 分别负责声明编译、意图准备与批次执行；共有 call/result 协议不归某一个执行实现私有。领域 executor 仍随 owner 发布。

所有 domain/action 文档集中于 assets/common/configs/action/catalog，初始化按普通模板复制。运行实例从项目 ConfigDocumentSet 加载，重复身份、域不匹配和未知配置拒绝。三情景共用定义、候选编辑与 reload，没有 Reflection loader 或专属 domain；home.diff/review 与 memory.write_daily/write 通过情景 grants 和受约束服务开放。配置查询显式选择情景。

### TOML catalog

Catalog 的模型语义仍属于项目配置。`prompts/kernel/action.py` 只管理代码中的固定说明、任务包装和局部反馈，不复制 Catalog 描述或覆盖配置值；scope、schema、执行与失败处理继续由 Action owner 决定，见[固定模型文案设计](prompts.md)。

每个 domain 一个目录，目录下放：

- `domain.toml`
- `actions/*.toml`

`domain.toml` 放域描述和域级默认运行配置。

`actions/*.toml` 放具体 action 定义。

TOML 描述模型侧工具协议、补充语义、visibility、执行配置和模型用途绑定，不放 Python 业务实现。execution.executor 是显式注册键，例如 core.answer 或 workspace.list；进程和模型依赖由实现组合。

### Python executor 与业务归属

`tinysoul/kernel/action/backends` 只放受控进程等通用执行机制，不放具体业务动作；Action catalog 的执行绑定统一使用 `execution.executor`。`tinysoul/kernel/action/builtins` 只放 Action 模块自己拥有的内置动作实现，例如 `core.reason` 与 `core.answer`。Workspace、Agent Home、Memory 等有独立业务模型、链接语义、持久化或 runtime/trap 生命周期的模块，Action 集成保留在所属模块的 `actions.py` 中，并通过 registrar 注册到 `ActionEngineBuilder`。

`actions.py` 是模块与 ActionEngine 的集成边界，不等同于业务逻辑容器。它可以包含 `ActionExecutor` 实现类、模型参数解析、局部失败到 `ActionResult` 的映射、信号发送和 `register_<domain>_actions` registrar。executor 类名仍使用 `*ActionExecutor` 后缀，以明确它们实现 `ActionExecutor` 协议；registrar 使用 `register_<domain>_actions` 命名，例如 `register_core_actions`、`register_workspace_actions`、`register_home_actions`、`register_memory_actions`。真实业务规则应继续下沉到 engine/service/client/evaluator 等文件，避免 `actions.py` 变成业务大杂烩。

轻量业务能力不应全部堆入 Action executor 目录，也不必升级为 Workspace 级顶层模块。数学计算、网页搜索等能力在真实 action、边界和测试都明确后放入 `tinysoul/plugins/capabilities/<capability>`：业务逻辑放在该能力包的 service/evaluator/client 中，action-facing 代码位于该能力包的 `actions.py`，只负责参数解析、调用业务服务和映射 `ActionResult`，再由 registrar 接入 ActionBuilder。没有真实 capability 时不保留空包或空 action。Action Domain 服务于 Phase1 的大致方向选择，可以覆盖多个 Capability，也不要求与 executor owner 正交或一一对应；Resource conversion 因操作对象并入 Workspace，Script/Shell 因任务方向合并为 Execution。受控进程只是 executor 可组合的执行机制，不意味着向模型提供未受限的任意 shell 或 inline script action。

### 继承规则

加载器按以下顺序合并：

1. 内置默认值
2. domain 默认值
3. action 定义
4. loader 明确定义的专用继承规则

项目 Action TOML 保存完整参数 contract；需要把 schema 解释为业务策略的 owner 必须在 Generation
编译阶段转换为窄的内部类型，不把宽泛映射留到执行路径，也不由 registrar 动态改写 catalog。

运行配置中的 hook 使用阶段化配置，分别声明 normalize 阶段和 execution 阶段的 hook 名称。domain 默认 hook 与 action 自身 hook 按阶段合并。

## 设计边界总结

1. Phase1 只选 domain。
2. Phase2 只在 domain 内选 action。
3. Phase3 统一执行批次。
4. Action 定义保持模型侧语义、框架运行配置和后端执行配置分离。
5. 正常执行收敛为 ActionResult；取消、未执行和未知结果由 typed 执行事实表达，不伪造工具结果。
6. 无法绑定到具体 action call 的 action phase 问题收敛为 phase-level result。
7. 防御性不变量异常通过 Runtime bridge 映射为运行时语义异常。
8. 所有 LLM 调用都基于上下文模块构造的 base `MessageStack`，Action 只追加临时 prompt。
