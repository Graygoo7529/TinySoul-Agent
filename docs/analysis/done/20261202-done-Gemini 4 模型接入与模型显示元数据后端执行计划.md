# Gemini 4 模型接入与模型显示元数据后端执行计划

- 日期：2026-12-02
- 状态：`done`（2026-12-03 修订、实施并完成后端验收，见 §3.2）
- 配套前端计划：[模型目录定位标签与排序优化前端执行计划](20261202-done-模型目录定位标签与排序优化前端执行计划.md)
- 依据：
  - [AGENTS.md](../../../AGENTS.md)
  - [LLM 设计](../../design/llm.md)
  - [Infra 设计](../../design/infra.md)
  - [Endpoint 配置协议](../../endpoint/configuration.md)

---

## 1. 背景、调研实测事实与已确认决策

### 1.1 Google Gemini 4 模型调研与真实端点验证结论

基于官方文档核查与使用项目 `GoogleClient` + `GoogleGenerateContentAdapter` 对 `generativelanguage.googleapis.com`（`v1beta`）的真实调用验证，确定以下协议与能力事实：

1. **型号矩阵与边界**：
   - `gemini-4-carbon`：重型深度长程推理旗舰。标称窗口 `1048576`，当前 `v1beta` 元数据与本项目非流式单次调用按 `32768` 输出验收，不外推到流式或后台长输出（见 [long decode](https://ai.google.dev/gemini-api/docs/long-decode)）；`thinkingLevel` 仅支持 `["low", "medium", "high"]`（实测 `XHIGH` 返回 400）。
   - `gemini-4-neon`：均衡编码与多步代理主力。标称窗口 `1048576`，同步输出上限 `65536`；`thinkingLevel` 支持 `["low", "medium", "high", "xhigh"]` 四档。
   - `gemini-4-hydrogen`：高速高性价比日常执行主力（原 Flash 生态位）。标称窗口 `1048576`，同步输出上限 `65536`；`thinkingLevel` 支持 `["low", "medium", "high", "xhigh"]` 四档。
   - `gemini-4-argon`：同一项目凭据下 `models.get` 返回 200，`generateContent` 返回 404；目录可见不代表可调用。[官方退役表](https://ai.google.dev/gemini-api/docs/deprecations)说明 2026-12-15 起 API 请求转向 Carbon。移除 Argon 及其旧 OpenCode 绑定；移除旧 Pro、Flash 是模板选型，不宣称远端已停服。
2. **协议与适配契约**：
   - 继续使用 `google-generate-content`（`GoogleGenerateContentAdapter`），不引入与构造式 `MessageStack` 所有权冲突的 `google-interactions` 模式。
   - 保留 `tool_choice_policy = "native"`、`include_thoughts = true`、`native_replay = "signed"`。签名只按既有同模型及 provider 绑定和指纹规则回放，不在 Hydrogen 与 Neon 之间转移。
   - 分组合验收 `json_output_with_tools`：`ANY` 不加 MIME 可返回带签名的调用；`AUTO + application/json` 可被端点接受，不保证工具调用响应同时有 JSON 正文；三款对 `ANY + application/json` 均返回 400。若实际映射会生成第三种组合，adapter 在任何缓存/生成 I/O 前抛模型范围的 `ProviderError(CAPABILITY)`，不放松 required、不静默丢 MIME。无工具 JSON、显式 prompt 策略及默认 Phase (`NONE + REQUIRED`) 保持既有语义。
   - Gemini 4 全系不支持显式缓存资源（实测 `caches.create` 返回 `400 INVALID_ARGUMENT: Explicit caching is not supported`），统一采用服务端自动隐式前缀缓存（`prompt_cache_mode = "implicit"`，`choices.prompt_cache_mode = ["implicit"]`）。
   - Gemini 4 忽略传统 `temperature` / `top_p` 采样参数，统一配置 `sampling = "omit"` 与 `choices.sampling = ["omit"]`。
   - 现有任务链默认 `max_output_tokens = 32768` 与 `carbon` 同步上限一致且低于 `neon` / `hydrogen` 上限（`65536`），无需改动默认任务配置。
3. **SDK 边界告警问题**：
   - 仓库锁定的 `google-genai 2.33.0` 中 `types.ThinkingLevel` 枚举仅到 `HIGH`。修订前，[Google adapter](../../../tinysoul/llm/adapter/google/generate_content.py) 构造 `types.ThinkingConfig(thinking_level="XHIGH")` 触发 SDK 的 `UserWarning: XHIGH is not a valid ThinkingLevel`。
4. **模型代号可读性与物理文件排序约束**：
   - 各厂商普遍转向星体（`gpt-astra/sol/terra/luna`）、体裁（`claude-fable/opus/sonnet/haiku`）、化学元素（`gemini-carbon/neon/hydrogen`）等非序数代号，单看 `model.id` 难以辨识能力强弱，按字母排序还会打乱家族内“重型旗舰 → 均衡主力 → 高速轻量”的自然梯度（如 `deepseek-flash` 排在 `deepseek-pro` 前、`gemini-hydrogen` 夹在 `carbon` 与 `neon` 之间）。
   - [TOML writer](../../../tinysoul/infra/config/sources/toml_file.py) 的 `_write_section` 按键序写回被编辑文件，不能依赖物理声明顺序表达模型排序。

### 1.2 维护者已确认的决策范围

1. 从 `standard` 与 `development` 两套模板中移除旧 `gemini-pro`、`gemini-flash` 以及退坡中的 `gemini-argon`。
2. 接入 `gemini-carbon`、`gemini-neon`、`gemini-hydrogen`，默认 `reasoning_effort` 均设为 `"high"`。
3. 同步修复 [generate_content.py](../../../tinysoul/llm/adapter/google/generate_content.py) 中 `_wire_thinking` 对 `XHIGH` 的无告警序列化，并新增 `presets/gemini.json` 运行方案。
4. 同步设计并落地模型目录的**定位标签（`summary`）与排序权重（`order`）**纯展示元数据，覆盖后端契约、配置目录与两套模板全家族模型；前端列表与编辑器适配见配套前端执行计划，后端实施不修改 `visualization/`。

---

## 2. 详细设计

### 2.1 模型纯展示元数据契约（`summary` 与 `order`）

在 [ModelSpec](../../../tinysoul/llm/protocol/models.py) 上，与现有 `family: str = ""`、`collapsed: bool = False` 同级扩展两个纯展示字段：

| 字段路径 | Python 类型与默认值 | Catalog `value_kind` | 校验不变量 | 职责与隔离边界 |
| :--- | :--- | :--- | :--- | :--- |
| `llm.models.*.summary` | `summary: str = ""` | `string` | 必须为 `str`，且不得包含换行符（`\n` 或 `\r`）；缺失或空字符串统一表征无标签 | 仅供列表展示与搜索；`ProviderRequest.model` 仍持完整 `ModelSpec`，展示元数据不进入消息、供应商请求体、容量计算或模型请求观察负载 |
| `llm.models.*.order` | `order: int \| None = None` | `integer`（`importance = "advanced"`） | 非 `None` 时必须为非布尔整数且 `order >= 0`；未设置时在 TOML 中省略（不写 `null`） | 同一 `family` 内的排序权重（越小越靠前，未设置排在已设置之后并按 ID 字母序兜底），**绝不影响** `ModelChain` 尝试顺序、模型可用性或运行方案匹配 |

**解析与异常分层**：
- 直接构造 `ModelSpec` 时：若 `summary` 非 `str` 或含换行、或 `order` 为 `bool` / 非 `int` / 负数，在 `__post_init__` 中抛出 `LLMContractError`（遵循 LLM 领域对象不抛裸 `ValueError` / `TypeError` 约束）。
- 配置解析边界（[ModelConfigParser](../../../tinysoul/llm/config/sections.py)）：
  - `reject_unknown_keys` 允许键集合加入 `"summary"` 与 `"order"`。
  - `summary`：读取 `model_table.get("summary", "")`，非 `str` 或含 `\r`/`\n` 时抛出带精确键路径 `key=f"llm.models.{model_id}.summary"` 的 `ConfigError`。
  - `order`：复用 `optional_int_or_none(model_table, "order", default=None, key=f"llm.models.{model_id}")`；当 `order is not None and order < 0` 时抛出 `ConfigError("Model display order must be non-negative", key=f"llm.models.{model_id}.order", value=order, expected="int >= 0")`。
- Endpoint 暴露方式：沿用现有 `GET /v2/config` 的 `fields` 扁平投影与 `PATCH /v2/config`、`POST /v2/config/apply` 的 `set` / `delete` 事务，**不新增任何 HTTP 路由或专用 Schema**。

### 2.2 Infra 配置目录描述（`catalog/models.toml`）

在 [models.toml](../../../tinysoul/infra/config/catalog/models.toml) 的 `models.binding` 分组下（紧随 `family` 与 `collapsed`）登记两个字段，满足 `test_config_catalog_covers_every_packaged_project_toml_leaf` 全叶子覆盖门禁：

```toml
[[field]]
path = "llm.models.*.summary"
surface = "models"
group = "models.binding"
title = "Positioning Summary"
description = "Optional one-line note describing model tier or recommended role; used only for list display and search."
value_kind = "string"

[[field]]
path = "llm.models.*.order"
surface = "models"
group = "models.binding"
title = "Display Order"
description = "Optional non-negative rank within its family in model lists (smaller appears first); unset models follow ordered ones sorted by ID."
value_kind = "integer"
importance = "advanced"
```

注：`llm.models` collection 的 `create_template` 保持不变（不预填 `summary` 与 `order`，使新建模型在未填写展示扩展项时保持最小干净 TOML）。

### 2.3 Google 适配器 `_wire_thinking` 边界修复

在 [Google adapter](../../../tinysoul/llm/adapter/google/generate_content.py) 中：

- 移除先通过 `types.ThinkingConfig(thinking_level=...)` 触发 SDK 本地旧枚举校验并产生 `UserWarning` 的中间构造。
- 将 `_wire_thinking` 整理为直接从已通过 `AdapterSpec.validate_options` 校验的模型参数构造 wire 字典的单一 SDK 边界辅助函数：

```python
def _wire_thinking(
    *,
    reasoning_effort: str | None,
    thinking_budget: int | None,
    include_thoughts: bool | None,
) -> types.ThinkingConfig | None:
    # google-genai 2.31+ forwards nested ThinkingConfig fields without aliases and
    # warns on newer levels (e.g. XHIGH) not yet listed in its local enum.
    payload: dict[str, object] = {}
    if reasoning_effort is not None:
        payload["thinkingLevel"] = reasoning_effort.upper()
    if thinking_budget is not None:
        payload["thinkingBudget"] = thinking_budget
    if include_thoughts is not None:
        payload["includeThoughts"] = include_thoughts
    if not payload:
        return None
    return cast(types.ThinkingConfig, payload)
```

在 `GoogleGenerateContentAdapter.invoke` 中调用：

```python
thinking_config = _wire_thinking(
    reasoning_effort=request.model.reasoning_effort,
    thinking_budget=cast(int | None, options.get("thinking_budget_tokens")),
    include_thoughts=cast(bool | None, options.get("include_thoughts")),
)
if thinking_config is not None:
    config.thinking_config = thinking_config
```

效果：保留完全一致的 HTTP wire JSON（`thinkingLevel` / `thinkingBudget` / `includeThoughts`），彻底消除 `XHIGH` 及未来新增档位的 `UserWarning`，且无需为单个枚举值改动 `uv.lock` 锁文件。

### 2.4 Gemini 4 模型预设与全目录 `order` / `summary` 编排

#### 2.4.1 `gemini.toml` 完整目标配置（同步写入 `standard` 与 `development`）

文件：[标准模板](../../../tinysoul/assets/standard/configs/llm/models/gemini.toml) 与 [开发模板](../../../tinysoul/assets/development/configs/llm/models/gemini.toml)：

```toml
# Optional family: enable google and select these models in a task chain.
# Bindings and supported choices verified against Gemini 4 API on 2026-12-02.
# Image input uses prepared bytes; arbitrary remote image URLs are not advertised.
# Gemini 4 omits sampling parameters and uses automatic implicit prefix caching.

[llm.models.gemini-carbon]
family = "Gemini"
summary = "重型旗舰 · 深度长程推理"
order = 10
collapsed = false
adapter = "google-generate-content"
providers = [{ provider = "google", provider_model = "gemini-4-carbon" }]
context_window_tokens = 1048576
capabilities = [
  "text_input",
  "image_input",
  "json_object_output",
  "tool_calling",
  "reasoning_output",
  "prompt_cache",
]
reasoning_effort = "high"

[llm.models.gemini-carbon.adapter_options]
sampling = "omit"
include_thoughts = true
native_replay = "signed"
tool_choice_policy = "native"
json_output_with_tools = "native"
prompt_cache_mode = "implicit"
choices.reasoning_effort = ["low", "medium", "high"]
choices.sampling = ["omit"]
choices.prompt_cache_mode = ["implicit"]

[llm.models.gemini-neon]
family = "Gemini"
summary = "均衡主力 · 编码与多步代理"
order = 20
collapsed = false
adapter = "google-generate-content"
providers = [{ provider = "google", provider_model = "gemini-4-neon" }]
context_window_tokens = 1048576
capabilities = [
  "text_input",
  "image_input",
  "json_object_output",
  "tool_calling",
  "reasoning_output",
  "prompt_cache",
]
reasoning_effort = "high"

[llm.models.gemini-neon.adapter_options]
sampling = "omit"
include_thoughts = true
native_replay = "signed"
tool_choice_policy = "native"
json_output_with_tools = "native"
prompt_cache_mode = "implicit"
choices.reasoning_effort = ["low", "medium", "high", "xhigh"]
choices.sampling = ["omit"]
choices.prompt_cache_mode = ["implicit"]

[llm.models.gemini-hydrogen]
family = "Gemini"
summary = "高速轻量 · 日常高频执行"
order = 30
collapsed = false
adapter = "google-generate-content"
providers = [{ provider = "google", provider_model = "gemini-4-hydrogen" }]
context_window_tokens = 1048576
capabilities = [
  "text_input",
  "image_input",
  "json_object_output",
  "tool_calling",
  "reasoning_output",
  "prompt_cache",
]
reasoning_effort = "high"

[llm.models.gemini-hydrogen.adapter_options]
sampling = "omit"
include_thoughts = true
native_replay = "signed"
tool_choice_policy = "native"
json_output_with_tools = "native"
prompt_cache_mode = "implicit"
choices.reasoning_effort = ["low", "medium", "high", "xhigh"]
choices.sampling = ["omit"]
choices.prompt_cache_mode = ["implicit"]
```

#### 2.4.2 其余 8 个家族模板模型的 `order` 与 `summary` 对齐表

保持两套模板 `models/*.toml` 现有连接、窗口、能力和选项完全不变，仅按各家族“重型旗舰 → 均衡主力 → 高速轻量”梯度补充 `order`（步长 `10`，方便用户后续在中间插入自定义模型）与简明 `summary`：

| 文件 | 模型 ID | `order` | `summary` |
| :--- | :--- | :---: | :--- |
| `gpt.toml` | `gpt-astra` | `10` | `"重型旗舰 · 深度复杂推理"` |
| `gpt.toml` | `gpt-sol` | `20` | `"均衡主力 · 编码与综合任务"` |
| `gpt.toml` | `gpt-terra` | `30` | `"通用标准 · 兼顾质量与响应"` |
| `gpt.toml` | `gpt-luna` | `40` | `"高速轻量 · 高频调度与执行"` |
| `claude.toml` | `claude-fable` | `10` | `"超重型探索 · 复杂研究与规划"` |
| `claude.toml` | `claude-opus` | `20` | `"旗舰推理 · 架构与深度编码"` |
| `claude.toml` | `claude-sonnet` | `30` | `"均衡主力 · 日常工程与代理"` |
| `claude.toml` | `claude-haiku` | `40` | `"高速轻量 · 低延迟高频任务"` |
| `deepseek.toml` | `deepseek-pro` | `10` | `"深度推理 · 复杂分析与编码"` |
| `deepseek.toml` | `deepseek-flash` | `20` | `"高速多模态 · 日常主力与调度"` |
| `kimi.toml` | `kimi-latest` | `10` | `"旗舰综合 · 长窗口多模态推理"` |
| `kimi.toml` | `kimi-coding-latest` | `20` | `"高速编码 · 低成本代码专项"` |
| `qwen.toml` | `qwen-max` | `10` | `"旗舰综合 · 复杂推理与多模态"` |
| `qwen.toml` | `qwen-flash` | `20` | `"高速轻量 · 低延迟日常任务"` |
| `glm.toml` | `glm-latest` | `10` | `"旗舰主力 · 长窗口推理与工具"` |
| `minimax.toml` | `minimax-latest` | `10` | `"高速多模态 · 自适应思考执行"` |
| `grok.toml` | `grok-latest` | `10` | `"旗舰主力 · 多模态推理与代理"` |

### 2.5 新增 `presets/gemini.json` 运行方案

新增 [gemini.json](../../../tinysoul/assets/common/configs/presets/gemini.json)，与 [gpt.json](../../../tinysoul/assets/common/configs/presets/gpt.json) 保持完全同构的 `schema_version = 2` 声明形态及调用参数基线：

- `id`: `"gemini"`
- `name`: `"Gemini"`
- `description`: `"Phase1 使用 Gemini Hydrogen，Phase2 和 llm-action 使用 Gemini Neon。"`
- `included_scopes`: `["tasks", "routing", "retrieval"]`
- 任务模型分配：
  - `frame-phase1.models`: `["gemini-hydrogen"]`（高频语境控制与行动域选择使用高速 Hydrogen）
  - `frame-phase2.models`: `["gemini-neon"]`（域内参数生成使用均衡主力 Neon）
  - `llm-action.models`: `["gemini-neon"]`（回答、推理、长文与检索模型步骤使用 Neon）
- 其余任务调用参数、重试切换参数、`action.models.bindings = []`、`loop.cycle.phase1/2_task_profile`、`retrieval = {}`、`include_budgets = false` 与 `gpt.json` / `tasks.toml` 严格一致，确保 `test_packaged_model_presets_match_or_switch_all_task_chains` 仅检出三处 `models` 变更且 `validation_issues == []`。

---

## 3. 改动文件清单与实施阶段

### 3.1 涉及文件清单

| 类别 | 文件路径 | 改动内容 |
| :--- | :--- | :--- |
| LLM 协议模型 | `tinysoul/llm/protocol/models.py` | `ModelSpec` 增加 `summary: str = ""` 与 `order: int \| None = None` 及 `__post_init__` 契约校验 |
| LLM 配置解析 | `tinysoul/llm/config/sections.py` | `ModelConfigParser` 允许并解析校验 `summary` 与 `order` |
| Google 适配器 | `tinysoul/llm/adapter/google/generate_content.py` | `_wire_thinking` 直接组装 wire 字段，消除 `XHIGH` 等新档位触发的 SDK 枚举 `UserWarning` |
| Infra 配置目录 | `tinysoul/infra/config/catalog/models.toml` | 新增 `llm.models.*.summary` 与 `llm.models.*.order` 字段描述 |
| 项目模板（双套同步） | `tinysoul/assets/{standard,development}/configs/llm/models/gemini.toml` | 移除 `gemini-argon/pro/flash`，新增 `gemini-carbon/neon/hydrogen`（默认 `high`） |
| 项目模板（双套同步） | `tinysoul/assets/{standard,development}/configs/llm/models/{gpt,claude,deepseek,kimi,qwen,glm,minimax,grok}.toml` | 为各家族模型补齐梯度 `order` 与单行 `summary` |
| 运行方案预设 | `tinysoul/assets/common/configs/presets/gemini.json` | 新增 Gemini 运行方案预设（Hydrogen + Neon 组合） |
| 设计与协议文档 | `docs/design/llm.md`、`docs/endpoint/configuration.md`、`tinysoul/assets/common/README.md` | 说明展示字段和 Google 工具组合；更新方案表及既有实例手工升级注意事项（旧模型、任务和已保存方案） |
| 单元测试 | `tests/llm/test_models_and_registries.py`、`tests/llm/config/test_config.py`、`tests/llm/adapter/test_messages_and_generate_content.py` | 覆盖 `ModelSpec` / `ModelConfigParser` 对 `summary` 与 `order` 的合法及非法边界、`GoogleGenerateContentAdapter` 在 `reasoning_effort="xhigh"` 下的 wire JSON 与零告警断言 |
| 配置读写测试 | `tests/infra/config/editing/test_config_controller.py` | 设置 / 读回 / 删除展示字段，不改变当前运行方案的声明匹配 |

### 3.2 阶段检查项

- [x] **B1 领域、配置和目录**：模型与 parser 的正反例及两套 catalog 叶子覆盖通过。临时标准项目通过 Endpoint `PATCH` 把 Hydrogen 的 `order` 从 30 设为 0，`GET` 读回，再删除并确认字段缺失；三个任务模型链与 DeepSeek 方案匹配均未改变。
- [x] **B2 Google 适配器**：锁定 SDK 的 MockTransport 覆盖 `XHIGH` 无枚举告警、`thinkingBudget=-1`、`includeThoughts=false`、`AUTO + JSON`、无工具 JSON、显式 prompt 和 `ANY`。`ANY + 原生 JSON` 在可缓存前缀下仍零 HTTP 请求，错误为模型范围的 `CAPABILITY`。上线前外部复核使用包内模型配置与合成输入：Hydrogen `XHIGH` 产生签名工具调用，同模型回放结果成功，Neon 禁用工具时返回有效 JSON；共三次真实生成，不包含项目上下文。未升级 SDK。
- [x] **B3 模板与方案**：分别初始化两版，用结构化配置对照 §2.4 核查九个家族、20 个模型；其余 17 个模型扣除展示字段后与修改前配置相同。两版初始都匹配 DeepSeek；Gemini 预览只有三个候选数组变化，应用后从文件读回 Hydrogen / Neon / Neon，provider 配置不变。标准版通过真实 Agent 激活；开发版通过配置事务与真实 LLM parser 验收，未启动其余开发能力。
- [x] **B4 文档与门禁**：已同步 LLM 设计、Endpoint 配置协议和项目模板 README。§4.1 聚焦 295 项通过，另单测配置展示字段读写通过；Fast 1444 项、Full 1603 项通过（3 项 external 不属 Full），`ty check`、`git diff --check` 通过。后端归档；配套前端计划仍单独待办，不代表已实现 UI。

---

## 4. 验证门禁与可行性自检

### 4.1 本地验证命令

```powershell
# 1. 聚焦测试（LLM 领域/配置/Google 适配器 + Infra Catalog + 项目初始化与运行方案）
uv run --locked --extra dev python scripts/test.py --suite full tests/llm tests/infra/config/descriptors/test_config_catalog.py tests/gateway/project/test_initializer.py

# 2. 日常 Fast 测试
uv run --locked --extra dev python scripts/test.py

# 3. 完整本地门禁（Full + 类型检查）
uv run --locked --extra dev python scripts/test.py --suite full
uv run --locked --extra dev ty check
```

### 4.2 合理性与边界自检

真实 Google 短请求仅作为显式外部验收，不纳入 Fast/Full；不在代码、计划或测试工件保存凭据。

1. **所有权与依赖方向**：`summary` 与 `order` 归 `llm.protocol.models` 持有，`infra.config.catalog` 仅提供展示描述，不引入反向依赖或额外缓存表。
2. **模型可见语境纯净**：两个新字段仅停留在 `ModelSpec` 与配置投影面，不进入任何提示词、工具 schema 或 Observation 模型请求负载。
3. **异常三层语义对齐**：`ModelSpec` 直接构造错误使用 `LLMContractError`；TOML 动态边界错误在 `ModelConfigParser` 转换为带精确字段 `key` 的 `ConfigError`；不抛裸 `ValueError` / `TypeError`。
4. **模板与旧测试零冲突**：仓库现有测试均使用小型自建配置，未硬编码 `gemini-pro/flash/argon` 名称；`test_config_catalog.py` 要求所有打包 TOML 叶子键均有 catalog 描述，已由 §2.2 覆盖；`test_initializer.py` 对打包 preset 的单模型切换断言已由 §2.5 严格对齐。
5. **前后端独立可推进**：本计划不新增专用 HTTP 接口，后端先行或并行落地均不会破坏现有前端；前端读取 `value.summary` 与 `value.order` 即可完成排序与展示升级。
