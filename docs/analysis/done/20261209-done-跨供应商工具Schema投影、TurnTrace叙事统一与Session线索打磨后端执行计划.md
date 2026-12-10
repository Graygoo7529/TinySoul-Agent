# 跨供应商工具Schema投影、TurnTrace叙事统一与Session线索打磨后端执行计划

- 日期：2026-12-09；审阅基线：`ce5e9100`；实施基线：`526d5d95`；状态：`done`。实施核对与未验证项见 §6。
- 范围：后端工具声明、模型可读反馈和历史导航。**不改 Action 名称、参数、合法调用集合、执行权限、Session 存储或 Endpoint 字段。** 不实施前端计划。
- 依据：[AGENTS.md](../../../AGENTS.md)；前序[读取与 Trace 改进](20261209-done-工具Schema兼容、披露单调性、Home按需物化与TurnTrace净化后端执行计划.md)、[Google 工具选择策略](20261202-done-Google%20工具选择策略与%20Phase2%20Schema%20兼容修复执行计划.md)；[前端对接计划](../20261209%20披露行数、转换指标与轨迹导出前端对齐执行计划.md)。

## 1. 决定与现状

| 工作项 | 已核实的问题 | 实施决定 |
| --- | --- | --- |
| W1 工具声明 | 当前 Catalog 有 **56 个内置 Action**；按标准检索策略编译后，5 个 Search 加上 6 个 Inspect/Diff 和 `execution.run/start`，共 **13 个根级 `oneOf`**。Phase 1 Control Tools 另计。Messages 与 OpenAI 适配器目前直接发送 `ToolSpec.parameters`；Search 子对象还缺少跨分支共有的必填项。 | **内部一份规范；普通模式最小投影，显式严格模式不降级。** 供应商是否接受某种写法，与 TinySoul 是否接受一组实参，是两个不同的检查。 |
| W2 当前 Turn | 计划变更和环境事件已有短叙事；控制拒绝、Phase 失败、等待恢复等仍把框架对象作为 `phase_note` 写入下一次模型请求。 | 新 note 统一为非空单行文本。去掉投递编号和 JSON 包装，保留「哪个操作、有没有执行、接下来怎么办」。 |
| W3 历史 Turn | 完成记录已保存 note 原事实，但 Turn 目录用 `dumps_json(note)[:240]` 作 `clue`；一条短提醒也会被包成 JSON，长参数还会挤掉导航线索。 | 父页只给能认出事件的线索，叶子保留已存事实。改变读法，不重写历史。 |

## 2. W1：内部规范与供应商请求分开

### 2.1 先做无损改进：让 Search 字段说明自身用途

在 [retrieval/policy.py](../../../tinysoul/kernel/retrieval/policy.py) 的 `_object_forms` 中，将**当前启用分支**的 `required` 取交集，按首分支顺序写入父对象；空交集不额外要求字段。保留分支本身。多来源 `source` 通常共有 `kind`，多操作 `steps.items` 共有 `op`；仅启用 `refs` 来源时，`source` 同时要求 `kind` 和 `refs`。首读与续页的根对象没有共同必填项，不能把 `source` 或 `continuation` 提为两者都必填。

[检索文案](../../../tinysoul/prompts/kernel/retrieval.py)只说明已启用的配对：`query` 对应检索词（许可时也可用 `document_ref`），`anchor_ref` 对应反链目标，`refs` 是保序精确读取，`result_handle` 是复用此前结果集的句柄而非书签；`filter` 要求 `where`，`select/rerank` 要求 `criterion`。不把某个操作的 `context` 取值推广到其他操作，不因补字段树而误拒 Memory 的文档查询。

### 2.2 再处理发送格式：按 API 和 strict 模式决定，不按模型品牌猜测

内部链保持 `Catalog / RetrievalPolicy → ToolSpec → Phase 2 按原 Schema 归一化 → Phase 3 执行`。适配器只在组装本次 HTTP 工具声明时转换，不改 `ToolSpec.parameters`，不反向导入 Kernel、不复制工具清单、不对返回的字符串猜类型。模型级 Observation 仍记录[规范请求](../../../tinysoul/llm/execution/observation_payloads.py)，不是发往供应商的原始 HTTP 报文。

| 目标 | 普通工具的发送策略（`strict=False`，或内置工具未指定严格模式） |
| --- | --- |
| [Anthropic Messages](../../../tinysoul/llm/adapter/anthropic/payloads.py) | 根级组合子被拒有[公开复现](https://github.com/langchain-ai/langchain/issues/39271)。对能识别的、完整声明公共字段的根对象形态，只处理引发拒绝的根级约束；嵌套 `source`、`scope`、`steps.items`、值联合和开放对象不随根一起展平。`tools_payload` 与 `prefix_fingerprint` 必须使用同一份发送声明。 |
| [OpenAI Responses / GPT](../../../tinysoul/llm/adapter/openai/responses.py) | [OpenAI 官方说明](https://developers.openai.com/api/docs/guides/function-calling#strict-mode)：省略 `strict` 时，Responses 会尝试严格化；显式 `false` 才明确选用普通模式。先验证「普通工具显式 `strict:false` + 保留原 Schema」，不用把可选字段变成必填或 `null`。仅在目标路由对此模式仍有明确拒绝证据时，再加针对该结构的最小转换。 |
| [OpenAI Chat](../../../tinysoul/llm/adapter/openai/chat.py) | 省略 `strict` 默认是普通模式。单独验证 Chat 的实际请求，不套用 Responses 的规范化规则，也不预设“任何深度都禁 `oneOf`”。 |
| Kimi、DeepSeek、GLM、MiniMax、Google | 保持现有请求行为及各自已有的能力校验；Google 保留既有 `AUTO` 策略。不在 OpenAI 基类默认开启有损转换后再让子类逐个退出。不以某一兼容路由的结果保证整个平台都支持。 |

**投影的边界：**

1. 能原样发送就原样发送，能等价表达就不放宽。普通模式允许对已知的封闭根对象做有限近似：所有分支字段都在公共树中有类型，条件必填和互斥含义对模型仍可见，调用是否成立由原协议决定。不能只因存在 `properties` 就删除任意 `allOf`，也不能把分支才定义的字段丢掉。目标已知不接受且无法按此规则表达的声明，在发请求前报 `ProviderError(CONFIG)`，指出工具和不支持之处；不发 `{}` 替身，不遇到笼统 400 就改请求重试。
2. **`strict=True` 是调用方的明确承诺。** 使用目标支持的等价声明并保留 `strict:true`，否则在已知不支持时本地报配置错误、零请求；不能回退为普通模式，不能把互相重叠的 `oneOf` 换成 `anyOf`。仅当分支已知互斥（如字符串与对象）且目标确有需要时，两者才可等价替换。这适用于具有任意 `ToolSpec` 的直接 LLM SDK 调用；不要假定 SDK 返回的参数都经过 Kernel。也不实现通用 JSON Schema 等价性判定器。
3. `ToolUse.REQUIRED` 表示要求产生工具调用，不是 `strict=True`。保持工具名映射、选择、模型回退与取消流程不变。投影是 `llm/adapter` 内的纯变换；不增加供应商专属的 Action 字段、第二套业务校验器或无实际消费者的策略注册表。

以 `workspace.inspect` 为对照：`{"ref":"workspace:a.md"}` 和 `{"continuation":"abc"}` 是两个合法参数形态（书签是否有效由读取 owner 再判）；`{}` 和两者混传均非法。只发送公共字段树后，后两例也可能被模型生成，这是**普通模式的已知差额**；必须证明原 Schema 在执行前仍拒绝它们，不能声称远端严格等价。另用 `home.diff({})` 验证合法的空参数没有被一并禁止，用 `expand.call.arguments` 验证远端工具自己的业务字段没有被封死。

## 3. W2：下一 Cycle 要知道事实与恢复方向，而不是框架编号

由 Loop 从 typed `ControlResult`、`PhaseFailure`、`ActionPhaseResult`、等待结果等正向投影。优先复用[已有反馈](../../../tinysoul/prompts/kernel/loop.py)，不要在已说清原因和下一步的句子前重复添加 “Phase 2 failed …”。下表是模型可见效果示意，不是须逐字匹配的协议。

| 来源 | 必须讲清的内容 |
| --- | --- |
| `phase1_control_feedback` | 哪个控制被拒、如何修正；不把同批已成功安装的其他控制说成失败。例如 `set_milestone was rejected: shorten the milestone or consolidate pending work.` |
| `phase1_task_failed` / `phase2_task_failed` | Phase 1 整步失败时该次控制未安装；Phase 2 任务失败时该响应没有 Action 被接受或执行。保留有效域、原因与下一 Cycle 的修正入口。 |
| `action_phase_result` | 区分作用域准备和批次准备失败。批次未执行时明确说未执行，不虚构某个工具的 `action.result`。将 owner 给出的 `STOP`、改参再试等方向译成自然语言，不把局部 `STOP` 解释为结束 Turn。例如 `The action batch was not executed. Do not retry it unchanged.` |
| `wait_resumed` | 是什么唤醒等待；仍需查看的 Job、仍未回答的问题、来源不可用时的有效下一步。去掉内部 sequence，不把新输入误记为用户已经回答了问题。 |
| `turn_cycle_limit_reached` | 只在原先记录耗尽的位置说明事实；带 Inbox 的预算暂停仍是等待用户决定，不新增倒计时提醒，不宣告任务已完成。 |

每条 note 使用**整条**预算：先保住执行状态、纠正方向及必要的工具/资源/问题身份，再缩短原因和重复项；大量拒绝可汇总未列数量，不拼一串各自截断的字符串后再切掉结论。去掉无决策价值的 `call_id/result_id/sequence`，不删除后续行动真正需要的引用。保持批次、事件顺序、失败分类和机器诊断不变。Observation 是旁路，不能指望下一轮模型从中找回被删掉的反馈。

**改动顺序：**

1. 替换 [Phase 1](../../../tinysoul/kernel/loop/phases/phase1.py)、[Phase 2](../../../tinysoul/kernel/loop/phases/phase2.py)、[Phase 3](../../../tinysoul/kernel/loop/phases/phase3.py) 和 [TurnRunner](../../../tinysoul/kernel/loop/turn.py) 中剩余的六类框架 JSON note；不改变 Action 工具回执、Phase 的 typed 返回值或 Signal envelope。
2. 同步收紧 [signal 构造与解析](../../../tinysoul/kernel/context/signals.py)、`TraceAppend.note` 和 [Trace 写入口](../../../tinysoul/kernel/context/builtin/trace.py)：新写入只接受非空文本，拒绝对象和空白；模型侧是单行 `TextPart`，保留 `label="phase_note"`。旧 Session 解码不走这条新写入校验。
3. **先迁消费者，再删渲染链。** `render_phase_trace_payload` 现在由 Phase 2/3 使用，替换后再清理 [ActionEngine](../../../tinysoul/kernel/action/engine.py) 与 [renderer](../../../tinysoul/kernel/action/planning/rendering.py) 中的 `render_phase_model_payload`、`render_phase_model_payloads`、`render_phase_trace_payload` 和内部 `render_phase_many`。移除 `LoopTraceNoteKind` 及导出、未调用的 `Phase3Unit._emit_note`；保留仍用于 invariant 诊断的 `_control_result_payload`，不删普通 Action 的结构化渲染。

## 4. W3：目录提示“该点哪里”，叶子回答“当时发生了什么”

仅调整 [Session Turn 父页构造 `#note/N` 子项的地方](../../../tinysoul/plugins/session/views/inspection.py)。保持稳定 ref、次序和 240 字符线索上限。根据已存语义生成一行，不拼接全部字段，不先序列化整个对象再截断：

- **文本 note**：直接取正文。例如父目录显示 `Plan updated: todos: read=done.`，不显示 `{"kind":"phase_note","content":…}`。
- **decision**：有 `controls` 时先保留控制名，再用剩余空间放简短的可见内容；只有控制、没有正文也能识别。没有控制则用已存可见内容，不从模型隐藏推理生成说明。控制名是请求线索，不代表已安装。
- **旧结构化 note**：从已知语义中取原因、操作或事件线索；没有可解释细节时保留可辨类型与叶子入口，不猜测成功、失败或缺失字段。

[completion](../../../tinysoul/plugins/session/completion.py) 继续保存 `list[JsonObject]`；[叶子读取](../../../tinysoul/plugins/session/views/navigation.py)和范围内查询继续使用原事实，而非父目录的 240 字符。活动 Trace 与 Session 的导航目的相同，但前者有原消息、后者只有保存的事实；不为追求字节相同而复制 `_entry_clue` 或建第二套存储。顺手删除[资源转换文案](../../../tinysoul/prompts/plugins/capabilities/resource.py)中的重复注释，不改转换行为。

## 5. 实施顺序、证据与完成条件

先完成 W1 的公共 `required` 和原契约测试，建立每种 API 的实际出站请求对照，再改其适配器。W2、W3 不依赖线上供应商，可独立实施，最后用同一条 note 贯通 Trace、Session 目录和叶子。实现后再同步 [LLM](../../design/llm.md)、[检索](../../design/action-model-retrieval.md)、[Context](../../design/context.md)、[Loop](../../design/loop.md) 与 [Session](../../design/session.md) 设计文档；本轮不改前端或发布新 Endpoint 协议。

- [x] **规范 Schema**：从正式配置动态枚举编译后的 Action 并覆盖实际 Phase 2 工具集；Phase 1 Control 单独检查，不断言固定工具数。用多分支、单分支、禁用操作的 policy 验证公共必填，以及 `source.kind`、`steps[0].op` 错误路径；验证文档查询和每个操作的 `context` 限制。
- [x] **出站声明**：在[适配器测试](../../../tests/llm/adapter)捕获最终 Messages、Responses、Chat 请求体，区分 strict 省略、`false`、`true`，按各自契约断言，而非全树搜索禁用关键字。覆盖 Inspect 首读/续页、Search 的嵌套联合、`execution.run/start` 互斥参数、开放的 MCP 参数对象、显式严格模式不能等价表达的输入。确认不修改调用方原对象或 Observation、Anthropic 指纹与实际工具一致、专用适配器及 Google 行为不变。
- [x] **本地执行边界**：让模型替身返回「只传书签」「混传」「字段类型错误」。验证合法形态进入正确 owner；非法形态在归一化被拒、未调用 executor，且不自动重发。直接 SDK 的严格模式另测，不用内置 Action 测试代替。
- [x] **Trace 行为**：在 [Phase 失败](../../../tests/kernel/loop/phases/test_failures.py)、[等待与预算](../../../tests/kernel/loop/test_turn.py)、[Context](../../../tests/kernel/context) 测试覆盖六种记录，读取模型实际收到的消息（终态记录读完成快照）。覆盖混合成功/失败的控制批次、无单次调用的准备失败和长反馈；断言执行状态、恢复方向、必要身份与顺序，而非英文逐字相等。更新旧 JSON 信号测试；保留 typed `ActionPhaseResult` 和诊断的消费者测试。
- [x] **历史读回**：用 [Session 完成记录](../../../tests/plugins/session/test_completion.py)与[真实引擎导航](../../../tests/plugins/session/test_session_engine.py)分别验证新文本、含长参数的 decision、旧 JSON note。打开父目录再点同一 `#note/N`；只出现在已存事实尾部的文本仍可在原范围定位，旧记录无需写回。
- [x] **证据分级**：本地 Full/Mock 证明序列化形状和业务行为；不等于远端接受。对有授权和凭据的目标路由，可用不含项目内容的最小合成工具做 external 对照，记录 API、模型/网关、strict 模式、变更前后是否接受，不保存凭据。未实测的明确标注；没有拒绝证据不扩大改写范围，不承诺“零 HTTP 400”。

实施时从仓库根目录执行：

```powershell
uv run --locked --extra dev python scripts/test.py --suite full tests/llm/adapter tests/kernel/retrieval tests/kernel/context tests/kernel/loop tests/kernel/action tests/plugins/session tests/agent/composition
uv run --locked --extra dev python scripts/test.py
uv run --locked --extra dev python scripts/test.py --suite full
uv run --locked --extra dev ty check
git diff --check
```

审阅基线（`ce5e9100`，修订前已运行）：上面的聚焦 Full 为 **660 passed、2 deselected**，`ty check` 通过；不是新行为的验收。仅在各项实现、设计文档和必要门禁逐项核对后标记 `done` 并归档，另列未做的外部验证。

## 6. 实施核对

| 项目 | 实际结果与证据 |
| --- | --- |
| W1 内部协议 | 正式配置编译后枚举 56 个 Action、另查 7 个 Control。公共必填取启用分支保序交集；检测了单来源、多来源、操作差异、禁用操作、缺 `source.kind` / `steps[0].op` 的具体错误。合法的空 `home.diff`、开放的 `expand.call.arguments` 和 `execution.run/start` 形态均通过原校验。 |
| W1 实际发送 | 按各协议组装声明，Messages 只改 13 个 Action 的根互斥，不改 Control；保留字段树、嵌套结构，以紧凑参数组合说明补足根分支选择。直接 SDK 的未知根组合和不能保真的显式严格根声明在发送前拒绝。Responses 对普通工具显式 `false`，Chat 不新增该字段；原生 OpenAI 显式 strict 只作有证据的等价转换，例如将分支类型不重叠的嵌套联合写成 `anyOf`。真实 SDK + 本地 HTTP transport 验证出站 JSON、零请求拒绝、规范请求与 Messages 回放指纹。 |
| W1 执行 | 新增模型替身 → Phase 2 → Phase 3 → Workspace 回归：首次实际取得书签；下一次响应同时提出正确续页、混传和错类型三种调用，只有续页进入待执行批次，正确读回原文件的下一页。没有额外模型调用。 |
| W2 | 六类旧记录均切换为文本；实时写入/解析拒绝空白和对象。混合控制批次只说被拒的控制名，不误报同批已安装状态；批次失败保留「整批未执行、不要原样重试」而不创建单个 ActionResult。测试检查了实际下一次请求/完成快照、等待 Job、失效来源、预算耗尽、长反馈及内部诊断隔离。旧 phase 渲染器、枚举及无消费者方法已清理。 |
| W3 | 真实 Session 读回覆盖文本提醒、含长参数的 decision 和旧 JSON note：父目录可辨认控制与事件，引用/顺序不变；叶子仍含旧字段，目录外的 `lookup-tail` 可在所属叶子定位。无盘上迁移。 |

**本轮门禁**：§5 原命令聚焦 Full **669 passed、2 deselected**；Fast **1501 passed、165 deselected**；全仓 Full **1663 passed、3 deselected**。`uv run --locked --extra dev ty check`、`git diff --check` 通过。未调用线上供应商或运行 external suite；只为 Responses 增加两条可显式启用的合成探测（`test_real_responses_ordinary_schema` 的 root / nested），不把本地请求捕获当作网关接受证明。未改前端、Endpoint 协议或 Session 存储格式。

### 本轮变更文件

以下路径相对仓库根；花括号内列出同目录各文件。

- 声明与适配：`tinysoul/kernel/retrieval/policy.py`，`tinysoul/llm/adapter/{anthropic/payloads,openai/base,openai/payloads}.py`，`tinysoul/prompts/{llm,kernel/retrieval}.py`。
- 运行与历史：`tinysoul/kernel/{action/engine,action/planning/rendering,context/signals,context/builtin/trace,loop/__init__,loop/signals,loop/turn,loop/interaction/inbox,loop/phases/{phase1,phase2,phase3,tasks}}.py`，`tinysoul/plugins/session/views/inspection.py`，`tinysoul/prompts/{kernel/loop,plugins/capabilities/resource}.py`。
- 测试：`tests/agent/composition/test_plugins.py`；`tests/kernel/{action/planning/test_rendering,context/{test_actions,test_disclosure,test_engine,test_state},loop/{interaction/test_inbox,phases/{test_failures,test_owner_feedback},test_pressure,test_trap_handlers,test_turn},retrieval/test_search}.py`；`tests/llm/adapter/{support,test_anthropic_streaming,test_api_modes,test_openai_responses,test_real_provider_api}.py`；`tests/plugins/session/{test_completion,test_session_engine}.py`。
- 设计：`docs/design/{action-model-retrieval,context,llm,loop,session}.md`。计划：本文与关联实施细节提示均已归档；关联前端计划仅更新指向本文的链接。
