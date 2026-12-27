# TinySoul 协作规约

本文档约定 TinySoul 项目的分析、设计、实现和文档维护规则。目标是保持设计清晰、代码干净、讨论充分，并让文档与实际实现长期一致。

## 核心定义

本节定义稳定概念、所有权与协作语义。具体类型、字段、配置和存储协议由代码及 `docs/design/` 说明；历轮迁移过程与验证记录保留在 `docs/analysis/done/`，不以过渡条款覆盖当前规约。

### 执行模型

Agent 是嵌入式运行门面与根 work 的唯一调度者，拥有类型化请求队列、运行世代、环境事件路由和日期协调。SDK、Endpoint 与定时来源共用该入口，不各自维护执行状态机。

用户轮/User Turn：从用户输入开始，到对应执行收敛为回答、等待用户、停止、耗尽、取消或失败。一个 Turn 可以包含多次 Cycle、LLM Task 和 Action，接受期间追加输入或明确回复；结束一轮不宣告整体多轮目标完成。

Reflection Turn：同一个 Agent 的专门执行情景，与 User Turn 同级。Home/Memory Reflection 复用同一 Turn/Cycle/Phase 内核，通过 TurnProfile 取得独立 Context、Action 策略、来源视图和受约束服务；来源实例及生命周期属于 generation 的 PluginGeneration，profile 不拥有来源；不发布用户回答，不写入 User Session。每日策略或用户明确允许本次整理后，安排独立根 work；单次授权不形成持续许可。

执行轮/Agent Cycle：Turn 内的一次完整“理解、决策、行动”循环：

1. Phase1 更新语境并选择一个或多个行动域；模型只看到 Control Tools 和域级语义。
2. Phase2 在已选域内生成并归一化 ActionCall；模型只看到这些域内的 Action Tools。
3. Phase3 组装并执行 ActionBatch，把结构化结果反馈到当前 Turn。

LLM Task 是一次逻辑生成任务，不是一次 HTTP 请求。上层提供已经构造好的 MessageStack、TaskPrompt、模型工具作用域和输出约束；LLM 模块负责模型选择、供应商适配、重试与输出解释，不执行 Action 或修改 Context。首个完整响应仅缺必选工具时，允许同一任务追加一次单工具补齐；控制意图须经 Phase 校验后才安装。`LLMTaskRunner.invoke` 返回可组合的结果或模块失败，`run` 在相同调用链上增加 Runtime bridge。Embedding 与 decision model 通过 `infra.model_services` 的 typed 协议调用；模型用途、Context 准备与候选语义仍由业务 owner 决定。

TaskPrompt：只服务当前 LLM Task 的临时提示层，包含引导、输入和期望输出。Phase2 自动挂载所选域的 domain Skill；带内部 LLM Task 的 Action 可同时挂载 domain Skill 与 action Skill。目标资源与参考资料在所属 Action 内局部解析，不自动进入通用 Context。

Action：一次模型可选择、兼具模型侧语义与运行策略的行动。`execution.executor` 绑定具体业务实现，`runtime` 管理唯一总时限、并发与批次策略；宿主内执行、受控进程和模型依赖由实现按需组合。代码声明 model-use，配置选择实现与目标模型。对于 Search，Phase2 只选择已登记的 `query`、`backlinks`、`directory`、`select`、`rerank`、`filter` 六个高层操作函数及其组合、抽象语义和业务参数；各操作内部的 implementation/provider/model 由用途配置透明绑定，不在 Search 请求中透传。每次调用在所属批次内收敛：成功、失败、超时返回局部结果；取消、未执行和结果未知保留类型化执行事实，不伪造工具结果。需要跨 Cycle 监督的长执行由 Job 承载，启动、检查、回应、等待和停止仍是各自独立的 Action。

Job：属于唯一 Turn 的后台工作，可跨 Cycle，不能跨所属 Turn。`kernel/jobs` 负责监督状态、结果与待答，backend 持有实际执行资源；异步执行协议不意味着所有行动都转入后台——即时 shell/script 仍可在当前批次等待结果后返回，长执行才启动 Job。Turn 收尾时先停止并回收 Job，再提交必要事实并释放协议会话，执行终态与附属资源释放严格分开。

模型侧 Tool Message：约束模型生成结构化意图，不表示工具已执行。Control Tools 的意图经校验交给对应 owner，Action Tools 归一化为 ActionCall 后交给 Phase3。供应商原生 tool calling 只存在于 LLM 适配边界。

domain 是能力分组，TurnProfile 是同一 Agent 的执行情景。domain 提供可覆盖的默认选择，单动作可覆盖域选择；visibility 只筛选已经授予且可用的能力，不能授予缺失的写服务或 executor/runtime support。

### 语境模型

Context 只属于一个活动 Turn。Kernel 按 Background、Trace、Working 三个槽位组合 Segment；段描述声明 owner、顺序、形状、引用路由及能力，领域内容由外围 owner 维护。State/Heap/Stack/Map 表达内容形状，渐进披露是访问方式，不是另一套持久化模型。

当前装配顺序为 system identity → Session → User Inputs → Home/Memory → TurnTrace → plan/Workspace/连接状态 → TaskPrompt。identity 使用 system role；用户态语境和任务提示使用 user role；TinySoul 工具结果保留内部语义，由 provider adapter 映射。

- Inputs 保存当前 Turn 初始输入、已接受追加与回复；排队但未接受的文本不是事实。输入在可见边界同时成为有序 Trace 中的可读消息，reply 投影补全对应问题、选择标签、说明与 comment。
- Inputs 按消息顺序列正式附件引用。Trace 先列文字、引用和本次视觉顺序，再连续追加实际图片；缺图不重排原位置，历史描述不代表本次看到像素。图号是位置，不是另一套资源地址。
- Session 段组合语义地图引用与下方按历史顺序一次呈现的交互正文。本轮 prior-Turn 来源集合固定，已安装解释可以经 Organize 更新；多话题不复制正文，未归类 Turn 仍可见。
- Home/Memory 等 Heap 段维护本轮目录、默认内容、按需加载与逐出，不反向拥有整个 Context。
- TurnTrace 是当前 Turn 按 owner 观察顺序积累的输入、决策、执行事实与必要反馈。ask 的问题、完整选项和说明在其唯一 ActionResult Entry 中呈现；非 Action 的 input/append/reply 使用独立输入 Entry。Stack 压缩保留有解释的父引用和可读取的事实，不复制平行历史。
- Working 表达 plan 的 milestones/todos 及各插件的现态投影。Workspace 只提供引用与说明等资源状态，不常驻文件正文；workspace.inspect 的有界正文页通过 ActionResult 进入 Trace。

构造式 MessageStack 在每个 LLM Task 前根据已安装段重新生成；render 纯读取，无文件操作。Signal 固定批次先解析、校验和 prepare，全部候选成功后同步 install；安装不重放已提交业务操作。prepare 不提交持久事实，completion 承担必要提交，close 只回收本轮视图。

持久化是 owner 保存的长期或跨 Turn 事实，内存是运行状态，模型反馈是两者的有界投影。三者须可相互解释，不能互相替代。revision、digest、cursor 等仅在确有消费者的 owner 协议中使用，不因内部存在就自动暴露给模型。

渐进披露以稳定 `ref`、标题、线索和直接入口引导按需读取。Trace 与 Session 共用 `DisclosurePage` 与 `continuation`；`core.context.inspect` 只负责确定性只读披露，`query` 在指定范围内做原文匹配定位，不调用额外模型，也不永久展开 Background。本次 inspect 返回的完整页面必须先进入一次取得响应的主循环 Phase1/Phase2 请求，之后才允许按容量折叠；解除保护不会立即移除正文，容量拒绝与 Action 内部的 LLM/decision model/Embedding 调用均不解除保护。`continuation` 是所属读取接口的续页令牌，与模型续写无关；分页绑定由 owner 校验，单纯背景折叠及无关注释变化不会使未变页面失效，但不额外保证折叠后仍可重获旧令牌。

Search 以 `query`、`backlinks`、`directory` 三种候选来源和 `select`、`rerank`、`filter` 三种约束操作组成有限函数管道；Phase2 选择这些已登记操作的组合、业务参数和分页选项，操作内部的模型实现与供应商由用途配置决定。`source.where` 只定义来源资格，`filter` 只筛选当前候选集合；`refs` 不做隐藏的词法或向量预筛，`select` 允许排除并返回空集，`rerank` 保留全部候选。反链必须来自真实引用边，边归来源 owner 解释，目标身份归目标 owner 解释。Search 结果分页绑定当前 Turn/profile 或 SDK 服务 lease，辅助模型调用不解除 Inspect 展示保护。

Search 的真实内容快照、命中依据、模型判断和页面摘录各司其职：命中依据引用原文范围，模型输入与结果页共享投影但分别标明覆盖状态。LLM 在同一次输出中指认已给出的候选片段（允许为空），决策模型只承诺实际 Score，Embedding 保留真实贡献单元，不编造通用理由。`refs` 保序精确读取，Home 顶层引用不会隐式展开全部深层资源；`result` 复用完整候选快照与来源覆盖，仅重新执行本次请求的步骤评估。来源资格与显式排除先于正文读取，属性比较由各 owner 的有限声明统一生成与解释。

Session 的语义地图与交互正文共用 token 预算。新 Cycle 前按段高低水位整理；真实候选模型因容量拒绝请求时，只对可缩段协同回收，固定基线按渲染实占扣减预算池。回收优先保留对话主干、结论和关键引用，超限时才明确摘录或折叠；提问、完整选项与关联回复必须成套保留，不能拆成孤立选择。最低投影仍保留事实与解释目录，同一轮刷新沿用已缩减预算。

### 资源与持久化

引用是精确定位资源、交互或解释的通用概念，不是任意模块拼接的物理路径。统一采用 `ref` 字段；冒号表示归属、斜线表示层级、井号表示内部位置。所属 owner 负责解析、校验和映射，格式与示例集中在 [引用设计](docs/design/references.md)：

- `home:top/<space>/<logical-path>`：可进入 Background 的顶层内容。
- `home:resource/<space>/<resource-path>`：只能由 Action 渐进读取的 Home 资源，保留真实扩展名。
- `home:mount/domain/<domain>`、`home:mount/action/<domain>/<action>`：仅用于对应任务的局部 Skill mount。
- `memory:daily/YYYY-MM-DD`、`memory:entity/<name>`、`memory:concept/<name>`、`memory:fact/<cite>`、`memory:note/<cite>`：五类持久 Markdown。`memory:current/latest/target` 是 Context 内动态引用。
- `workspace:<relative-path>`：当日工作区资源；可追加行范围或标题片段。Session/Trace 引用定位原始交互或语义解释；归档资源保持原日身份。
- `workspace_archive:YYYY-MM-DD[/path]`、`session:history/YYYY-MM-DD`：User 通过 `core.context.inspect` 按日查阅仍可用的历史资料，不扩展默认 Background、Search 或 Organize 范围。Memory Reflection 仍限目标日，Home Reflection 不绑定历史。归档不接受业务写入。日切必须可靠，历史重访尽力而为；来源引用记录过去的关系，不保证原件永久可查。
- `turn:trace/YYYY-MM-DD/<sequence>`、`session:turn/YYYY-MM-DD/<sequence>` 共用正式 Turn 身份。Agent 取得活动日 lease 后分配日内序号，User/Reflection 共用序列；`request_id` 独立负责接受、排队与控制，未启动请求可以没有 Turn 身份。Trace entry/node 与 Session node/edge 分别在所属 Turn/日内编号。

标题、摘要或实际命中摘录与引用一起呈现、一起折叠。Inspect 是各 owner 共用的读取抽象，不建立万能工具门面。`result_handle` 是搜索结果集合的临时句柄，continuation 是续页令牌，二者不冒充持久内容引用。Session 资源出现位置的 `ref` 与所指资源的 `target_ref` 分开。

Workspace 负责正在做的事，Archive 负责已经发生的事，Memory 负责值得记住的事。Workspace 是一个真实的活动工作区。磁盘是内容事实，manifest 持有活动日、显式固定与派生资源索引。日切时普通资源归档，固定资料原地保留，旧日只留其记录、不存正文。`inputs/` 是受管的日级对话输入，普通操作只读，不固定。历史引用不自动读取当前同路径文件。

交流历史长期保留，工作资料按期淘汰，重要资料主动固定，长期知识通过记忆沉淀。完整 Session、当日 Memory.md 和语义地图不自动过期。Archive 按实际发布日分别计算 Workspace（含 inputs 与清单）和 Trash 的保留期；到期后停止读取并物理清理，不删除整日目录或改写交互。已提交历史的局部缺失只影响相应来源，不降低活动数据和未完成日切的校验要求。

上传暂存不产生正式资源。作为附件提交时冻结内容，按 Turn 和图片出现顺序独立保存；同内容不合并，命令重试不新建。直接引用工作文件读取现状。`workspace.copy` 把可读单文件另存至活动工作区，不转移显式 PIN；`workspace.move` 负责移动和重命名。

Working 只展示有界目录树，根 `workspace:` 可只读分页浏览。短 owner 操作串行、单文件原子提交；不维护内容 CAS、来源 read-set 或提交前复验。execution 直接操作真实 Workspace，取消不回滚已写文件，外部共写可能覆盖内容。Trash 由显式操作维护，不因 Context 压力删除文件。

Home 持有身份规约、用户偏好、通用 Skill 和行动指导。actual Home 是已接受基线；普通 Turn 的修改写入跨日 runtime overlay，形成 effective Home，只有 Home Reflection 的受约束 review 服务能接受回 actual Home。审核来源 token 保护真正的 review 语义，与 Workspace 不使用 CAS 不冲突。

Memory 持有活动 Memory.md、五类持久 Markdown、引用编解码、catalog、backlinks 与可重建 embedding cache。普通 Turn 在 memory 域通过 memorize 原子 patch 活动记忆、search 发现候选、inspect 读取已知文档内容和 direct refs；search 的 backlink 模式查询真实入边，inspect 不包含 backlinks。只有 Memory Reflection 的写服务可提交持久文档。每次 write_daily/write 原子替换单个完整文档，引用目标须先存在，不建立多文档 draft/commit/journal。已有 daily 可重组和补充，无严格冻结语义；既有持久引用不 hard delete，迁移说明与 redirect 由 Memory 校验。

Session 持有当日已完成 User Turn 的不可变事实，以及单独的有来源语义注释。事实的 contains/precedes/replies_to/references 确定性派生；解释节点保留事实来源，thread 直接声明已完成 Turn 成员；解释边可附直接证据但不强制重复端点来源。节点与关系只由 User Turn 内 `core.session.organize` 原子修改。语义图允许共享与回路，森林只是导航投影，不另存树。修订/撤回保留稳定身份，不改写事实；合流创建新解释入口，保留旧分支。当前已接受输入或已结算 Action 可作补充证据，不能提前成为历史成员。Session 不承担通用日志、前端审计或跨日语义图职责。

主要目录：

- `home/`：actual Home；`memory/`：持久 Markdown 与可删除重建的派生缓存。
- `runtime/`：带活动 Memory.md 和 map.json 的当日 Session、Workspace、Trash、跨日 Home overlay 及进程服务状态。
- `archive/<timestamp>/`：冻结日的 Session（含 Memory.md、map）、仍保留的 Workspace 与 Trash；不包含 Home 或持久 memory。

### 运行控制

运行层级由外到内是 Agent、Turn、Cycle、Phase、Module。asyncio 承载唯一根调度；User 和 Reflection 共用内核，等待用户、Job、事件、定时器或预算仍占根执行位置，后续根 work 排队。

CalendarDay 由 infra 的统一时区时钟确定，Turn 的 active_day lease 持续到必要收尾完成。进入新日 work 前，agent/lifecycle 协调 owner 完成确定性日切、归档和新根初始化，不依赖 LLM 或 Reflection 成功。新日活动 Memory.md 为空，Session/map 为空；Home、overlay 和持久 Memory 跨日保留。Reflection 的 source_day/target_day 与执行日分开。

Trap/Runtime 语义异常只表达运行转移，例如容量恢复、重试 frame、结束 Cycle/Turn/Agent 或启动失败。模块先完成局部恢复和失败归类；只有局部流程不能继续或需要协调时进入 Trap，转移目标须是当前捕获作用域内的合法且可重放 frame。

Signal 表达需要业务 owner 消费的状态变更与跨模块数据，不决定全局恢复位置。EnvironmentEvent 由 Agent EventRouter 定向或按订阅进入 TurnInbox；独立 Trigger 可以排新根请求，Job 事件不能创建新根 Turn。观察事件 Observation 是面向终端、前端、日志和宿主的 JSON 安全旁路，normal/verbose/model 分级，sink 失败不影响业务。

TurnInbox 在等待期间持续受理，有界保存关键元数据，大输出由 owner 落盘；capture → prepare/install → ack 保持固定批次，新到输入留给后批。取消与预算决定不排在普通进度后。已接受关键事件在存活进程中不静默丢弃，不承诺崩溃续跑 Turn。预算耗尽进入受限 SUSPEND，由用户补额或中断；模型不依赖内部 Cycle 余额。

SDK 服务绑定运行世代，日级服务同时绑定 CalendarDay；切换后旧对象失效，调用者重新获取。Agent.wait_for_exit 等待宿主最终退出并跨 restart，不消费 Signal；等待者取消不取消运行，显式 shutdown 使未完成退出等待收到 CancelledError。

行为模式：TinySoul 是主动、耐心的思考与执行伙伴，允许超长时间后台多步运行。先探索理解，再设计规划，逐步落实、检查迭代，少量多次完成细节。可自行调查或有界恢复的问题先在当前 Turn 处理；依赖用户重大判断、信息或授权时，core.answer 可请求进一步指示并正常结束本轮，core.ask 可暂停同一轮等待明确回复。两者均不要求所有 todos 完成，也不宣告长期目标完成。

## 项目规约

### 总体边界

- 依赖方向为 `infra → runtime/llm → kernel → plugins/environment → agent → gateway`。上层通过稳定门面、服务、provider、snapshot 或 signal 协作，不绕过 owner 操作私有状态。
- `prompts` 是无业务依赖的固定模型文案包；实际消费者只导入所属 owner 的文案。内容依赖不改变业务依赖方向，也不转移消息装配、协议、状态或失败处理职责。
- 每项持久事实只有一个 owner；运行状态、模型投影和持久内容分层，不复制状态、不建立平行日志、不保留语义不清的兼容别名。
- 项目持久配置通过 Infra 的配置设施加载与写入，具体字段和校验语义归所属 owner。Endpoint 提供结构化查询和修改协议，前端消费配置投影并维护编辑草稿。配置保存后的生效方式由消费者决定；影响 Agent 运行的配置通过既有 apply/reload 流程激活。完整链路见 [Infra 配置设计](docs/design/infra.md#统一配置链路)。
- 显式 PluginProfileExtension 贡献服务、段、动作、preparation/completion 和事件适配；PluginGeneration 持有代级 owner、来源与永久 close。只有具有仓库内真实消费者的 SPI 才加入协议，不构建动态发现平台。

### 模块职责

- `prompts`：按 owner 管理随代码维护的固定模型文案，只提供常量、不可变 tuple 和参数明确的纯文本函数；不读取配置或文件、不导入业务模块。Home 内容与 Action Catalog 可配置语义由原 owner 管理，不在此建立副本。
- `infra`：配置来源、JSON、文件、动态校验、时钟、HTTP、受控进程、标准 Markdown 引用语法及专用模型 typed 协议等无业务设施。ModelServices 持 generation 共享客户端，Home/Memory 各自拥有可重建向量索引；不拥有业务失败恢复或 Runtime bridge。
- `runtime`：运行位置、Trap/transfer、Signal、环境 envelope 和 Observation；不导入上层业务、不执行 Action 或访问业务存储。
- `llm`：统一消息/工具、模型选择、供应商适配、重试和输出解释。
- `kernel`：唯一 Turn/Cycle/Phase 骨架；action 负责 catalog、参数归一化、批次/timeout/hook 与模型用途绑定；context 负责段组合、控制意图和本轮事实；retrieval 组合有界候选、选择/排序与生命周期内分页，不拥有来源存储；jobs 负责 Turn-owned 监督。
- `plugins`：Session、Workspace、Home、Memory 等事实 owner 及 Reflection/Archive 协作。每个插件暴露单一组装门面，实际服务权限由情景授予。
- `plugins/execution`：真实 Workspace 上的 shell/script/process 能力；监督复用 kernel/jobs，进程控制复用 infra/process。
- `plugins/capabilities`：Web、资源、ACP subagent、MCP expand 等外围能力。可以持有 Agent 生命周期管理的 I/O 资源与派生目录，不另建调度器或与核心 owner 平行的持久事实。
- `environment`：输入适配、Workspace 文件监听和通用定时等待，通过注入端口协作；不解释 Reflection 业务策略。
- `agent`：SDK、根队列、世代装配、事件路由、服务 lease 和日协调；不复制内核。
- `gateway`：CLI、Console、Endpoint 和项目命令。PresentationService 独立管理项目共享展示配置与资产，保存不触发 Agent generation 激活。Endpoint 负责鉴权、协议映射及 Observation replay，不拥有业务状态、退出权或任意文件 API。

### 关键协作语义

- Phase1/Phase2 可修正协议失败是局部 PhaseFailure：在失败 Phase 结束当前 Cycle，反馈给下一完整 Cycle；不在 Phase 内重试协议，不以空 ActionBatch 继续 Phase3。
- owner 先提交事实，再发刷新 Signal；段 prepare/install 更新本轮投影。Session 记录走唯一必要 completion，close 不再次提交。
- 当前证据快照纯读取，不调用 seal_trace 或 end_turn，不对已结算 Action 子集重新编号。Session 解释引用映射，Kernel 不解释语义图。
- User/Home Reflection 默认加载受保护的 memory:current/latest；Memory Reflection 加载目标来源的 target/latest，latest 严格早于来源日，缺失时省略。
- 普通对话不取得持久 Memory、actual Home 或 Reflection 专属写权限。SessionOrganizeService 只注入 User；SDK SessionService 与 Reflection 保持只读，无外部 Session 编辑 HTTP 接口。
- 模型打开静态选择用所属 Inspect 的 `ref`，续页向具名读取动作仅传 `continuation`；Search 翻冻结结果也只传书签。增长流用 `job_id + cursor` 读新增输出，空读不是结束。SDK/Endpoint 的无状态资源分页不兑用 Turn 模型书签。
- MCP expand 的 inspect/search/call 共用同一目录：`mcp:` 列服务，服务 ref 列工具，工具 ref 指向完整定义或显式调用目标。词法 query 在真实工具定义上匹配；自然语言检索沿已登记 directory 与 select/rerank/filter 管道，超容量由父 Agent 缩小服务范围。MCP 支持 stdio 与 Streamable HTTP；ACP 显式连接后委派，空闲连接可跨 Turn 复用；Job 不跨 Turn，结束先停止 Job 再释放协议 session。
- 原生 watcher 只提供线索，Workspace owner 统一正式写入与外部变化，提交后发布事件；Context 在固定批次刷新。只监听活动 Workspace，来源故障停止并有限反馈，正式操作继续；不构建自动恢复状态机。日切/重载先停止并 join 来源，再切换绑定。

### 失败与控制流

- 三层失败严格区分：可修正局部结果、无法继续的模块边界异常、需要 Trap 改变运行位置的 Runtime 语义异常。
- 局部 Action/LLM/Phase 失败保留稳定有限原因和短反馈，不携带原始异常、traceback、敏感路径或大块正文。
- 取消复用所属生命周期。短 owner 操作完整 join 后才传播取消，长执行使用受控进程；必要 finish 失败影响结果，附属 close 诊断不能覆盖已提交主结果。
- Milestone 是少量可复用事实寄存器，可记录尝试、失败、阻塞、计算值、决定与来源，须明确状态，不能伪装成 todo 完成。

### 实现约束

- 动态边界尽早转换为明确类型；配置显式加载与传递，禁止导入时读取配置或创建隐式全局状态。
- 公共设施不私有化在业务模块；不建设万能 Gateway、任意文件 API、第二套 Loop/Action 状态机或无消费者抽象。
- 文档、代码与测试共同描述当前事实；旧设计和测试不作为保留重复实现、含糊边界或兼容层的理由。
- 架构语义应统一、接口简约、owner 清晰，支持插件替换与长期演进。先保证正常主线与结束边界，不为假设极端情况堆叠逐层防御、恢复链路或平行实现。
- 运行环境为个人使用的长期独立主机与远端前端；按受信主机假设设计，不为没有真实需求的企业级安全治理增加负担。

## 工作方式

- 设计和实现前，先结合本文档理解项目目标、现有架构意图、模块边界与历史取舍，从设计语义到细节实现自上而下梳清问题，避免边界模糊或重复建设。
- 在开展重要设计、架构调整、模块拆分或代码实现前，先与项目维护者充分讨论并呈现改动预览；未对齐目标与边界前不直接大规模动工。
- 若当前设想与既有目标存在冲突，或实现过程中发现实际代码、外部接口、新需求与既定规划不一致，应立即澄清冲突点、可选方案与影响，重新对齐后再推进，不用敷衍的临时补丁绕过问题。
- 分析与设计不被旧代码、改造工作量或旧测试兼容性绑架，始终面向架构合理、所有权清晰、干净一致的实现。

## 设计原则

- **面向当前目标演进**：旧设计、旧测试和旧调用方式仅用于理解历史意图，不作为保留含糊边界或兼容层的理由。若旧测试与当前清晰架构冲突，应同步更新或移除旧测试，必要时调整函数签名与对象结构，干净地清理历史遗留。
- **优先复用既有结构**：设计前先审视现有类型与模块边界，优先复用或调整已有结构；仅在现有抽象无法清晰表达新职责时才引入新类型、新方法或新文件，避免职责重叠的抽象。
- **保持全局一致性**：模块职责、对象关系、控制流、错误处理与状态模型必须能够相互印证，避免各自独立演化。通过统一的生命周期、owner 和类型化协议封装能力，先把正常主线的数据流与结束边界设计清楚，再处理有真实证据支撑的失败场景；避免重复状态机、平行实现、逐层防御校验或面向假设极端情况的迂回流程。简洁不等于删除必要所有权，也不等于恢复 CAS 等违背现有协作语义的约束。
- **净化模型可见语境**：模型语境只呈现有助于理解任务、选择行动和解释结果的语义。`schema_version`、`reconcile`、`revision`、`digest` 等内部机制由相应 owner 封装，仅在确有模型侧消费者时有界投影，不把存储或恢复细节转嫁为模型必须遵守的操作步骤。
- **公共能力归入基础设施**：JSON 边界、HTTP 客户端、序列化、通用校验、受控进程等基础能力统一放在通用基础设施模块，业务模块只保留领域语义，避免公共设施在局部模块中私有化复制。
- **立足真实功能与长期视角**：TinySoul 服务个人日常使用与智能体能力探索，不引入沉重的企业级治理或复杂降级链路；但轻量不等于短视，模块边界与能力模型须具备长期可维护性，不预留无真实消费者的空壳抽象，也不用阶段划分作为临时补丁的借口。文档与代码如实描述当前能力、边界与风险，不夸大设计价值。

## 代码风格

- 采用面向对象的代码组织方式，明确每个类的意图、职责边界与生命周期；优先聚焦正常主线与清晰架构，不为低概率极端情况堆砌局部防御分支或补丁逻辑。
- 模型可见反馈力求自然、精炼、可读，避免将复杂内部结构直接充当模型叙事，也不用防御性措辞堆砌提示。
- 需要装配的业务模块对上层（Loop/Context）只暴露单一组装门面（Engine/Builder 风格）；模块内部组件默认只服务于模块内部与对应测试。
- 类型标注尽量具体，将动态 `Any` 严格限制在接口边缘并尽早转换为明确结构；代码须通过 `ty` 类型检查，遇到类型告警时优先修正真实边界而非宽泛忽略。
- 错误处理、状态变更和副作用边界显式表达，不依赖隐式约定或字符串拼接；稳定标识符（失败类别、执行阶段、状态、模式等）使用 `StrEnum`，核心值对象使用 `frozen=True` 的 dataclass 并在 `__post_init__` 中校验不变量。
- 模块失败严格遵循三层语义，不得混用：
  1. **可反馈局部结果**：模型输出、action call 或 phase 执行已完成但不满足局部协议（如输出不符解释协议、参数不符 schema、hook 拒绝、action 执行失败或超时、phase 无法准备有效作用域），由模块自有结果类型承载简短模型反馈与有界诊断摘要，交由上层写入 Context；不得夹带完整消息栈、原始异常、traceback、大块正文或非 JSON 安全对象。
  2. **模块边界异常**：调用契约、配置解释、模型链耗尽、不可恢复供应商错误或内部不变量破坏导致当前局部流程无法继续。模块内部可使用私有异常表达，但不得直接抛出裸 `ValueError`、`TypeError` 等内置异常充当业务失败，也不得伪装成普通上下文反馈继续运行。
  3. **Runtime 语义异常**：需要通过 Trap 改变全局运行控制流的异常。跨出模块边界的不可继续失败在所属 owner 的 `runtime_bridge.py` 中结合模块内 `failures.py` 的稳定枚举显式映射为少量通用 Runtime 原因（启动失败、结束 Turn/Cycle/Agent 及已登记的全局恢复原因）；Infra 保持纯基础设施，不设 Runtime bridge，由调用方 owner 解释其失败。
- 跨 Runtime 边界的 failure payload 保持精简、稳定且 JSON 安全，至少包含全局标识 `kind`（`<module>.<failure_name>`）与 `module`，按需附带 `error_type`、配置 key、profile、资源句柄等有限摘要；原始异常链仅保留用于调试日志。
- Runtime 转移目标指向运行位置栈中的合法 frame，收敛为重试可重放 frame、结束目标 frame 或在 Turn 边界受限 SUSPEND；信号（Signal）只表达需业务模块消费的状态变更，观察事件（ObservationEvent）只作外部旁路输出，二者均不反向接管控制流。
- 允许为配置、校验、HTTP/API 客户端、序列化等基础需求引入轻量、边界清晰的外部依赖，不为局部小问题引入沉重框架。
- 测试聚焦稳定契约、可观察行为与真实风险，不固化可编辑文案、实现细节或历史残影。同一契约由所属 owner 完整覆盖一次，跨模块测试只验证协作边界与代表性路径；仅在顺序、精确值或文本本身属于机器协议时逐项断言，其余优先断言类型、结构、状态流转与失败分类。谨慎新增 `.py` 文件，先确认现有模块结构是否足以清晰承载。

### 模型可见固定文案

- 写入或修改自然语言前，先沿真实数据流确认它是否进入模型的 system/user 消息、TaskPrompt、ToolSpec、ActionResult/PhaseFailure/LLMTaskFailure 等模型可见结果。日志、Observation、SDK/Endpoint 响应、持久化文件、机器协议字段、Runtime 诊断和仅供内部校验的错误信息继续由原 owner 管理。
- 随代码维护的固定引导、输出约束、工具说明、局部反馈和稳定异常反馈，按业务 owner 放在 `tinysoul/prompts/<owner>.py` 或其 owner 子包中。消费者只导入所属 owner 的文案；不要建立跨 owner 的总字典、动态 registry、模板加载器或与 Home、Skill、Action Catalog 内容重复的副本。
- 固定段使用字符串常量、不可变 tuple 等静态值；含运行时值的文案使用参数明确的纯文本函数。函数只接收 owner 已校验的基础值，不读取配置、文件、服务或环境，不接收原始 Exception，也不决定消息 role、装配顺序、工具可见性、引用、预算或失败分类。
- 消费模块保留消息装配、工具协议、状态转换、异常分层和业务所有权。文案定义旁应注明实际消费者路径；调整文案时同步检查输出解析、结构化字段、动态数据和引用是否仍由消费者负责。
- Action Catalog、Home、Memory 和 Skill 中可配置或可编辑的语义继续留在各自 owner；不要因为文字会显示给模型，就把运行时配置、资源正文、引用、schema 名称、状态值或内部标识符提取到 `prompts`。
- 模型叙事从类型化事实正向投影：ActionResult 可提供独立的可读文字，结构化 payload 仍供 owner 使用；不从显示文本反向恢复事实。foldable Action 的实际返回内容与供回忆、持久化使用的精简事实分别表达，后者保留目标解释、引用和实际读取范围，不暗示可以恢复从未保存的正文。新增投影时检查下一次模型请求、Trace Inspect、Session 线性历史及折叠后的可读性。
- Inspect 在分页前由 owner 提供有解释的引用与可读正文；完整项优先，超长时只切正文并标明实际覆盖。同一页面选择生成机器页面、模型文字和精简读取事实；框架 JSON 的传输分片不作为模型阅读协议。引用说明也计入页面预算，不能在 metadata 中无界重复目录。
- core.ask 的 details 与 question 共同组成完整 text，options 与回答约束属于同一问题事实。专用卡片可分别展示说明和核心问题；模型 reply 投影须关联完整正文，用户输入事实只保存用户选择、comment 或自由回答。普通 answer 的 Markdown 不创建问答交互。
- 固定文案提取只调整自然语言的源码维护位置，不改变模型可见结果的来源、信息量、动态值或业务语义。Catalog 的当前配置、Action 的输入约束、执行结果和实际限制值仍由原 owner 读取、校验和装配；`prompts` 的纯文本函数只组合固定措辞与调用方已校验的基础值。
- 异常通过局部结果反馈给模型时，由业务 owner 在 Action 边界明确提供模型反馈、失败 reason、disposition 和结构化事实。已经整理为稳定业务反馈的异常文本可以进入模型结果，不以是否使用 `str(exc)` 作为判断标准；应优先使用明确的反馈/结果字段表达该契约。不得把未经整理的原始异常、traceback、敏感路径或大块供应商正文传给模型，动态诊断另存为结构化摘要。若反馈包含配置限制、输入约束、状态码、结果说明或执行语义，保留 owner 提供的动态值；不要把默认配置复制到 `prompts`。

## 文档规则

文档分为三类，目录职责如下：

- `docs/design/`
  - 存放整体或模块级设计思路。
  - 描述设计目标、模块职责、关键概念、边界和取舍。
  - 重要设计调整应即时同步到对应设计文档。
  - 可以使用稳定的核心类型名标识模块协议对象，但不罗列类型字段清单、方法清单或代码业务细节。
  - 必须与实际代码保持一致，不能描述尚未落地的能力为已实现能力。
  - 创建和编辑文档时，不使用带有“第一版”“短期”“折中”等倾向的表述；文档应直接描述当前设计边界和职责，而不是阶段性权宜说法。

- `docs/chat/`
  - 以时间戳笔记记录与项目维护者的讨论、原始灵感、阶段性想法和未定稿方案。文件名使用 `yyyymmdd 主题.md` 格式。
  - 可以保留较原始的思考过程，但需要标明时间和上下文。

- `docs/analysis/`
  - 以时间戳笔记记录对项目代码、架构和潜在问题的分析。文件名使用 `yyyymmdd 主题.md` 格式。
  - 分析项应标记状态，例如 `pending`、`in_progress`、`done` 或 `dropped`。
  - 已解决的问题应说明对应设计或实现位置。
  - 执行计划只有在计划条目、对应实现、文档同步和必要验证均已逐项核对完成后，才能标记为 `done`。完成时必须在文件名中加入 `-done-` 标记，并将文件移动至 `docs/analysis/done/`；尚未完成的执行计划保留在 `docs/analysis/`。

## 运行环境与验证

- 默认使用 uv 管理仓库 `.venv`，`.python-version` 选择 Python 3.13，`uv.lock` 固定各平台的依赖解析结果。新 checkout 安装 [uv](https://docs.astral.sh/uv/getting-started/installation/) 后，在仓库根目录执行：

```powershell
uv python install
uv sync --locked --extra dev
```

- 修改代码后的日常反馈使用 Fast 测试；声明任务完成前，必须运行并通过完整本地门禁：

```powershell
uv run --locked --extra dev python scripts/test.py --suite full
uv run --locked --extra dev ty check
```

跨平台标准入口为 `uv run --locked --extra dev python scripts/test.py`，默认 Fast；追加 `--suite full` 是完整本地门禁。PowerShell 的 `scripts/test.ps1 -Suite Fast/Full` 和 `scripts/typecheck.ps1` 固定仓库目录并调用相同 uv 环境，不从 PATH 选择 Python，不读取 `TINYSOUL_PYTHON`。直接 `uv run --locked --extra dev python -m pytest` 使用相同的 suite、隔离与报告规则。Fast 排除 `integration`、`packaging` 和 `external`；Full 包含全部非 external 测试。`--suite integration` / `--suite packaging` 分别选择本机集成或资源/安装验收；`--suite external` 选择真实 provider、公网或额外工具测试，仍需显式环境开关和凭据。若 PowerShell 禁止脚本执行，优先使用跨平台 uv 命令，也可使用 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\test.ps1`。

标准工作流为：先按修改模块运行聚焦路径，再运行默认 Fast；完成前运行 Full 和 typecheck。聚焦路径仍受 suite 筛选：检查 Agent 集成或资源验收时使用 `uv run --locked --extra dev python scripts/test.py --suite full tests/<模块>`，不能把零选中当作通过。`-k`、`--collect-only` 等 pytest 参数可直接使用。Python 入口始终使用当前解释器；在已激活项目 `.venv` 后可省略 uv 前缀。依赖声明变化后显式执行 `uv lock` 并审阅、提交锁文件；日常命令使用 `--locked`，不手改锁文件或提交个人路径。开发安装默认 editable，源码变化由新进程读取，正在运行的后端需重启。

运行准备和工件生命周期统一由 `tests/conftest.py` 管理。每次运行以 `.local-test/runs/<uuid>` 隔离临时文件、`TINYSOUL_INSTANCE_DIR` 和 pytest cache，固定 AnyIO 的 asyncio backend。本地 suite 清除宿主 `TINYSOUL_*` 覆盖；External 保留其显式开关和项目设置。成功清理运行目录，失败保留；`--keep-artifacts` 可保留成功工件。JUnit、耗时摘要及失败详情保存于 `.local-test/reports/<uuid>`，`latest-fast.json` / `latest-full.json` 指向最近摘要。所有产物都在 Git 忽略目录内，不在共享配置中写入个人解释器或临时路径。

若已通过独立复现确认仓库内测试目录受到宿主文件访问干扰，可用 `scripts/test.ps1 -ArtifactRoot <临时目录>` 指定工件根目录；相对路径按仓库根解析，仍使用独立 `runs/<uuid>`，成功只清理本次目录，失败保留工件。不得通过跳过用例、吞掉失败或放宽业务断言换取通过。跨进程测试应等待明确的完成信号，不能用文件刚创建或固定延时替代写入完成。

- 测试约定：
  - 测试按 `tests/<module>/test_<切面>.py` 组织，镜像模块结构；
  - 触网或调用真实供应商的测试默认 skip，需显式开启。
  - `integration` marker 表示完整 Agent、真实本机服务或进程的协作验证；轻量 owner 测试不因使用 tmp_path 就自动归为集成。
  - `packaging` marker 表示正式资源、项目初始化和 wheel 验收；`external` 表示真实 provider、公网或额外可执行工具，不进入 Fast/Full。
  - 通用规则使用测试自有配置和小 catalog；正式 assets 集中验证结构、引用和装配，不固化模型/provider 清单、可编辑文案和默认策略值。活的 Agent、Job 和可变 owner 不跨测试复用。
  - 源码风格与所有权守卫保留，使用 AST 表达代码约束并复用只读解析；不以源码子串扫描固化注释、文案或历史类名。

- 用户对接：每次产生修改后，清晰列出本轮改动的文件，并提供可直接用于 commit 的文本内容。
- 前后端协作：后端 agent 仅修改后端项目代码，不过多介入 `visualization/`；前端 agent 仅在 `visualization/` 目录下工作，不改动后端项目代码。后端能力统一通过 Endpoint 向前端暴露；后端调整涉及 Endpoint 接口变化时，需即时在 `docs/endpoint/` 中补充或更新协议文档供前端对接。前端在设计与实现过程中若遇到后端能力缺口，不因此阻塞当前工作，可先按合理接口假设推进，并通过 `visualization/docs/demand/` 向后端提出明确的能力需求。

## 推进与交付

执行计划记录范围、确认点、实际进展及证据；有含糊语义或与已确认目标的冲突时立即讨论。只在实现、设计文档和必要验证逐项核对后完成并归档，不能以轮次或测试数量推定功能完成。

每个阶段同步受影响的设计与 Endpoint 协议；历史迁移记录保留在归档计划，不再添加覆盖正文的过渡条款。长期目标是构建可用、可维护的泛用智能体，并通过 Home 与 Memory 支持持续稳定运行的个性化助手。

## 工作经验

- 从 TOML、JSON、环境变量或外部 API 进入项目的数据属于动态边界。应在入口处尽早校验并转换为项目内部的明确类型，避免让 `dict[str, Any]`、未知泛型或宽泛 `object` 在内部逻辑中扩散。
- 面对 `ty` 关于泛型不变性或类型收窄的报错时，应优先检查真实类型边界是否清楚。必要的 `cast` 应局限在已经经过运行时判断或校验的位置，并配合明确的转换函数使用。
- 不要把 `Mapping[object, object]` 当作“可接受任意映射”的通用入口。若内部需要字符串键配置，应直接表达为字符串键映射，并在动态数据入口做字符串键校验。
- 全新代码同样会滋生兼容 alias、空壳类型、未消费字段与参数这类死抽象；review 时应把死抽象作为专项检查项，而不是只检查错误处理与类型。
- 编码中容易按习惯抛出裸 `ValueError` 等内置异常而绕过三层失败语义。新增或修改 raise/except 时，应显式对照三层语义归类；review 时把裸内置异常和过宽的 `except Exception` 作为检查项。
