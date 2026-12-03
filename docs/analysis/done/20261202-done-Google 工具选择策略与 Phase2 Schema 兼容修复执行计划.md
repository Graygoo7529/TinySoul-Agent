# Google 工具选择策略与 Phase2 Schema 兼容修复执行计划

- 日期：2026-12-02
- 状态：`done`（2026-12-03 按审阅修订并实施；逐项验收见 §4.2）
- 关联前序计划：[Gemini 4 模型接入与模型显示元数据后端执行计划](20261202-done-Gemini%204%20模型接入与模型显示元数据后端执行计划.md)
- 故障追踪样本：`reference/traces/turn-trace-2026-12-03-2.zip`（Turn `2026-12-03/2`）
- 依据：
  - [AGENTS.md](../../../AGENTS.md)
  - [LLM 设计](../../design/llm.md)
  - [Endpoint 配置协议](../../endpoint/configuration.md)

---

## 1. 问题复盘与精确根因定位

### 1.1 故障链路还原（基于 `turn-trace-2026-12-03-2.zip`）

在切换至 `gemini` 运行方案（`Phase1 = gemini-hydrogen`，`Phase2 / llm-action = gemini-neon`）后的真实对话轮次 `2026-12-03/2` 中：

1. **`cycle_1 · phase1` 正常完成（事件 `#46`–`#55`）**：
   - 任务 `task_d3bd5954c042`（`gemini-hydrogen` → `gemini-4-hydrogen`）仅暴露扁平的框架 Control Tools（如 `select_action_domains`、milestones/todos 控制工具）。
   - 在 `functionCallingConfig.mode = "ANY"` 下，1 次请求即成功返回 `select_action_domains`（选中 `core`）及 `thoughtSignature`。
2. **`cycle_1 · phase2` 在供应商边界触发 HTTP 400 终止整轮（事件 `#56`–`#67`）**：
   - 任务 `task_b8990bef7ff6`（`gemini-neon` → `gemini-4-neon`）携带 22 条纯 `system` / `user` 消息（无任何历史 `assistant` 或 `native_replay` 消息）以及 `core` 域全部 **9 个 Action Tools**。
   - 因 `Phase2` 使用 `ToolUse.REQUIRED`，且当时的 [gemini.toml](../../../tinysoul/assets/standard/configs/llm/models/gemini.toml) 配置了 `tool_choice_policy = "native"`，[Google adapter](../../../tinysoul/llm/adapter/google/generate_content.py) 将请求映射为 `functionCallingConfig.mode = "ANY"`。
   - Google 远端直接返回 `HTTP 400 (INVALID_ARGUMENT)`（事件 `#61`：`Provider failed · Reason: HTTP 400 · config`）。
   - [common.py](../../../tinysoul/llm/adapter/common.py) 将本次 400 归类为非瞬时、provider 范围的 `CONFIG`。Gemini 方案的 `frame-phase2` 只有 Neon 的 Google 绑定，无其它候选；模型链耗尽并结束 Turn。

### 1.2 服务端 HTTP 400 的两处直接触发源（真实 API 逐项隔离验证）

相同声明在 `ANY` 和 `AUTO` 下有不同的端点行为。请求可能在模型选工具之前被拒绝；服务端的编译实现和具体复杂度上限不是可依赖的契约。

使用 `gemini-4-neon` 对 `Phase2` 工具集与全仓库 7 个域共 57 个内置 Action 工具逐一实测，定位到 `mode = "ANY"` 下触发 HTTP 400 的两类具体 Schema 结构：

1. **顶层无 `properties` 的根级 `oneOf` / `anyOf`（影响全部 5 个 `*.search` 检索工具）**：
   - **代码来源**：[policy.py](../../../tinysoul/kernel/retrieval/policy.py) 的 `retrieval_schema()` 生成根结构 `{"type": "object", "oneOf": [request_schema, continuation_schema]}`。
   - **服务端报错**：`HTTP 400 (INVALID_ARGUMENT): Request contains an invalid argument.`
   - **影响面**：`core.context.search`、`home.search`、`memory.search`、`workspace.search`、`expand.search` 共用该结构；即便模型不准备调用检索动作，只要工具可见，其声明就随请求发送。
2. **嵌套有界数组（`core.session.organize`）**：
   - **代码来源**：[session_organize.toml](../../../tinysoul/assets/common/configs/action/catalog/core/actions/session_organize.toml) 中有界的 `upsert_nodes`、`upsert_edges` 包含有界引用数组。
   - **服务端报错**：`HTTP 400 (INVALID_ARGUMENT): The specified schema produces a constraint that has too many states for serving...`
   - **隔离结果**：同一嵌套有界数组样本切换至 `AUTO` 可以调用；不据此推断状态数如何计算。

前期工具抽测的范围是当时模板的 7 个域、57 个 Action。独立审阅用合成工具在 Neon 复现：根级 `oneOf` / 嵌套有界数组在 `ANY` 下分别返回 400 / 400（状态过多），相同声明在 `AUTO` 下得到有效调用（根级样本首次读取超时，复测成功）。不把这些结果当成任意 Schema 均被接受的保证。

### 1.3 前序验证漏检复盘

前序计划 `B2` 的 Mock 测试与外部实测使用了扁平单层测试工具 `core.inspect`（`{"type": "object", "properties": {"ref": {"type": "string"}}}`），其复杂度与 Phase1 的控制工具一致，未覆盖真实 Phase2 暴露编译后 `retrieval_schema`（根级 `oneOf`）与 `core.session.organize`（嵌套数组计数边界）的场景。

---

## 2. 两个解决思路对比与设计取舍

### 2.1 思路一（选定主方案）：将 Google 默认及 Gemini 4 模板的 `tool_choice_policy` 收敛为 `"auto"`

- **核心做法**：
  1. 在 [catalog.py](../../../tinysoul/llm/adapter/catalog.py) 的 `_GOOGLE` 模式规则中，将 `tool_choice_policy` 的 `default` 显式设为 `"auto"`（保留 `"native"` 与 `"auto"` 两个枚举候选）；
  2. 在 [Google adapter](../../../tinysoul/llm/adapter/google/generate_content.py) 中，仅显式选 `native` 且实际要求工具调用时使用 `ANY`。
  3. 两套模板的 `gemini-carbon/neon/hydrogen` 均显式选 `auto`，不额外声明 `choices.tool_choice_policy`。`choices` 会约束后端校验，不是单纯界面提示；应保留显式 `native`。
- **核心优势**：
  1. `ToolUse.REQUIRED` 与 `forced_name` 是本地接受结果的契约，不要求供应商使用受限解码。
  2. 不改写通用动作 Schema。Phase2 暴露的是 `expand.call` 等已登记动作，远端 MCP 工具参数在 expand 内校验，并非逐工具注册为 Google 函数声明。
  3. `AUTO + application/json` 可发送；服务端接受请求，不等于函数调用响应必有可解析的 JSON 正文。
- **边界说明**：
  - Phase1 在首个完整有效响应仅缺指定工具时才允许补齐一次。`REQUIRED` 时纯文本不能算成功；Phase2 不设 `forced_name`，协议失败结束当前 Cycle，反馈给下一 Cycle，不保证自愈。
  - 显式声明 `tool_choice_policy = "native"` 的路径与测试完整保留，供仅有简单扁平工具的独立 SDK 调用方按需使用。

### 2.2 思路二（备选思路，当前不纳入实施）：在 Google Adapter 内做 `mode = "ANY"` 的 wire 层 Schema 降级投影

- **核心做法**：维持默认 `ANY`，在构造 `FunctionDeclaration` 时改写 Schema：展平互斥分支或移除数组上限，但仍用原 Schema 校验参数。
- **不选作主方案的原因**：
  1. 去掉两个已知触发条件不能保证任意多域工具集可被接收；也不基于笼统的 HTTP 400 自动换模式重发。
  2. **削弱模型侧结构清晰度**：将 `retrieval_schema` 中明确互斥的“新检索请求 vs 续页令牌”根级 `oneOf` 摊平为同一对象的混合可选属性，会弱化模型对互斥调用形态的直接感知。
  3. **引入供应商私有 Schema 改写复杂度**：相比直接复用已验证成熟的 `tool_choice_policy = "auto"` 机制，额外维护一套针对 Google CFG 内部限制的 Schema 降级器收益有限且耦合度更高。

### 2.3 决策结论

采用 **思路一（主方案）** 作为本次唯一执行方案：将 Google API mode 默认及 Gemini 4 模板统一调整为 `tool_choice_policy = "auto"`，不引入 wire 层 Schema 改写逻辑。

---

## 3. 具体执行设计

### 3.1 Adapter 目录默认规则（[catalog.py](../../../tinysoul/llm/adapter/catalog.py)）

在 `_GOOGLE`（`ApiMode.GOOGLE_GENERATE_CONTENT`）选项列表中，将 `tool_choice_policy` 显式标注 `default="auto"`，与 `_ANTHROPIC` 完全一致：

```python
replace(option("tool_choice_policy", "enum", "native", "auto"), default="auto"),
```

### 3.2 Google 适配器工具选择映射（[generate_content.py](../../../tinysoul/llm/adapter/google/generate_content.py)）

将 `GoogleGenerateContentAdapter.invoke` 中 `require_native_call` 的默认策略从 `"native"` 调整为 `"auto"`：

```python
require_native_call = (
    options.get("tool_choice_policy") == "native"
    and (forced is not None or request.tool_use is ToolUse.REQUIRED)
)
```

调整后的完整行为矩阵如下：

| `tool_use` / `forced_name` | `tool_choice_policy` | `answer_format`（支持原生 JSON） | 实际映射结果 |
| :--- | :--- | :--- | :--- |
| `DISABLED` | 任意 | `TEXT` / `NONE` / `JSON_OBJECT` | 不传 `tools` / `toolConfig`；`JSON_OBJECT` 时传 `responseMimeType="application/json"` |
| `OPTIONAL` | 任意 | 任意 | `AUTO`，不限定函数名；原生 JSON 加 MIME，文本、无正文或 prompt JSON 不加 |
| `REQUIRED`（可含 `forced_name`） | 未设置 / `"auto"` | 任意 | 完整可见 `tools` + `AUTO`，不限定函数名；MIME 规则同上 |
| `REQUIRED`（或带 `forced_name`） | `"native"`（显式指定） | `TEXT` / `NONE`（或 `json_output_with_tools="prompt"`） | 传完整 `tools` + `mode="ANY"`（单可见工具且带 `forced_name` 时附 `allowedFunctionNames`） |
| `REQUIRED`（或带 `forced_name`） | `"native"`（显式指定） | `JSON_OBJECT`（`json_output_with_tools="native"`） | 零网络请求，前置抛出模型级 `ProviderError(kind=ProviderErrorKind.CAPABILITY)` |

### 3.3 双套项目模板同步（`tinysoul/assets/{standard,development}/configs/llm/models/gemini.toml`）

同步更新 [标准模板](../../../tinysoul/assets/standard/configs/llm/models/gemini.toml) 与 [开发模板](../../../tinysoul/assets/development/configs/llm/models/gemini.toml) 中 Carbon、Neon、Hydrogen 三个模型的 `adapter_options`：

1. 将 `tool_choice_policy = "native"` 改为 `tool_choice_policy = "auto"`；
2. 不收窄 `choices.tool_choice_policy`，可改回 `native`；
3. 两版语义一致，模型、其它选项、任务链和运行方案均不变。

### 3.4 测试更新与真实 Schema 回归覆盖

1. **[test_api_modes.py](../../../tests/llm/adapter/test_api_modes.py)**：
   - 在 `test_four_modes_have_composed_rules_and_truthful_runtime_support` 中补充断言：`AdapterKind.GOOGLE_GENERATE_CONTENT` 的 `tool_choice_policy` 选项 `default == "auto"` 且 `choices == ("native", "auto")`。
2. **[test_messages_and_generate_content.py](../../../tests/llm/adapter/test_messages_and_generate_content.py)**：
   - `test_google_sdk_signature_parts_cache_and_usage`：显式传入 `tool_choice_policy="native"`（与同文件中 Anthropic 第 739 行测试写法一致），继续覆盖显式 `native` 下的 `mode="ANY"`、`allowedFunctionNames` 与 `cachedContents` 行为。
   - `test_google_json_tool_combinations`：扩展参数化矩阵同时覆盖默认 `"auto"`（`ToolUse.REQUIRED` + `"native"` JSON 正常生成 `mode="AUTO"` + `application/json`）与显式 `tool_choice_policy="native"`（`REQUIRED + prompt` → `ANY + None`；`REQUIRED + native` → 零 HTTP 请求抛模型级 `ProviderErrorKind.CAPABILITY`）。
   - SDK 层用合成根级 `oneOf` 与嵌套有界数组，断言发送的完整 `parametersJsonSchema` 与输入相等。不让 LLM 单测依赖上层 catalog 或 retrieval。
3. **显式外部端到端双阶段复核（不入 Fast/Full，不留存凭据）**：
   - 隔离新项目、合成问候，仅在内存注入 Google 凭据。应用 Gemini 方案，用真实 Agent 装配 Phase1 和 Phase2 的工具（不重造检索策略），核对 Hydrogen 选 core、Neon 看见完整 core 工具并返回通过归一化的动作；若验收整个 Turn，还须最终 `answered`。不重放私人 trace 或已有实例内容。

### 3.5 文档与前端兼容性核查

1. **[docs/design/llm.md](../../design/llm.md)**：
   - 说明默认 `AUTO`、按调用契约选择的显式 `native`、完整参数声明、无工具调用时的局部失败，以及 `ANY + application/json` 仍在 I/O 前拒绝。
2. **[tinysoul/assets/common/README.md](../../../tinysoul/assets/common/README.md)**（升级提示）：
   - 既有模板的显式 `native` 不会被新默认值覆盖。要修复已初始化项目，请改为 `auto` 后应用或重载，不需要重置项目。
3. **前端无需改动**：
   - `GET /v2/config/catalog` 沿用已有的 adapter option 描述，两个策略候选仍可选择；无需新接口或前端改动。

---

## 4. 改动文件清单、阶段检查项与门禁

### 4.1 涉及文件清单

| 类别 | 文件路径 | 改动摘要 |
| :--- | :--- | :--- |
| Adapter 规则目录 | `tinysoul/llm/adapter/catalog.py` | `_GOOGLE` 的 `tool_choice_policy` 增加 `default="auto"` |
| Google 适配器 | `tinysoul/llm/adapter/google/generate_content.py` | `tool_choice_policy` 未指定时默认按 `"auto"` 解释（映射 `mode="AUTO"`） |
| 标准与开发模板 | `tinysoul/assets/{standard,development}/configs/llm/models/gemini.toml` | 三个 Gemini 4 模型选 `auto`，保留两个候选 |
| 设计与模板文档 | `docs/design/llm.md`、`tinysoul/assets/common/README.md` | 同步 Google 默认 `auto` 策略原因、`native` 边界与既有项目手工升级提示 |
| 适配器与目录单测 | `tests/llm/adapter/test_api_modes.py`、`tests/llm/adapter/test_messages_and_generate_content.py` | 覆盖 catalog 默认值、默认 `AUTO` 与显式 `native` 行为矩阵及复杂 Schema 的 SDK 序列化 |

### 4.2 阶段检查项

- [x] **G1 规则、适配器与两版模板**：目录测试确认默认 `auto`，`native` 未锁定。在标准和开发模板分别初始化并读取三个 Gemini 模型：均显式选 `auto`，无单元素候选限制；在内存改回 `native` 后两个配置均通过实际 LLM parser。
- [x] **G2 真实请求与本地解释**：MockTransport 验证默认 `AUTO` 原样传递根级 `oneOf` 和嵌套有界数组、显式 `native` 单工具限定、`ANY + 原生 JSON` 在 I/O 前拒绝。锁定 SDK 的 HTTP 声明中参数容器使用 `parameters_json_schema`，测试按 SDK 声明读回后比较完整 Schema，未修改映射器来迎合字段拼写。另在临时标准项目应用 `gemini` 方案，注入内存凭据、使用合成 Home 与问候，不读取故障实例内容。真实 Turn：Hydrogen 见 5 个控制工具并选 `core` → Neon 见全部 9 个 core 工具（含带根级 `oneOf` 的 search 与 organize）并生成 `core.answer` → 本地归一化成功 → Neon 在无工具的 LLM Action 生成答复，最终 `answered`。这是对故障场景的验收，不宣称所有模型或工具集都能成功。
- [x] **G3 文档与门禁**：LLM 设计与项目模板 README 已同步策略边界及既有项目迁移步骤。§4.3 聚焦 298 项通过，Fast 1447 项、Full 1606 项通过（3 项 external 不属 Full）；`ty check`、`git diff --check` 通过。外部验收单独运行，不加入默认测试。没有修改 Kernel、Action Schema、前端或用户的运行实例。

### 4.3 本地验证门禁命令

```powershell
# 1. 聚焦测试（LLM 适配器、配置与项目模板初始化）
uv run --locked --extra dev python scripts/test.py --suite full tests/llm tests/infra/config/descriptors/test_config_catalog.py tests/gateway/project/test_initializer.py

# 2. 日常 Fast 测试
uv run --locked --extra dev python scripts/test.py

# 3. 完整本地门禁（Full + 类型检查）
uv run --locked --extra dev python scripts/test.py --suite full
uv run --locked --extra dev ty check
```
