# LLM 设计

内部 `protocol/` 保存消息、工具、模型、请求及响应契约；`config/` 解释 TOML；`adapter/` 持有 API 模式规则和供应商映射；`execution/` 维护模型注册、任务运行与模型链现态。内部协议不创建客户端，LLMTaskRunner 是唯一调用与重试协调者。

## 定位

LLM 模块负责把 TinySoul 内部的模型调用请求转换为具体供应商 API 调用，并把模型输出转换为可解释的统一结果。

Task、模型链和供应商调用统一为原生异步。Task 的取消边界覆盖供应商 I/O、provider 重试、provider 切换和 model 切换等待；退出前取消并等待活动调用收尾，重复取消不打断供应商 finalizer。供应商适配层保持自己的错误分类，取消与既有 Runtime 控制异常不转换为可反馈模型失败。

Registry 显式拥有注册的 adapter 生命周期，按逆序关闭并返回有限 cleanup diagnostics；adapter 只关闭自己创建的 SDK 父客户端，外部注入的子 client 默认借用。Generation 负责等待 LLM 服务关闭，部分装配失败也回收已创建资源；客户端不在每次 invoke 时重建，也不交给事件循环关闭后的垃圾回收。

LLM 模块不负责从语境、状态、记忆或工作区中构造提示词。上层模块负责维护和选择语境内容，并把最终要调用模型的消息栈交给 LLM 模块。

LLM 模块可以表达 TinySoul 自己的模型侧工具语义，并负责将其映射到不同供应商的工具调用协议；工具调用结果如何被解释、提交、执行或写入语境，仍由上层模块负责。

## 边界

SDK 出站连接消费 Infra 显式解析的网络配置：根设置 → provider → API endpoint，各层可继承、直连或完整覆盖。四类 API mode 以及独立 Anthropic 模型能力查询使用同一连接语义与公共 TinySoul User-Agent；模型和任务不另设网络配置。能力查询使用当前保存配置，生成客户端随 generation 装配和关闭。Google 生成与缓存资源请求共用所拥有的异步客户端，其公开请求 hook 保留显式 TinySoul 身份，避免 SDK 前置自身标签遮蔽身份。

`provider.cache_key_header` 把已有 `PromptCache.key` 映射为当前请求的 HTTP header。它是 provider 的传输选项，不是新的内部 session 协议或 model adapter option。有 key 才发送，不依赖模型是否启用提示缓存；同一 Turn 已有 key 自然贯穿主调用、辅助调用与重试。动态头逐请求构造，不改共享客户端；与同名静态 headers/header_refs 的冲突按大小写无关方式校验。Google explicit cache 创建也接收此头，但它不改变缓存内容身份。头只提示路由，不保证命中或保存会话。

OpenCode Go 复用现有四类 API mode；模板只定义四个 endpoint、`x-opencode-session` 的 key 映射及模型 binding，不新增 provider 专属 adapter。Grok family 使用通用 Responses 与 encrypted replay；已有 DeepSeek、GPT、Claude、Gemini 保持各自模型配置。standard 默认关闭 OpenCode，development 默认启用并继承根代理；凭据与实际网络路径由项目配置决定。

模型定义统一来自项目 TOML；前端新增的模型与模板模型使用同一配置解析和注册入口。family 是模型的显示分组，也是创建模型时组织文件的依据；文件名不决定 Adapter、Provider 或可用性。新 family 与首个模型共同保存，后续模型复用该组实际来源；没有 family 的模型显示为未分组，不需要专用的 ungrouped 文件。既有模型的字段编辑和重命名保留来源，调整 family 不自动搬迁文件。

逻辑模型以稳定 ID 被任务链引用，版本和远端名称由当前 TOML 中的 Provider binding 定义。`family`、`collapsed`、单行定位说明 `summary` 和家族内排序权重 `order` 是模型目录的展示元数据。权重从小到大，未指定的排在其后，同权重按 ID 排列。`ProviderRequest.model` 仍持有完整模型定义，但这些字段不进入消息和供应商请求体，不决定容量、模型可用性、重试顺序或运行方案匹配。前端候选列表的筛选与排序不改变已配置的链。

运行方案由配置 owner 保存任务链、路由和可选预算，引用稳定模型 ID。创建和重新保存读取当前配置文件；比较与应用只处理方案声明项。任务按完整 profile 恢复、Action binding 按 consumer 恢复，检索及预算按声明字段覆盖，后来新增的条目保留。应用沿同一配置校验、文件提交和 Generation 加载机制完成；文件与运行态的差异由全局配置状态呈现，不另设方案运行态或版本快照。

推理强度是调用策略，不是路由优先级。一个 `TaskSpec` 可按链内模型 ID 绑定基准强度；未绑定的模型沿用自己的默认值。标准 runner 另持本代可调任务的临时覆盖，不写文件、不重建连接，也不改变方案匹配。候选按模型声明顺序逐档代入完整 adapter/variant 校验，包括条件规则对其它已选参数的限制。未指定强度表示沿用远端默认，不等同于实际档位字符串 `none`。

逻辑 Task 开始时固定全部候选模型的有效强度和来源（临时覆盖 → 任务基准 → 模型默认）。重试、模型/供应商切换、必选工具补齐都使用这次快照；下一 Task 才读取新值。同一 profile 的 User、Reflection 和 Action 调用共享本代控制。adapter 收到本次有效的模型视图，注册表模型不被改写。有明确强度的 provider attempt 在 `llm.provider.started` 中投影 `reasoning_effort` 和 `reasoning_effort_source`（`runtime_override`、`task` 或 `model`）；这是请求参数，不表示供应商实际消耗或计费。

供应商、模型、任务调用和模型链应分开理解。

供应商表达外部 API 的接入方式，包括认证、端点、请求格式、参数差异、错误分类和响应归一化。供应商不决定某个业务任务应该使用哪个模型。

模型表达可被调用的具体模型、标称上下文窗口及其能力。标称窗口按模型规格以 token 为单位显式配置；实际请求的有效窗口还受全局运行上限约束，不能反向改写模型规格。模型能力仍保持抽象但真实，例如文本输入、图像输入、JSON 对象输出、推理输出和提示缓存支持。上层选择模型时应面向模型规格与能力，而不是直接面向供应商。

任务调用表达一次模型请求。它接收上层已经构造好的消息栈、回答格式、工具作用域、调用参数和可选缓存意图，完成能力校验、模型选择、调用执行、重试切换和输出解释。

LLM 模块可以向上层暴露某个任务当前优先模型的能力和上下文窗口视图。该视图用于帮助上层决定是否构造图像内容、远程图片 URL 或其他能力相关输入。它表示下一次调用会优先尝试的模型，不承诺异常切换后的最终使用模型。

任务配置表达不同任务用途对应的调用设置、调用参数、候选模型顺序，以及失败后的重试和切换策略。一次调用先在当前模型内按 Provider Chain 恢复，再沿 Model Chain 切换模型。

模型侧工具表达一次 LLM Task 可以提供给模型的工具定义、工具作用域、工具选择约束、模型返回的工具调用意图，以及需要回放给模型的工具结果。模型侧工具属于模型输入输出协议，不等同于 TinySoul 的行动执行。Control Tool 的业务含义由 Loop、Context 或 WorkingContext 等上层模块解释；Action Tool 的业务含义由 Action 模块解释。

## 消息栈

LLM 层保留 provider-neutral MessageStack，不解释业务 owner。MessageOrigin 与 resolved_references 由 Context Composer/TaskPrompt 生成并原样进入 model observation，只定位真实消息和资源，不改变供应商请求。

TinySoul 内部使用自己的消息栈表达模型输入，而不是直接使用某个供应商的报文格式。

消息栈由有序消息组成。TinySoul 通用消息使用语义消息类型表达模型输入历史，包括系统消息、用户消息、助手消息和工具结果消息。系统消息、用户消息和助手消息表达常规对话内容；工具结果消息表达模型侧工具调用完成后的结果回放。供应商协议中的 role 只是适配层映射结果，不作为 TinySoul 内部消息模型的核心分类。语境分类应通过额外的来源或范围信息表达。

每条消息可以包含多个片段。LLM 模块表达文本和图像输入。纯文本调用只是只有一个文本片段的普通消息，不需要单独设计另一套简化结构。

消息内容可以包含由上层构造的结构化 JSON 内容。结构化内容在 TinySoul 内部保留为 JSON 语义，进入供应商请求前先渲染为模型可见文本。文本内容与结构化 JSON 内容可以合并为普通文本输入，JSON 以可读代码块呈现；包含图像内容时，再由供应商适配层映射为对应接口接受的多模态内容。这样上层动作层可以把动作结果、观察信息和结构化上下文交给 LLM 模块，而不需要手写 JSON 字符串。

助手历史消息可以携带有限推理摘要和模型侧工具调用记录。签名、加密推理和 thought signature 只存在 adapter-owned NativeReplay，不进入通用可见回答。工具调用记录表达模型曾经生成的工具调用意图，它属于助手消息的附带项。支持 Chat 形态推理回放的供应商可以把推理内容映射为对应的历史推理字段；不支持这种回放语义的供应商不应把它伪装成普通回答内容。

TinySoul 不把供应商原生工具调用结构作为通用消息语义。TinySoul 可以在 LLM 模块中定义自己的模型侧工具消息，用于表达工具调用意图和工具结果回放；供应商原生 `tool_calls`、`tool_call_id`、`tool` role 或 Responses `function_call` 只由适配层映射。工具调用记录保存在助手消息中；工具结果以独立的工具结果消息进入 MessageStack。工具、技能或外部动作的业务选择与执行属于上层模块，LLM 模块只返回归一化后的工具调用结构，不直接执行工具，也不修改语境。

TinySoul 标准图像输入是已经由上层准备好的图像字节和 MIME 类型。路径读取、文件缓存、权限和生命周期由上层模块负责。供应商适配层把标准图像输入转换为对应接口可接受的图像内容。

远程图片 URL 不是标准图像输入，而是模型额外能力。只有明确具备远程图片 URL 能力的模型，才应接收远程图片引用。这样上层可以区分“发送本地已读取图像内容”和“要求供应商访问远程资源”两种不同语义。

LLM 模块不接收文件附件。文件、PDF、网页、代码文件或其他资料应由上层工具或语境模块先读取、抽取、摘要或压缩，再以普通文本或图像形式进入消息栈。这样调用方不会混淆“原生文件理解”和“文件抽取为文本”两种完全不同的处理路径。

常规消息不承载语境来源、缓存范围或附件类别。来源追踪、预算裁剪和提示词组装属于上层语境模块；LLM 模块只接收已经组装完成、可直接发送给模型的消息栈。工具结果消息只表达工具调用结果回放，不表达工具如何执行，也不承担 Action Result 的业务存储职责。工具结果消息只承载状态、短文本或结构化摘要；图片、视频、文件和长内容等资源应由上层保存为工作区或其他资源句柄，并在后续 LLM Task 前重新构造为普通文本或多模态消息输入。

## 模型侧工具

模型侧工具用于约束模型生成结构化调用意图。工具定义包含工具名称、描述、输入结构、工具类别和可选供应商映射提示。工具类别至少区分 Control Tool 和 Action Tool。工具作用域表达本次调用提供给模型的工具集合和选择约束；选择约束可以限制可用工具名称，也可以要求模型返回的工具调用中包含某一个工具。强制工具选择必须与要求工具调用的工具使用策略同时出现。这里的强制工具选择是 TinySoul 的任务结果解释语义，表示返回结果中必须包含该工具调用，不表示只能调用该工具，也不要求供应商原生协议必须支持同名的强制工具选择参数。模型返回的工具调用是助手消息的结构化附带项；工具执行完成后，上层模块可以将结果构造为工具结果消息，拼接回 MessageStack。

`ToolSpec.parameters` 是供应商中立的声明，也是模型请求 Observation 所记录的内容。发送规则按协议而非品牌决定：普通 Anthropic Messages 只把已知的封闭根对象互斥形式改写成参数组合说明，保留公共类型树、嵌套联合与开放的参数对象。模型仍可能提出混传参数；Action 归一化按原规范拒绝。回放前缀指纹使用实际发送的声明，不以规范请求代替 HTTP 报文。

Responses 对未指定 `strict` 的函数明确发送 `false`；Chat 保持省略语义，两者普通模式均保留原 Schema。显式 `strict:true` 不能因兼容而失效：已知不能保持语义时在发送前报配置错误。例如不能把严格的根互斥展平成可混用字段；原生 OpenAI 严格函数的嵌套互斥联合仅在各分支 JSON 类型不重叠时可等价写为 `anyOf`。适配器不承担通用 Schema 等价判定，也不因笼统的 400 自动重发。

Control Tool 是框架内部控制工具，主要用于 Phase1。它用于表达更新 WorkingContext、更新 BackgroundContext、选择 Phase2 行动等控制意图。Control Tool Call 不直接修改状态，而是在 Phase1 中被汇聚、校验、归一化，并转化为内部操作信号，由对应上层模块消费。

Action Tool 是智能体行动工具，主要用于 Phase2。Phase2 只暴露 Phase1 已选择 domain 内的 Action Tools，并结合 action 工具结构、补充语义和自动注入的 domain skill 生成行动参数。Action Tool Call 被归一化为 ActionCall，之后由 Phase3 装配和执行。

Loop 选择的 Phase1/Phase2 task profile 使用 `answer_format=NONE` 与 `ToolUse.REQUIRED`：阶段完成以结构化 Control/Action Tool Call 为准，不要求自由文本 answer。Provider 同时返回的 `raw_response.answer_text` 或 reasoning 可以保留在 trace 中，供观察和诊断使用，但不能替代工具调用、改变阶段边界或宣布 Turn 完成。

LLM 模块只负责模型侧工具定义、工具调用和工具结果在 TinySoul 内部结构与供应商协议之间的映射。供应商工具调用标识只在适配层用于相关性映射，TinySoul 内部应使用自己的调用标识，避免 Context、Action 或 Loop 依赖供应商私有标识。工具调用可以作为任务结果的一等输出，而不是把工具调用伪装成普通 JSON 对象。

工具名称同样以 TinySoul 内部稳定 identity 为准，保留 Action Catalog 使用的 dotted namespace，不受供应商 function name 字符集或长度约束反向塑形。各供应商适配器通过共享 `ProviderToolNameMap` 为每次请求从当前可见工具、assistant tool-call 历史和 tool-result 历史建立无碰撞名称表：已经满足公共安全子集的名称保持不变，其余名称映射为最长 64 字符的可读临时别名。工具定义、历史调用和需要名称的结果回放共用同一张表，供应商响应在构造 `ToolCallRecord` 前解码回 TinySoul identity；无法在本次映射中识别的响应名称保持原值，继续由任务解释层按 ToolScope 形成局部失败，而不猜测映射。provider 临时别名不得进入 ToolScope、ActionCall、Context 或 trace。

MessageStack 可以在 Phase3 action-internal LLM task 构造时包含当前 Phase2 decision 的 assistant tool call，而对应 ActionResult 只有外层 action 执行完成后才会产生；调用与结果之间也可能插入已接受输入或环境消息。这些均为真实的 TinySoul trace 状态。供应商适配器通过共享 `tool_replay_plan` 按有序 assistant turn 原子判断 provider-native replay：只有同一 AssistantMessage 的全部 tool calls 都在其后的连续 ToolResultMessage 中以唯一 call_id 和匹配 tool_name 完成时，才原生回放整个 call/result 集合。

无法原生回放的调用意图与真实结果仍按原 MessageStack 顺序进入模型：助手消息保留已有正文，并以可读文本表达请求的工具名、内部 call_id 与参数；结果以普通 user context 保留工具名、call_id、状态及全部文本/JSON 内容。缺少结果不补造执行反馈，名称或 ID 不匹配不强行配对，不挪动输入/事件以拼出原生交换。当 `tool_use=disabled` 时，同样使用该普通上下文投影，任何 provider-native tool call/result 均不发送；被抑制工具交换的 provider-native reasoning 仍不回放，也不伪装成正文。固定包装文案由 `prompts/llm.py` 管理，适配层不解释 Action 的业务状态或持久化策略。

支持原生工具调用的供应商可以由适配层映射到对应协议。若某个任务不使用供应商原生工具调用，也可以由上层把工具意图设计为普通 JSON 对象回答；这属于任务语义设计，而不是 LLM 模块的模型侧工具主链路。不同供应商之间切换时，应以 TinySoul 内部工具调用结构作为规范历史，供应商原生工具历史只存在于适配层映射过程。

必选工具不是排他选择。首步保留全部可见工具，对支持的 OpenAI 路径允许并行；只有一个可见必选工具时才按适配器策略具名锁定。若首步已完成、答案有效、工具均在作用域内，唯一缺项是必选工具，同一任务以未执行的助手意图为上下文，只暴露缺项再请求一次。各步骤独立检查容量并复用原有路由与取消边界。合并的是解释后的调用序列，跨响应 ID 冲突在逻辑序列中消解；原始响应、推理和用量始终归各自的 attempt。两步成功时任务保留首步解释答案和最后一个真实响应，并不伪造合并的供应商响应。协议失败不触发第三步。

## 调用设置与任务结果

输出解释的局部反馈和 provider 工具结果的自然语言包装由 `prompts/llm.py` 管理。解释器、结果类型、provider 角色映射与重试策略留在 LLM；内容包不导入上层提示或决定恢复流程，见[固定模型文案设计](prompts.md)。

调用设置应区分回答格式和工具使用策略。

回答格式表达任务是否需要助手回答，以及回答应按纯文本还是 JSON 对象解释。工具使用策略表达本次调用是否禁用工具、允许工具调用，或要求模型至少生成一次工具调用。二者不是互斥关系：同一次任务结果可以同时包含助手回答和工具调用，也可以只包含回答或只包含工具调用。

供应商适配层先把模型调用结果归一化为统一模型响应。统一模型响应保留模型可见回答、模型侧工具调用、可选推理信息、用量、元数据、供应商原始响应信息和 provider-neutral `stop_reason`，但不表达某个任务如何解释这些内容。`stop_reason` 稳定区分正常完成、工具调用、输出上限、内容过滤、其它未完成与未知状态；供应商私有 finish/status 字符串只在适配层解释。

供应商响应解析应区分“模型输出不满足任务协议”和“供应商响应结构无法解释”。例如模型没有按任务要求返回必需工具调用，属于任务解释失败，可以形成局部 `TaskResult` 反馈；但供应商响应已经声明存在 function/tool call，却缺少工具名、调用 id、函数参数结构或出现 TinySoul 当前不支持的工具调用类型，则属于 provider 响应归一化失败，应以 `ProviderError(PARSE)` 表达，并由模型链切换与 Runtime bridge 按 provider 失败路径处理。

任务层再依据回答格式和工具使用策略解释统一模型响应。供应商原生 tool call 不携带 TinySoul 的 Control/Action 所有权；`ResponseInterpreter` 必须按本次可见 `ToolScope` 的同名 `ToolSpec.kind` 回填分类，并拒绝供应商或测试输入中与 scope 冲突的 kind。这样 Phase1/Phase2 的真实供应商响应与内存 FakeLLM 使用同一分类边界。任务结果同时保留统一模型响应、解释后的助手回答和解释后的工具调用，使调用方可以区分“模型返回了什么”和“该任务从返回中解释出了什么”。调用方应以任务结果中的助手回答和工具调用作为业务主入口，统一模型响应主要用于调试、追踪、重放和供应商差异分析。

任务结果需要表达成功和失败两种完成态。成功结果提供解释后的回答和工具调用；失败结果表示模型调用本身已经返回，但这次输出无法满足任务解释协议。`TaskFailure` 使用 LLM-owned `reason`、`scope` 和可选 `constraint` 表达稳定恢复事实，并以 `model_feedback` 提供简短错误反馈；`frame_data` 只承载有界诊断，不作为调用方解释 reason/scope 的协议。面向模型的反馈只描述本轮输出为什么不满足要求，不携带完整消息栈；完整消息栈仍由上层语境模块按当前状态重新构造。

任务失败结果属于 LLM 模块的局部结果，不表示运行时控制流必须改变。典型场景包括模型返回内容无法按任务要求解释、未返回必需工具调用、返回了不在工具作用域内的工具调用、JSON 对象回答无法解析，或 provider 明确声明本次生成因输出上限、内容过滤或其它未完成状态而停止。停止原因在回答解释前检查，因此截断的 JSON 或文本不能被误当作完整业务输出。调用方可以把稳定失败事实映射到自己的局部恢复协议，但 LLM 模块不自动重试一次已经成功返回却不满足输出协议的响应。

LLM 模块需要改变运行控制流的失败应通过 Runtime bridge 进入 Trap，而不是伪装成任务失败结果。典型场景包括模型链耗尽、供应商不可恢复失败、任务调用契约错误、配置错误和模块内部错误。进入 Runtime bridge 的 payload 只携带模块名、稳定失败类型和必要摘要；原始异常链只用于日志和调试，不成为上下文或 payload 协议。

因此 LLM 模块的失败边界分为两层：任务解释层的局部失败返回给调用方处理，模块边界层的不可继续失败映射为 Runtime 语义异常。两者都可以携带面向模型或框架的摘要，但只有 Runtime 语义异常会改变 Turn、Cycle 或 Agent 的运行控制流。

LLM 模块内部领域对象和注册表不使用裸 `ValueError`、`TypeError` 或 `KeyError` 表达模块语义失败。调用契约问题统一使用 `LLMContractError`，注册表重复注册等内部不变量破坏使用 `LLMInvariantError`；配置和 provider 动态边界再分别转换为 `ConfigError` 或 `ProviderError`。`CallSettings`、`TaskCall`、`ModelChain`、`TaskSpec`、`ProviderRequest` 和 `PromptCache` 等核心请求对象在直接构造时校验类型、非空标识、正数限制、模型链唯一性与 JSON 安全性，使绕过配置 parser 的调用路径仍满足同一领域不变量。

LLM 领域对象自身也承担基础不变量校验。消息片段、消息栈、模型规格、供应商规格、工具定义、工具调用记录和任务结果等稳定对象，在直接构造时应拒绝空标识、错误成员类型和非 JSON 安全载荷，并以 `LLMContractError` 表达调用契约问题。配置解析器仍是配置动态边界，配置输入导致的领域对象契约错误应在 parser 边界转换为 `ConfigError`。

调用方按任务语义选择 TEXT 或 JSON_OBJECT。TEXT 保留生成正文，适用于 core.answer 等自然语言或工件生成；正文可以包含用户要求的 Markdown、代码或 JSON，LLM 不再解释其中的业务包装。JSON_OBJECT 适用于需要对象结果的任务，如 core.reason；解析成功只表示结果是对象，业务字段仍由调用方校验。

JSON 对象任务在供应商支持原生 JSON 输出时使用原生参数；不支持或能力未确认时，可以通过提示约束和本地解析完成兼容。本地解析只规范化完整包裹响应的 Markdown JSON fence，之后直接交给标准库 `json.loads`；不扫描花括号、不从 prose 中猜测对象起点，也不忽略 JSON 后的额外文本。解析失败给出简短原因和位置，属于一次 LLM Task 的局部失败，不触发模型链切换。TEXT 与 JSON_OBJECT 都先检查生成完成状态，截断、过滤或未完成响应不进入成功结果。

模型侧工具调用是另一种结构化输出形态，适用于需要模型在有限工具集合中生成调用意图的任务。调用方模块应依据任务语义决定是否启用模型侧工具；无论使用 JSON 对象回答还是工具调用，业务字段和调用参数都需要在模块边界继续校验。

能力声明描述通过当前 adapter 可依赖的能力，不是供应商参数组合的通行证。`json_object_output` 不承诺严格 JSON Schema：JSON 对象可经原生格式参数，亦可经提示与本地解释取得。`tool_calling` 不保证所有工具声明、强制选择与原生 JSON 能任意组合。`reasoning_output` 不等于强度可调或每次都有签名；档位由实际 adapter 选项校验。`prompt_cache` 不保证每次命中，未声明可配置缓存也不排除服务端隐式命中。除非任务明确要求，否则不把这些增强项当成硬门槛。

JSON Schema 不属于当前核心回答格式。严格 schema 支持涉及供应商能力差异、参数映射和 schema 子集限制，不应混入 JSON 对象回答格式。

## 多模态

多模态能力以模型能力为准，而不是以供应商整体能力为准。

图像输入在调用前校验。默认 ImagePart、明确 required_capabilities 和远程 URL 保持硬约束。只有明确标为可选的内嵌视觉语境允许文本回退：同一路由链优先视觉候选，再在文本候选的请求副本中标注像素不可见。原消息、工具和来源不改写，容量、取消和失败分类不变。Observation 取实际请求，收到响应与发送过图片是不同事实。

图片顺序说明作为普通可读文字发送，内部保留其所指的消息内位置。纯文本回退同时移除这条说明和像素，保留原始叙事与引用，每组只补一次不可见提示。适配器不解释文件名或图片身份。

一次调用的硬能力约束来自三处：任务配置中的必备能力、单次调用追加的必备能力，以及消息结构自然推导出的能力。能力本身只描述模型具备什么；某个能力是否成为硬约束，由调用设置和消息内容共同决定。

预装 Phase1/Phase2 profile 把 `text_input` 与 `tool_calling` 作为每个候选（包括备用模型）的必备能力，默认 `answer_format=none`、`tool_use=required`，与 Phase 调用一致。图片字节与远程 URL 仍按实际消息分别检查，不是所有 Phase 的固定要求。`llm-action` 默认无工具，由具体 Action 选择正文格式。自定义 profile 不靠命名推断设置。

模型链执行时会基于当前调用的硬能力约束筛选尝试对象。若当前模型缺少单次调用所需能力，例如图像输入、远程图片 URL 或工具调用能力，runner 不会向供应商发起请求，而是沿模型链继续尝试后续模型；只有模型链中所有候选都无法满足能力或调用失败时，才按模型链耗尽进入 Runtime 语义陷入。上层仍可以通过当前优先模型能力视图决定是否构造特定输入，但单次调用能力校验负责兜底保护。

文本化附件和普通提示文本在模型接口层都属于文本输入。若调用方需要保留来源差异，应在上层语境或追踪结构中记录，不放入 LLM 消息模型。

## 模型上下文窗口

每个已配置模型必须声明正整数 `context_window_tokens`。LLM 在每次候选模型调用前，以完整 MessageStack、可见工具 schema、选择约束、reasoning/tool replay、图片、请求结构开销和有效 `max_output_tokens` 预留估算窗口占用。当前 provider-neutral estimator 按约 3.5 个 ASCII 字符或 1 个非 ASCII 字符估算一个 token，再计 JSON 结构、消息包装、工具及图片；这是确定性估算而非 tokenizer 或硬上界；供应商明确返回 context-limit 错误时，适配层以 `ProviderErrorKind.CONTEXT_LIMIT` 进入同一容量失败路径，作为本地估算的权威兜底。三类主循环 Task 的默认生成额度为 32768 tokens；它与文件写入字符上限分别由 LLM 与资源 owner 管理。

`max_output_tokens` 始终是本次 provider 生成的 token 上限，同时参与上下文窗口输出预留；它不是 ActionResult、TurnTrace 或 Session 的字符预算。具体调用方可以显式覆盖 task profile 的该值，例如完整文档或脚本生成使用动作级 generation budget。生成成功后的业务工件大小、ActionResult 投影和 Context trace 生命周期分别由拥有该工件的 action/capability、Action Catalog 和 Context 负责，不能共用一个 `max_output_tokens` 假装表达三种边界。

Context 配置的可选正整数 `max_window_tokens` 是统一运行窗口上限。Agent 显式传给共享 LLM runner，由 ModelContextPolicy 对每次候选模型计算 `effective_window_tokens = min(模型标称窗口, 全局上限)`；未设置时使用模型标称窗口。User、Reflection 和 Action 内部共用 runner 的 LLM Task 遵循同一策略；Embedding/决策模型不属于这个预算。

Context 配置的 `compression_trigger_ratio` 是硬运行水位。占用严格超过 `effective_window_tokens * compression_trigger_ratio` 时不调用 provider；占用恰好等于水位仍允许调用。容量 payload 保留有效窗口、message/non-message/output 分项、参与段身份和 provider 是否实际拒绝请求，供 Runtime 压力恢复按同一个有效窗口及 `compression_target_ratio` 计算消息 token 缺口。切换候选模型时重新计算窗口；供应商 context-limit 进入同一路径。模型能力查询仍返回标称窗口，不伪装成当前运行预算。

## 推理输出

部分模型会返回推理或思考内容。LLM 模块应在统一响应中保留这类信息，但不应把它作为默认业务结果。

推理内容主要用于调试、日志、分析和上层构造后续上下文。TinySoul 将推理内容理解为与助手消息相关的推理轨迹：它可以是文本形式的推理内容，也可以是供应商返回的结构化推理项，还可以包含给人或框架观察的摘要。调用方应以正式回答和工具调用作为业务判断依据，不应把推理摘要当作正式输出。

模型可以在额外选项中声明推理轨迹保留方式。该声明表达 TinySoul 对历史推理内容的上层保留意图，例如不保留、保留文本推理内容，或保留供应商返回的加密/签名状态。具体供应商是否支持、如何映射和何时传回，由供应商适配层按各自协议处理。

`Reasoning.summary` 是可读的有限摘要，`native_replay` 是带来源的原生状态。`NativeReplayMode` 同时是 model adapter option 和响应状态的 mode：`content` 表示 OpenAI-compatible Chat 的 reasoning_content，`encrypted` 表示 Responses 的 encrypted reasoning，`signed` 表示 Anthropic thinking block 或 Google thought signature，`none` 只作为配置中的关闭值，不会构造空回放。NativeReplay 保存 mode、api_mode、adapter/variant、provider、远端模型以及有序 JSON items；Responses 保存 output items，Anthropic 保存 content blocks，Google 保存 model parts，专用 Chat adapter 保存实际需要回放的 provider-native reasoning payload。回放要求来源、路由、对应助手消息和内容指纹一致；路由切换、消息改写或工具交换不完整时，适配器回退到普通 TinySoul 消息/工具事实投影，不发送失配的原生状态。请求内工具别名也必须匹配，不能重复追加同一条工具调用。

配置使用 `adapter_options.native_replay` 选择适配器实际支持的 mode，响应只在确实捕获到可回放状态时附着 NativeReplay。四类模式共用 `none`、`content`、`encrypted`、`signed` 这组枚举：OpenAI Chat/专用 Chat adapter 使用 `content`，Responses 使用 `encrypted`，Anthropic thinking block 与 Google thought signature 使用 `signed`。Anthropic/Google 默认不保留原生状态，模型需要多轮工具回放时显式选择 `signed`；选择 `none` 时适配器退回普通 TinySoul 文本/工具事实，不伪造不完整原生续接。配置策略和响应数据使用同一枚举，但职责仍分层：配置决定是否保留，NativeReplay 保存实际状态。状态附着于已有 AssistantMessage/Trace；Kernel 只运输，不解释供应商字段。容量统计包含原生状态，可读 Observation 只给出摘要及“可回放/来源”状态，不暴露不透明正文、signature 或原始 provider payload。

## 提示缓存

提示缓存表达为一次请求的可选路由提示与累计前缀边界。OpenAI/Anthropic 的服务端管理缓存；Google 显式缓存的资源索引由 adapter 持有，远端 TTL 负责回收。

缓存 key 是可选提示，不是 Context 指纹，也不保证命中。Task 可以提供缓存意图供支持的模型使用；模型自身显式配置缓存选项时必须声明对应 capability，防止控件可编辑却没有消费者。

缓存范围由上层语境模块决定。角色只用于供应商对话结构，LLM 模块不在消息内维护缓存范围。

## 重试与切换

任务可以配置候选模型顺序、Provider 重试次数和 Provider/Model 切换等待时间。失败恢复的顺序是同一 Provider 重试、切换当前 Model 的 Provider、切换 Model，再按完整 Model Chain cycle 重试。

任务配置描述任务用途、调用设置、调用参数、候选模型顺序和异常恢复策略；异常恢复逻辑负责根据策略执行重试、等待、切换和链路状态更新；任务调用本身只负责单次模型请求的能力校验、供应商调用和输出解释。三者应保持分离，避免一次调用流程被异常恢复细节淹没。

模型链采用显式异常分类后的顺序尝试策略。Task 配置保留完整候选顺序；每次 Task 开始前，Runner 根据当前不可变 Provider Registry 投影可路由模型，跳过没有已装配 Provider Adapter 的模型。被跳过的模型没有发生调用，不产生伪造尝试，也不消耗切换等待。一次调用从有效链的当前起点开始向后尝试：暂时性 ProviderError 先在同一 Provider 按 `max_retries_per_provider` 重试，仍失败时切换当前 Model 的下一个 Provider；Provider Chain 耗尽后，暂时性失败允许进入后续完整 Model Chain cycle，确定性 Provider 失败则切换下一个 Model。模型能力缺失和 scope 为 model 的配置/契约错误会把该 Model 标记为本次调用不可再尝试；RuntimeException 和未归类的实现异常立即中止模型链，不能伪装成供应商切换。只有至少存在暂时性错误时才循环可重试模型；所有候选均永久失败后立即耗尽。没有可路由模型或模型链尝试耗尽时，均形成既有模型链耗尽失败并进入 Runtime 语义陷入，由运行层决定结束当前 Turn 或执行其他上层处理。

每次候选模型尝试在 provider 调用前执行上下文硬水位预检，但同一逻辑步骤的所有候选共享同一个 MessageStack。预检不会为不同模型维护平行 MessageStack，也不修改 ModelChainRunner 的位置状态；若当前 Task 允许 Context 重建，则容量压力立即中止整个 LLM Task，经 Runtime Trap 压缩 Context 后由上层重新构造一个新的 LLM Task。重放仍从既有 preferred model 开始，可能再次调用先前失败的大窗口模型，这是无容量 checkpoint 设计的明确成本。

`ModelContextOverflowPolicy` 表达调用方的容量处理契约。Framework 与生成 Action 使用 `REQUEST_RECOVERY`，由 LLM-owned runtime bridge 把容量压力映射为运行转移；User/Reflection 的 Context owner 决定回收与重建，不删除 Workspace 内容。有限候选选择使用 `RETURN_FAILURE`，容量不足反馈调用方收紧 scope，不重放同一固定输入。Inspect 确定性读取，不创建模型任务。

MCP 语义搜索使用 `RETURN_FAILURE`：完整任务超容量时返回有限的 `input_capacity` Task failure，由 expand 请求父 Agent 缩小服务范围，不启动隐藏的压缩或再次选择。失败可能发生在 provider 调用前，因此 TaskResult 允许失败且无 RawResponse，不伪造供应商响应；已调用 provider 的失败仍保留其原有结果事实。

每个生成步骤默认最多遍历模型链 **5 轮**（含首轮），不是 Turn 的 Agent Cycle 预算。暂时性失败即使耗尽本轮同路重试，在后续链轮仍有资格尝试；任一路成功即返回。对当前请求，provider 范围的 `AUTH`、`CONFIG`、`CAPABILITY` 只淘汰该模型的该绑定，后续链轮不为它等待、计次或发起调用。`PARSE` / `UNKNOWN` 不主动开启新轮，也不因一次失败被判为确定性拒绝。已淘汰的非容量错误不能用来证明全部绑定均超容量。取消、输出解释、模型范围失败保留原有边界。判据是 adapter 分类，不是通用 HTTP 状态码表。

这份记录只属于本次生成步骤，不进入 `LLMRouteState`；新任务、容量恢复后新请求、同任务内改变消息和工具范围的补齐步骤都会重新考虑所有可路由绑定。补齐仍沿用同一逻辑 Task 的强度快照和 attempt 编号。显式配置的轮数（或无限策略）继续由 `RetryPolicy` 校验，不因缺省值变化而重写已保存的配置。

应提供重置链路状态的能力，使用户或上层流程可以让模型链回到初始尝试顺序。

模型链可以分别配置成功 Model 和成功 Provider 的偏好时间窗口。某个非链头 Model 或其备用 Provider 在失败恢复中调用成功后，后续调用可以在一段时间内从该位置继续向后尝试；窗口过期后应重新回到各自链首。这样既能避免频繁打到暂时不可用的端点，也能在窗口结束后自动回到优先 Model 与 Provider。

LLM 模块与 Runtime 的语义桥接通过独立桥接层完成。LLM 内部维护服务于 Runtime bridge 的稳定失败类型，表达模型链耗尽、配置失败、调用契约错误和内部失败。Provider 错误是模型链恢复策略的输入：runner 在同模型重试或切换候选模型后，只有所有尝试耗尽才形成 `MODEL_CHAIN_EXHAUSTED`，不再维护一个脱离真实控制路径的独立 provider Runtime failure。跨出模块边界并需要改变运行控制流时，桥接层通过映射表把这些失败转换为少量 Runtime 通用原因；当前模型链耗尽和调用契约错误默认映射为结束当前 Turn，配置失败映射为启动失败。Runtime payload 只携带模块名、模块失败类型和必要摘要；原始异常链用于日志和调试，不作为 payload 协议。

LLM 的桥接方式应作为其他业务模块接入 Runtime 的参考：模块内 bridge failure 类型描述需要 Runtime 协调控制流的模块失败，bridge 映射表描述运行控制语义，任务失败结果描述可以由调用方继续处理或反馈给模型的局部失败。不要把第三方供应商异常、解析器异常或临时实现异常直接暴露为 Runtime 原因；也不要为了局部失败强行扩展 Runtime bridge failure 枚举。

## 配置

Loop 通过 `loop.cycle.phase1_task_profile` 和
`loop.cycle.phase2_task_profile` 选择可复用 Cycle 各阶段使用的 task profile。
被引用的 profile 仍由 LLM 模块定义，提供模型顺序、重试策略和通用调用默认值；
Loop 覆盖阶段协议，要求工具调用且不产生 answer payload。Runtime Generation
激活前由 Agent 校验这些跨模块引用。

LLM 配置属于 LLM 模块。Infra 只负责读取和合并配置文件，LLM 模块负责解释供应商、模型和任务配置的语义。

`LLMConfigParser` 是配置解析公共门面，保持上层输入边界稳定；内部按 provider、model、task 三类 section parser 拆分。provider parser 只解释供应商接入形态，model parser 负责模型能力与供应商引用，task parser 负责任务模型链、调用设置和 retry policy。共享的动态值读取与 enum/list/number 校验由配置 helper 承担，所有配置问题都收敛为 `ConfigError`。

Provider 表示可独立启停的一组服务入口与共享凭据。`endpoints.<api-mode>` 声明该模式的 SDK 根地址及可选 headers/header_refs；Google endpoint 还可选 `api_version`，它是连接参数，不是模型 adapter option；provider 级 headers/header_refs 共享，endpoint 同名项覆盖。`api_key_envs` 依序选择首个非空凭据；敏感请求头保存环境变量名，密钥值仍由 Infra credentials 管理。Model 选择唯一 adapter，其静态 api_mode 必须出现在目标 provider.endpoints 中。Provider 无须逐项声明 Kimi/DeepSeek 等 adapter；模式匹配只证明接口形态兼容，不证明远端模型或全部扩展可用。`enabled=false` 可保留绑定且无需当前凭据；启用要求本地凭据就绪，不进行远端健康探测。

LLM 为每个 Runtime Generation 投影只读、无 secret 的 Provider 凭据状态，只包含 Provider identity、声明的环境变量名和 `configured | missing`。Endpoint 可以把该状态提供给设置界面，用于在提交 enable 前给出明确引导；配置中的 `enabled` 仍是唯一启用事实，后端候选校验仍是权威边界。零 enabled Provider 是合法的可配置状态，服务可以启动并接受配置；此时若某项 LLM Task 没有任何可路由模型，沿模型链耗尽边界返回并附带 provider configuration 原因，结束当前 Turn；Agent 仍可接受后续配置修改。

同一模型系列中的性能与成本档位仍是独立 `ModelSpec`，而不是 provider 或 adapter 的子类型。任务 profile 按自身用途静态选择优先档位，模型链继续表达有序失败恢复，不承担运行时复杂度分类或动态成本路由。配置应使用端点公开的具体模型 id；当供应商同时提供会重定向到某个档位的浮动别名时，初始化模板不为该别名复制第二个 TinySoul 模型身份，也不让隐式重定向替代明确档位选择。

### API 模式与 adapter

四种模式为 `openai-chat`、`openai-responses`、`anthropic-messages`、`google-generate-content`。每个 adapter 只对应一种模式，多个 adapter 可共用一种模式。`protocol` 专指 TinySoul 内部协议；SDK 的品牌名称不代替 API 模式。远端 `provider_model` 是不透明名称，不参与行为选择。

`adapter/openai/` 的 OpenAIChatAdapter / OpenAIResponsesAdapter 复用消息、图片、工具别名、JSON 输出、usage、stop reason 和 SDK 异常映射。`adapter/models/` 中 GPT 继承 Responses；Kimi、DeepSeek、GLM、MiniMax 继承 Chat，只覆写实际差异。通用 adapter 本身可以直接配置给任意 family。Payload helpers 通过 adapter 的有限 hooks 工作，不再维护重复 behavior 实例。

`adapter/catalog.py` 组合 API 模式 → 专属 adapter → variant 的有效选项，统一验证并投影字段类型、候选值和来源。动态配置在 adapter 调用边界经同一规则校验后，映射器使用所属 API/专属 adapter 的 typed option view；不重复维护一份供应商参数校验表。Kimi `variant=k2/k3` 表示适配变体，不从模型名推断。k2 映射 thinking 与可选 thinking.keep；k3 使用顶层选定 effort，不生成 k2 的 thinking 参数。工具约束、DeepSeek 图片角色限制与资源不足错误等仍由专属 adapter 解释。

通用 temperature、top_p、max_output_tokens 按任务默认 → 单次调用 → model.request_overrides 合并；adapter 最后执行必要的协议归一化。通用 `sampling=omit` 显式省略温度和 top_p，Chat 的 `output_token_field` 选择外部 token 上限字段；DeepSeek/GLM 默认 max_tokens。GPT 除显式选择 none 外省略温度和 top_p；强度留空使用远端默认推理，不等于 none。DeepSeek 思考模式省略 temperature，top_p 按模型实际支持传递；带工具时必须声明 `native_replay=content`。DeepSeek `strict` tools 仅在 provider endpoint 配置为 `/beta` 时发送，常规 endpoint 会以配置错误拒绝，避免把 beta 字段静默漏掉或误发。GLM 的 do_sample/user_id 和 thinking，以及 MiniMax 的 thinking/reasoning_split 通过 SDK extra_body 发送；GLM 不复用静态 `request_id`。Kimi K2/K3 的固定采样参数由专用 adapter 省略；Kimi K2 以 `native_replay=content` 请求 reasoning_content，K3 始终按 provider 约定回放 reasoning_content。MiniMax 使用当前 API 的 reasoning_content 与通用 Chat 回放；不将旧 reasoning_details 的可读摘要拼成原始状态。

`adapter_options.choices` 声明模型允许使用的候选字符串值；顶层 `reasoning_effort` 保存选定强度，其它已选值仍属于 adapter_options。候选只参与配置，API 只收到选定值。前端逗号输入保存数组，常用面板选择当前值；清空选值表示服务默认，字符串 `none` 是模型声明的实际档位。`choice_rules` 按等值条件收窄候选，例如 Claude `between_tools` 的 effort。专用适配器的固定行为由 catalog 显式标注默认值，与 mapper 保持一致，无须重复写入 TOML。模型单值候选仍需对应的实际选值，不因隐藏控件而暗设默认。候选或模式变更后失效选值随同一次草稿清理；后端最终校验。

`extra_body` 只扩展未占用的顶层请求字段，不能覆盖 model、消息/工具、reasoning/thinking 等保留容器、认证或已映射的参数。它不承担自定义响应解析或状态回放。

`PromptCache` 是当前 `MessageStack` 的无状态缓存意图，持有上层提供的可选路由 key 与命名的累计前缀位置。Context 以现有 Turn ID 为 key，根据 provenance 每次提供 background、trace、working；同一 Turn 的 Phase、Action 和 retrieval LLM 任务共用 key，重试原样传递。没有 Context 正文的任务只保留 key；独立 SDK 调用方也可提供自己的任务 key 和边界。key 不进入消息正文，不是内容指纹或缓存资源名，也不保证命中。OpenAI adapter 映射 mode、key 与内容块标记，边界落点无可缓存块时向前寻找，不跨入 TaskPrompt。Chat 使用请求级 `30m` TTL；Responses 可使用 `30m/12h` 及逐断点覆盖。TinySoul 显式模式最多映射四个位置，implicit 模式为自动断点保留一位；服务端负责实际命中和过期，不建立本地缓存索引。[OpenAI 缓存](https://developers.openai.com/api/docs/guides/prompt-caching)

Kimi 复用 Chat 的 key 与缓存选项映射；K3 variant 开放 implicit 和 `5m/1h` TTL，预设选择 implicit + 5m，K2 沿用服务端自动缓存而不发送 K3 的缓存选项。两种变体均不发送显式断点，缓存续期和过期由服务端负责。[Kimi 缓存](https://platform.kimi.com/docs/guide/context-caching)

Anthropic 可组合 automatic 与显式断点，TTL 为 `5m/1h`，最多四个实际位置。mapper 不标记 thinking，重合末尾由显式 TTL 决定并省略重复 automatic，长 TTL 必须在短 TTL 前。Google 默认 implicit；选择 explicit 时默认取最早的可复用前缀，也可显式选择一个命名边界；切分保留完整工具交换。generation 内按真实模型、前缀、system/tools 与资源选项复用 cachedContents，create 不继承 generation extra_body；远端 TTL 回收资源，close 清本地索引。使用中的资源返回 404 时由既有任务重试预算重建；无合适前缀则普通生成。缓存命中以实际 usage 为证，不能从配置开关推定。[Anthropic 缓存](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)、[Google 缓存](https://ai.google.dev/gemini-api/docs/generate-content/caching)

Anthropic Messages 与 Google GenerateContent 均由真实 SDK adapter 处理。Anthropic 映射 system/messages/tools/thinking/output_config/cache_control，保留 thinking、redacted thinking、tool_use 等 block 的有序回放；JSON object 继续由 TinySoul 现有提示与解释器校验，不伪造空 schema。Google 映射 systemInstruction/contents/tools/toolConfig/thinkingConfig/JSON output，保留 thought、functionCall、thought_signature 等 Part，并由 generation 内的 `GooglePromptCacheStore` 创建、复用和按 TTL 失效显式缓存；运行配置只保存 cache policy，不保存远端资源名。[Anthropic 思考](https://platform.claude.com/docs/en/build-with-claude/thinking)、[Google 思考](https://ai.google.dev/gemini-api/docs/generate-content/thinking)

Google GenerateContent 默认使用 `tool_choice_policy=auto`：启用工具时发送 `AUTO` 和完整可见函数声明，保留检索请求与续页的互斥分支、整理动作的嵌套数组上限等参数约束。不改写 Schema，也不在 400 后换模式重发。`AUTO` 约束的是供应商生成方式，不放宽 TinySoul 的 `REQUIRED`：只返回文本不构成有效调用。多工具任务的完整有效响应仅缺指定工具时才可补齐一次；Phase2 协议失败结束当前 Cycle，不会以空动作继续。

显式选择 `native` 且要求工具调用时才发送 `ANY`，适用于服务端能接受的工具集；仅一个可见工具且被指定时才限制函数名。`AUTO` 可搭配 `application/json`，不保证工具调用同时含有效 JSON 正文。实际映射要求 `ANY + application/json` 时，在缓存或生成 I/O 前报告模型能力不匹配。Phase 只请求工具，Action 内部 JSON 任务可禁用工具。Gemini 4 模板不传采样参数，仅使用隐式缓存，不跨模型转移签名。

Anthropic adapter 使用 SDK 流式传输并聚合完整 Message，再转换为单次 `RawResponse`，以支持较大的输出预算。SDK 负责文本、工具参数与签名分片聚合；adapter 读取最终累计 usage，仅在响应有结束原因时交付结果。每次调用持有并关闭自己的响应流，取消、时限与重试继续由 TaskRunner 管理；HTTP 成功后的流内错误仍在 adapter 边界归类。采样配置由 adapter 通过 SDK extra_body 映射，用户扩展字段不能覆盖这些框架参数。[Anthropic 流式聚合](https://platform.claude.com/docs/en/build-with-claude/streaming)

Anthropic 的 signed replay 还可按模型配置绑定到实际已发送前缀。再次发送时前缀摘要不匹配，则只从该次请求投影中丢弃失效的 thinking/redacted-thinking block；可读文本、完整工具调用及结果事实继续按正常 Messages 结构传递。Trace 中的历史事实不被改写，也不尝试隐藏重试。该摘要仅服务 Anthropic 的前缀约束，不是跨 API 的通用 Context fingerprint。

模型配置页的 Anthropic “读取能力”只查询当前保存的 provider endpoint 和凭据，并针对一个远端 model ID 读取 Models API 声明的类型、effort 和 token limit。结果作为草稿建议展示，由维护者选择采纳；不会自动覆盖手工 TOML，也不代表兼容代理一定支持相同能力。GPT adapter 继承 Responses mapper，但保留有依据的模型采样规则；Claude family 直接使用 Anthropic Messages adapter，无需仅为 family 增加空壳 adapter。

Generation 根据实际模型 binding 创建 adapter；Registry 按 (provider_id, api_mode) 唯一持有 SDK client，adapter 借用并无会话历史。不同专属 adapter 共用同一模式 client，结束或装配失败时关闭一次。SDK max_retries=0，TaskRunner 独占重试。SDK 失败在适配边界归类，内部 TypeError 不伪装成供应商瞬时错误。

没有 runtime factory 的模型可以保存并加入任务链；运行只使用已装配的路由，链中没有可用路由时形成带 configuration 原因的模型链耗尽，不把一次运行调用误作启动失败。配置页可编辑全部四种模式，模型选择默认隐藏尚未接通调用的候选，可显式展开。runtime_available 是 factory 能力的只读投影；provider 启用和凭据就绪另行判断，不代表远端服务健康，也不写入 TOML。

```toml
[llm.providers.example]
enabled = false
api_key_envs = ["EXAMPLE_API_KEY"]

[llm.providers.example.endpoints.openai-responses]
base_url = "https://gateway.example/v1"
header_refs = { "X-Route-Token" = "EXAMPLE_ROUTE_TOKEN" }

[llm.models.example-latest]
family = "Example"
adapter = "openai-responses"
providers = [{ provider = "example", provider_model = "vendor/model" }]
context_window_tokens = 131072
capabilities = ["text_input", "tool_calling", "reasoning_output"]
reasoning_effort = "high"

[llm.models.example-latest.adapter_options]
native_replay = "encrypted"
store = false
sampling = "omit"

[llm.models.example-latest.adapter_options.choices]
reasoning_effort = ["high", "xhigh", "max"]
```

供应商密钥按配置中的环境变量顺序读取第一个非空值。若同一供应商配置了多个可选环境变量，靠前名称具有更高优先级。

模型配置描述 TinySoul 内部模型标识、有序 Provider Chain、必填的 `context_window_tokens` 和模型能力。任务配置只引用 TinySoul 内部模型标识，不直接引用供应商模型名。内部模型 ID 是任务链引用的稳定逻辑名称。预设采用小写字母与连字符，例如 gpt-sol；配置字段名继续使用下划线。远端模型名称由各 Provider Binding 的 provider_model 明确声明。

Model 以四项边界清晰的事实参与调用：`providers` 按顺序保存 Provider 与 `provider_model`，形成当前 Model 的 Provider Chain；`adapter` 选择整个模型所需的 Adapter；capabilities 表达路由可依赖的能力；`adapter_options` 与 `request_overrides` 是两个同级对象。`AdapterOptions` 只承载由所选 Adapter 解释的模型级选项，例如适配变体、能力声明、缓存和供应商扩展参数。`RequestOverrides` 只承载模型对通用调用参数的固定覆盖，当前包括 `temperature`、`top_p` 与 `max_output_tokens`，由 TaskRunner 在构造 `ProviderRequest` 前覆盖任务和单次调用设置，Provider Adapter 不解析该配置容器。所有 Provider Binding 必须满足相同的 Model 能力与 Adapter 契约；如果上下文窗口或能力不同，应建立另一个 Model。

推理轨迹保留方式属于 `adapter_options`，它描述模型历史推理内容可由 Adapter 以何种形态回放；具体供应商参数仍由 Adapter 根据该语义和自身协议解释。设置页把 Model 的 Provider Chain 作为一个有序编辑器：每行选择兼容 Provider、填写该端点的 `provider_model`，并可添加、删除和排序；提交时以完整 `llm.models.<id>.providers` 数组原子写入，不把数组索引暴露为独立 mutation。新建 Model 依次选择已有或新 family、Adapter、兼容 Provider，并显式填写该端点的远端模型名称，不复制已有模型配置，也不从内部 ID 推断远端名称。添加备用 Provider 后显式填写远端模型名；切换 Model Adapter 时重建兼容 Provider Chain，可保留仍兼容的同一 Provider binding，新增 binding 的远端名称等待填写，并清理不再适用的 Adapter options。`context_window_tokens`、capabilities、request overrides 不随 Provider 切换而复制或改写。LLM parser 只校验最终候选配置能否由当前 Provider Adapter 解释，失败时整个 PATCH 不持久化且当前 Runtime Generation 保持原样。目标 endpoint 是否实际提供配置的 `provider_model` 无法静态确认，由配置者负责。

配置文件属于动态边界。Provider、Model 和 Task Chain 的稳定 ID 使用 lower-kebab-case（以小写字母开头，小写字母/数字组由连字符连接）；`provider_model` 仍是 endpoint 的不透明值。provider 的 `enabled`、`endpoints`，模型的 `adapter`、Provider Chain、能力、任务回答格式、工具使用策略、Adapter options、request overrides 和 retry policy 都必须在配置解析阶段转换为明确内部类型或 `ConfigError`。provider/model/task 及 Adapter 专属 options 都拒绝未知键，避免拼写错误、裸 `ValueError`、`TypeError` 或未知字符串进入运行期。

任务配置描述不同任务用途对应的调用设置、候选模型顺序和重试策略。调用设置包含回答格式、工具使用策略、通用调用参数和必备模型能力。配置文件中的键名应使用适合 TOML 的安全写法，并与运行时使用的任务用途名称一致。

`TaskSpecTable` 提供稳定的 profile 查询门面，不解释 Action ID 或拥有 Action routing。Action-owned `action.models.bindings` 选择代码声明 consumer 的实现及 task profile，由 Agent 装配校验。LLMTaskRunner.invoke 是唯一可组合调用入口，返回类型化结果或 LLMInvocationFailure；run 复用 invoke 并增加 Runtime bridge。LLM 仍只拥有生成模型的 provider、model、task、重试和解释；Embedding/decision model 的 typed 协议归 infra.model_services，输入的业务语义归调用 owner。展示元数据属于 infra.config。

Search 的模型步骤通过各 Action 的 select/rerank consumer 绑定 task profile，输入包含真实内容预览与可选 Context。LLM 同次输出候选及可为空的片段依据，解释与校验归公共 retrieval；显式模型步骤失败不会回退成确定性成功排序。decision model 和 Embedding 通过各自 typed 服务实现对应契约，详见 [Action 模型与检索基础设施](action-model-retrieval.md)。

Memory 持久文档维护发生在 Memory Reflection Turn 的普通 Phase/Action 循环，由受约束写服务提交单个完整文档，不存在专用 daily composer/task profile。Memory inspect 只读取已知文档和 direct refs，发现、反链及 Embedding 属于 memory.search。

单次调用可以显式覆盖任务配置中的调用设置。模型配置不承担回答格式和工具使用策略，因为输出形态表达的是任务意图，而不是模型身份。通用调用参数通常来自任务或单次调用；当某个具体模型有固定要求时，模型级 `request_overrides` 在最终请求阶段具有更高优先级。

任务配置中的必备能力会在配置加载时检查链上所有模型。单次调用可以追加必备能力，但不应放松任务配置已经要求的能力。

项目配置可以按主题和目录拆分到多个文件，例如供应商、任务和不同供应商的模型配置分别维护。拆分只影响文件组织，不改变 LLM 模块看到的统一配置树。

## 设计范围

每个 `TaskCall` 具有稳定 task identity。LLMTaskRunner 在 verbose 层发布 task started/completed/failed，并把同一 identity 写入模型尝试、Provider lifecycle 和 model request/response Observation；MODEL request 使用 provider-neutral 完整 MessageStack 与 ToolScope 投影，供桌面调试界面关联一次任务的上下文构造，不暴露 provider 原始 payload。Provider lifecycle 只携带安全的路由身份、attempt 与稳定失败 kind/scope；观察方可以由相邻 started/failed/completed 事实投影 Provider 切换，不需要重复的 switched 事件。

MODEL response 投影依据本次可见 ToolScope 补齐供应商未提供的工具类别，不修改 RawResponse，也不提前宣告协议校验或业务执行成功。消费方由此区分 Control 与 Action 意图，接受与执行事实仍由各自 owner 报告。

LLM 模块聚焦文本输入、图像输入、JSON 对象输出、模型侧工具语义、推理输出保留、提示缓存意图、模型链重试切换。

LLM 模块承担模型侧工具语义与供应商工具协议的映射，但不承担工具执行、动作调度、状态提交、严格 JSON Schema、文件附件输入、长期文件资源管理、跨供应商文件复用和复杂企业级可靠性机制。adapter 可在内部使用流式传输并聚合单次响应；面向调用方和前端的增量输出协议不属于当前核心范围。这些能力若进入项目，应在清楚的模块边界内设计。
