# 工具必需选择补齐、Workspace 提示与 LLM 观测执行计划

- 日期：2026-11-30
- 状态：`done`（实施基线 `0d74f3fa`；后端门禁已通过）
- 复核基线：`27f8df55`

依据：[AGENTS.md](../../../AGENTS.md)、[LLM](../../design/llm.md)、[Loop](../../design/loop.md)、[Action](../../design/action.md)、[Agent Home](../../design/agent_home.md) 与运行轨迹 [2026-11-30/2](../../../reference/traces/turn-trace-2026-11-30-2.zip)、[2026-11-30/3](../../../reference/traces/turn-trace-2026-11-30-3.zip)。

实施顺序为 **P4 → P1 → P3 → P5**。[Kimi 后端计划](20261130-done-Kimi搜索升级与请求诊断执行计划.md) 独立验收。不修改 `visualization/`。共用 Inspect 页尾须保留原选择条件（含 query 时同传 query）；Workspace 页不额外要求 query。

## 1. 已核实的现象与证据边界

**实施核对**

| 阶段 | 实际行为与证据 |
| --- | --- |
| P4 | `attempt` 对本次 `provider.invoke` 计数。两个并发任务各自经过模型 A 失败、重试、模型 B 成功，事件分别为 1、2、3，HTTP 503 只在相应失败事件出现。Anthropic SDK 的 SSE 错误用例仍报告收到的 HTTP 200。 |
| P1 | 真实 runner + 脚本化 provider 运行 Phase1：首步完整、仅缺必选域、空补调、非法域、越界工具、首步或补调容量拒绝、取消与耗尽。检查实际 plan 与原消息栈的展示结算次数。补调跨模型测试保留第一步 JSON 答案、两项原 ID 相同的意图与最后一步原始响应；未提供的 usage 不填零，也未新增合计字段。 |
| P3 | 实际装配的 Phase2 工具仍要求 `ref`，并提示同传 continuation。Inspect ActionResult 已覆盖按片段续读、正文重组及内容改变后拒绝旧 token。重启/重新取得资格分别测试旧 actual、modified、runtime-only 内容；仅停止挂载不产生删除。只移除了两份仓库模板。 |
| P5 | 设计、AGENTS 与 Endpoint 事件说明已同步。LLM/Phase 聚焦 296 passed；Home/Workspace 聚焦 169 passed。默认 Fast **1426 passed**，完整 Full **1582 passed，3 deselected**；`ty check`、`git diff --check` 通过。未调用线上模型或修改前端。 |

| 条目 | 两份轨迹与当前实现说明了什么 |
| --- | --- |
| P1：缺少必选域工具 | 逐个统计两个 ZIP 中已取得的 `gpt-terra` Phase1 响应：`/2` 为 11 个，`/3` 为 96 个，共 **107 个**。其中 **99 个**只请求 `set_milestone`（11 + 88），**8 个**只请求 `select_action_domains`；`/2` 前四轮 `claude-opus` 则同次请求了域工具和其他控制。这是响应数，不是全部 HTTP 请求数，也不能据此断言模型不支持并行。缺必选工具时，解释失败先于控制安装，下一轮仍面对未更新的 plan。 |
| P3：Inspect 续页漏传引用 | `/2` 两次、`/3` 一次只传 `continuation` 和 `max_chars`，漏了必填 `ref`。schema 没错，但页尾只提示 token；明确说明“同传 ref”的 action skill 并不自动进入确定性 `workspace.inspect` 的调用现场。 |
| P4：不同尝试被当成同一次 | 两个 ZIP 各有两个 attempt 同时显示 `completed` 和 `provider_failure_kind=config`。后端 `_try_provider` 切换 provider 后从 1 重新计数，而[导出端](../../../visualization/src/features/trace/export/export.ts)按 `(task_id, attempt)` 归并。真实 HTTP 错误的状态未作为结构化字段传出；分类 `config` 不能还原具体状态。 |

## 2. P4：按逻辑任务编号，按真实响应报告状态

- [LLMTaskRunner](../../../tinysoul/llm/execution/task.py) 在**本次调用内**分配从 1 开始的 `attempt`；跨同 provider 重试、provider 切换、model 切换以及 P1 的逻辑补调均不重置。计数不放到共享 runner 实例上；开关 MODEL 级观测不影响编号。一次 attempt 对应框架的一次 `provider.invoke`，不是一次 Cycle，也不声称统计 SDK 内部所有网络操作。
- 同一次发起的 `llm.model.request`、`llm.provider.started`、`failed` 或 `completed`、取得的 `llm.model.response` 使用同一对 `(task_id, attempt)`。重试等待不等于请求已发出；等待中取消不得留下虚假的 request/started。仍按 **provider 局部次数**决定能否重试和退避多久；若 retry 事件报告 `provider_attempt`，其含义是本 provider 当前重试序列内的次数，不作导出关联键。
- [ProviderError](../../../tinysoul/llm/adapter/base.py) 与[状态分类](../../../tinysoul/llm/adapter/common.py)分开保存“失败类别”和“实际收到的 HTTP 状态”。`http_status` 有值时为非布尔、100–599 的整数；无响应则省略。只传这个有界事实到 `llm.provider.failed`，链耗尽摘要只引用**最后一次相关错误**的真实状态，不沿用前一次的值。不得转发异常原文、响应体、请求头或凭据，不以状态字段改变路由。
- [Anthropic 流式错误](../../../tinysoul/llm/adapter/anthropic/messages.py)是必要反例：收到 HTTP 200 后，SSE envelope 的 `overloaded_error` 可按 transient 分类；若 SDK 保留了真实 HTTP 200，就报告 200，**不能把分类借用的 529 当成 HTTP 状态**。连接失败没有 HTTP 状态；收到真实 HTTP 429 则可以报告 429。

**验收**：让一个 provider 重试后失败、另一个 provider 或 model 成功，按导出端的关联键重组真实 runner 事件。各请求只配自己的响应或失败，局部重试数与改前相同；两个并发 TaskCall 各自从 1 开始。P1 落地后用相同守卫覆盖补调，不新增第二种 task 身份。

## 3. P1：补齐未执行的工具意图，不提前安装控制

`ToolUse.REQUIRED + ToolSelection(forced_name=F)` 要求**最终解释结果包含 F**，而不是“只能调用 F”。当前实际消费者是 Phase1，F 为 `select_action_domains`。Phase1 仍只提交一个 `TaskCall`、取得一次逻辑结果；`LLMTaskRunner` 可为该结果发起**最多一个额外的逻辑步骤**。每步仍走既有模型链、重试、剩余时限、取消与容量检查，不能承诺最多两次 HTTP。不给 Phase1 增加协议重试循环，不扩展多必选工具协议。

### 3.1 响应如何处理

| 输入或响应 | runner 行为 | Phase1 可见效果 |
| --- | --- | --- |
| 只有 F 可见 | 单步请求，策略允许时具名锁定。成功或失败后均不补调。 | 按原路径处理。 |
| 多工具可见，首步含 F 且通过解析 | 保留完整结果，不发起补调。 | 域选择和控制按原路径校验、安装。 |
| 首步完成，答案按原格式解析成功，工具非空、名称与 kind 全部合法，**唯一欠缺是 F** | 保留首步意图；第二步只暴露 F，以 `AnswerFormat.NONE + ToolUse.REQUIRED` 请求补齐。 | 此时尚未安装任何首步控制。 |
| 首步无工具、越界、kind 不匹配、截断、过滤或答案解析失败 | 保留相应局部失败，不触发补调。 | 不安装控制。 |
| 补调成功 | 保留首步解释好的 answer，按先后顺序交付两步工具意图。 | [Phase1Unit](../../../tinysoul/kernel/loop/phases/phase1.py) 先校验域；域有效才走已有的控制归一化与 prepare/install。错误域、重复选域不放行。 |
| 补调返回响应但仍违反协议 | 保留真实失败原因；对缺 F 的反馈列出 F 与已请求的工具名，去重、限量、限长。不得把截断、过滤或越界一律改写为“缺工具”。无第三步。 | 产生正常的局部 PhaseFailure，无首步副作用；下一 Cycle 得到可修正的反馈。 |

例如首步只返回 `set_milestone`、补调返回有效的 `select_action_domains`，预期是**同一 Cycle 安装一次里程碑并进入所选域**。如果补调没有选出有效域，该里程碑一次也不安装。这能处理已观察到的一种失败模式，并不保证所有模型都服从提示或不再出现连续失败。

### 3.2 实现与数据所有权

1. **适配器映射**。首步传全部可见工具；`required`/`any` 约束至少调用一个，`parallel_tool_calls=True` 仅表示允许多个。对明确支持的 OpenAI Chat / Responses 路径在多工具且策略未省略时设置该提示；不让 Kimi、DeepSeek、GLM、MiniMax 兼容子类因继承而误发。单 F 时，OpenAI Chat 用 `{"type":"function","function":{"name":…}}`，Responses 用 `{"type":"function","name":…}`；Anthropic 原生策略且思考模式允许时用 `type=tool`；Google 原生策略用 `ANY + allowed_function_names`。名称均经现有 provider name map；`auto`、`omit` 与思考模式限制继续优先，单工具可见也不等于调用必定成功。更新 [payload hooks](../../../tinysoul/llm/adapter/openai/payloads.py) 及其实现，并将并行字段列入 [extra_body 保留字段](../../../tinysoul/llm/adapter/catalog.py)。
2. **解释与补调**。[ResponseInterpreter](../../../tinysoul/llm/protocol/responses.py) 复用既有答案、可见工具和 kind 校验，把“仅缺 F”与其他不合规结果区分开；不要从错误文案反推是否补调。runner 在模型链外协调两步，避免换模型时重跑已接受的首步。在原消息后追加首步 `AssistantMessage` 和短提示，如 “The calls above have not been executed. Call the required tool 'F' to complete the selection.”（F 替换为真实工具名）。沿用 [history 投影](../../../tinysoul/llm/adapter/history.py)表示未执行意图，不构造虚假 tool result 或悬空原生调用。可复用原前缀断点，但工具集和供应商可能变化，**不承诺缓存命中**。模型文案归 [prompts/llm.py](../../../tinysoul/prompts/llm.py)；[Phase1 引导](../../../tinysoul/prompts/kernel/loop.py)明确选域应与所需控制更新一并提出。
3. **解释结果不等于原始响应**。每次 `RawResponse` 的 model/provider、原始调用 ID、reasoning/replay 和 `TokenUsage` 只属于产生它的 attempt；不拼造一条含两家供应商数据的响应。`TaskResult.tool_calls` 是给上层的逻辑序列；两步成功时，`raw_response` 保持最后一步的真实响应，不将两步拼入 native replay。跨步 ID 撞名只在交付序列为冲突项分配不与其他项相撞的逻辑 ID，不丢调用，也不按工具名合并。用量可从两条 attempt 观测核对；如需任务合计，只对两步均已知的同名统计求和，未知不补零，合计不写回单步 `RawResponse`。
4. **Inspect 展示事实与控制安装分别结算**。现状是 Phase1 在 `run()` 正常返回且带有 `raw_response` 后才调用 `mark_model_consumed(messages)`。补调可能抛出容量异常、取消或模型链耗尽，此时首步已收到响应，不能把其读到的 Inspect 页误当成“从未展示”。实施时由调用方持有本次 TaskCall 的轻量响应回执：runner 取得首个真实响应即记录事实，Loop 在返回或异常清理时对**原主循环消息栈**结算一次展示。LLM 不操作 Context，也不依赖 Observation 送达。若首步就被容量拒绝、没有响应，不解除保护；解除保护不等于立即折叠，亦不代表提交控制。Phase1/2 共用主循环规则，Action 内部辅助任务不参与。容量仍按调用方的 overflow policy 处理，取消原样传播，链耗尽仍走 `invoke`/`run` 的模块失败与 Runtime bridge。

**验收**：用**真实 `LLMTaskRunner` + 脚本化假 provider**驱动 Phase1/Cycle，而不是让 FakeLLM 直接交回已拼好的结果。覆盖表中各路、跨步 ID 冲突、切换模型且一方缺 usage、具名失败反馈和真实的 plan 安装次数。分别在首步前拒绝容量，以及首步取得响应后令补调容量拒绝、取消、链耗尽，检查展示保护、失败类别、无部分安装及无第三逻辑步骤。适配器以实际发出的 payload 验证单工具/多工具、名称映射、auto/omit 和无悬空原生调用。

## 4. P3：把续页规则放在调用现场，挂载资格与文件生命周期分开

**模型看到什么。** `workspace.inspect` 仍要求 `ref`；续读同一选择要传**同一 `ref`（含原片段）及返回的 `continuation`**，内容变化导致令牌失效时按原 ref 重新读取。Search 的仅凭 continuation 续页契约不变，两类令牌不互用。修改三处真正到达调用现场的投影：

- [Workspace domain skill](../../../tinysoul/assets/common/home/skills_domain/workspace/DOMAIN.md)：说明 Inspect 的续读和失效重读；`workspace.append` 追加原样文本，不自动插入分隔符或换行。保留已有目录、覆盖范围和非文本元数据说明。
- [Inspect Action Catalog](../../../tinysoul/assets/common/configs/action/catalog/workspace/actions/inspect.toml)：在 `continuation.description`、`use_when` 和示例中同时写出 ref 和 token，例如 `{"ref":"workspace:report.md#L10-L20","continuation":"<returned token>"}`。这不是新增必填参数，也不放宽已有校验。
- [Inspect 页尾](../../../tinysoul/prompts/kernel/retrieval.py)：有续页才提示 “More content; pass this same ref with continuation: …”，不再重复长 ref；末页语义不变。以真实小预算页验证正文、覆盖说明和令牌仍可用，不声称增加文字没有成本。

**哪些 mount 需要注册。** 只从仓库模板移除不自动注入的 `skills_action/workspace/inspect.md`、`append.md`。Phase2 继续按所选 domain 挂载。对于 action mount，在 generation 装配处合并各 profile 的有效动作，复用 [ModelUseRegistry.for_action()](../../../tinysoul/kernel/action/models.py) 与实际 guidance 消费路径判定资格；Home 只接收身份，不反查 Action 配置。看**声明支持的用途**，不按当次选中的 backend 收缩目录。除直接 `llm_task` 外，[selection_input()](../../../tinysoul/kernel/action/tasks.py) 取得的 guidance 也会进入 Search decision 输入；不能因当前使用 decision 就移除 `workspace.search` 的可用指导。

**已有项目怎么处理。** [reconcile_prompt_mounts()](../../../tinysoul/plugins/home/engine.py) 目前会对不在 expected 集合的既有文件调用 `overlay.delete()`。不能只缩短 `actions` 参数就宣称“安全隐藏”。装配与 Home 对账须能区分“动作还在，但不自动挂载”与原有的“动作从目录移除”；本次资格调整只改变前者的逻辑可用性，不发起持久删除、不重置用户修改，也不替 Home Reflection 作接受决定。

| 已有内容 | 资格收紧及再次装配后的验收 |
| --- | --- |
| 仅有旧模板的 actual 文件（或未改的 runtime 副本） | 不再注册、自动注入旧 mount；原 actual 正文不改写，不凭模板升级生成待审删除。 |
| 以 actual 为基线、用户已修改的 overlay | 逻辑 mount 停止注入，actual 基线及用户修改的正文、待审语义仍保留；不得把修改替换为 tombstone。 |
| 只有 runtime 的自定义内容 | 不因未注册而删除唯一副本；重载后仍可经 Home owner 核对正文与变更。重新取得资格时使用保留的有效内容，而非空模板。 |

**验收**：在 Phase2 实际提示/工具定义与 Inspect ActionResult 中核对规则，沿返回令牌读到下一页；验证缺 ref 仍局部失败、过期令牌不会读错内容。新项目模板不含两个旧文件，仍保留 compose/search 等有消费者的 mount。已有项目的 actual Home 和自定义 catalog 不会随包更新而被覆写，不能把模板检查当作其内容迁移证明。

## 5. P5：实施、文档同步与门禁

- [x] **P4**：验证 provider/model 切换、真实状态与 SSE 分类；同步 [Endpoint 事件协议](../../endpoint/events.md)，交接 `(task_id, attempt)` 关联规则、局部 retry 与 `http_status` 缺省语义。无需新增 Endpoint 路由。
- [x] **P1**：通过真实 runner 的单步、补调、失败与展示保护验收，并核对 P4 的跨步观测；同步 [LLM 设计](../../design/llm.md)、[Loop 设计](../../design/loop.md) 与 [AGENTS.md](../../../AGENTS.md)，区分逻辑任务、供应商尝试、真实响应与控制安装。
- [x] **P3**：通过提示/分页、实际消费者及三类存量 Home 验收；同步 [Home 设计](../../design/agent_home.md) 与 [Action 设计](../../design/action.md)，说明何时自动挂载及何时仅保留用户内容。
- [x] **P5**：逐项核对行为、文档和验证结果后归档本计划。P2 独立跟踪，不要求其完成。

实施时先按 owner 和协作路径运行聚焦测试，再运行默认 Fast 和完整本地门禁：

```powershell
uv run --locked --extra dev python scripts/test.py tests/llm tests/kernel/loop/phases
uv run --locked --extra dev python scripts/test.py tests/plugins/home tests/plugins/workspace
uv run --locked --extra dev python scripts/test.py --suite full tests/agent/composition tests/release
uv run --locked --extra dev python scripts/test.py
uv run --locked --extra dev python scripts/test.py --suite full
uv run --locked --extra dev ty check
git diff --check
```

复核时既有解释器、路由、观测、Web 和 Home overlay 聚焦测试为 **101 passed，1 deselected**，仅为修改前基线，不是任何阶段的验收结果。

## 实际文件清单（相对于仓库根）

- `./`：`AGENTS.md`
- `docs/design/`：`action.md`、`agent_home.md`、`llm.md`、`loop.md`
- `docs/endpoint/`：`events.md`
- `tests/kernel/loop/phases/`：`test_cycle.py`
- `tests/llm/adapter/`：`test_anthropic_streaming.py`、`test_kimi.py`、`test_messages_and_generate_content.py`、`test_openai_chat.py`、`test_openai_responses.py`
- `tests/llm/execution/`：`test_routing.py`、`test_task_contract.py`
- `tests/plugins/home/overlay/`：`test_home_overlay.py`
- `tinysoul/agent/composition/`：`builder.py`
- `tinysoul/assets/common/configs/action/catalog/workspace/actions/`：`inspect.toml`
- `tinysoul/assets/common/home/skills_action/workspace/`：`append.md`、`inspect.md`
- `tinysoul/assets/common/home/skills_domain/workspace/`：`DOMAIN.md`
- `tinysoul/kernel/loop/phases/`：`phase1.py`、`phase2.py`、`tasks.py`
- `tinysoul/kernel/retrieval/`：`disclosure.py`
- `tinysoul/llm/adapter/anthropic/`：`messages.py`
- `tinysoul/llm/adapter/`：`base.py`、`catalog.py`、`common.py`
- `tinysoul/llm/adapter/google/`：`generate_content.py`
- `tinysoul/llm/adapter/openai/`：`payloads.py`
- `tinysoul/llm/execution/`：`task.py`
- `tinysoul/llm/protocol/`：`requests.py`
- `tinysoul/plugins/home/`：`engine.py`
- `tinysoul/prompts/kernel/`：`loop.py`、`retrieval.py`
- `tinysoul/prompts/`：`llm.py`
