# 跨供应商Schema投影与TurnTrace叙事实施细节提示（Tips）

- 日期：2026-12-09
- 状态：`done`（随主计划核对归档；采纳情况见文末）
- 关联主计划：[跨供应商工具Schema投影、TurnTrace叙事统一与Session线索打磨后端执行计划](20261209-done-跨供应商工具Schema投影、TurnTrace叙事统一与Session线索打磨后端执行计划.md)
- 用途：记录主计划落地编码前核查出的 3 处代码级隐蔽细节、根因与建议处理方式，避免实施时踩坑或影响无关适配器。

---

## Tip 1：OpenAI 显式 `"strict": False` 仅落在 Responses 构造路径，保持 Chat 省略语义不变

### 现象与原因

1. **当前共用代码位置**：[tinysoul/llm/adapter/openai/payloads.py](../../../tinysoul/llm/adapter/openai/payloads.py) 第 367–389 行中，`to_responses_tool` 与 `to_chat_tool` 共用同一个 `function_payload(tool)`：
   ```python
   if tool.strict is not None:
       function["strict"] = tool.strict
   ```
   内置 56 个 Action 的 `ToolSpec.strict` 均为 `None`，因此当前两条路径都会**省略** `"strict"` 键。
2. **两条 API 协议对“省略 `strict`”的解释相反**：
   - **OpenAI Responses API（`POST /v1/responses`）**：省略 `strict` 时，服务端默认尝试按严格模式规范化 Schema；必须显式发送 `"strict": false` 才明确进入普通函数调用模式。
   - **Chat Completions API（`POST /v1/chat/completions`）**：省略 `strict` 本就代表普通（非严格）模式；且共用 `OpenAIChatAdapter` 的第三方兼容网关（[kimi.py](../../../tinysoul/llm/adapter/models/kimi.py)、[deepseek.py](../../../tinysoul/llm/adapter/models/deepseek.py)、[glm.py](../../../tinysoul/llm/adapter/models/glm.py)、[minimax.py](../../../tinysoul/llm/adapter/models/minimax.py)）中，部分端点（如非 `/beta` 的 DeepSeek、GLM、MiniMax）对 `tools[*].function.strict` 字段本身较敏感。

### 实施建议

- **按协议分流序列化**：
  - 仅在 `to_responses_tool`（或原生 Responses 路径）中，当 `tool.strict is None` 时显式写出 `"strict": False`（`tool.strict is True` 仍保持 `"strict": True` 且绝不降级）；
  - `to_chat_tool` 继续保持仅在 `tool.strict is not None` 时才写出 `"strict"` 字段，从而确保 `Kimi`、`DeepSeek`、`GLM`、`MiniMax` 的出站报文保持零字节变化。
- **Responses 外部最小合成探测建议**：
  - 在 `external` 对照验证显式 `"strict": False` 时，建议同时覆盖两类最小合成工具样本：
    1. **带完整根 `properties` 的根级 `oneOf`**（对应 `inspect` / `diff` / `search` / `execution.run|start`）；
    2. **属性内无 `type` 的值类型联合 `oneOf`**（对应 `memory.search` 的 `query` 与各 `*.search` 的 `where.<field>`）。
  - 这样可以一次确认 Responses 服务端解析器在 `strict: false` 下是否完全接受原 Schema，还是仍对根级或任意深度的 `"oneOf"` 关键字本身做语法拒绝，从而严格按证据决定是否需要最小转换。

---

## Tip 2：`WakeReason.SOURCE_UNAVAILABLE` 唤醒时补齐 `TurnInbox` 丢失的失效来源标识

### 现象与原因

1. **代码位置**：[tinysoul/kernel/loop/interaction/inbox.py](../../../tinysoul/kernel/loop/interaction/inbox.py) 第 816–817 行与第 866–886 行（`_ready`、`_unavailable_source`），以及 [tinysoul/kernel/loop/turn.py](../../../tinysoul/kernel/loop/turn.py) 第 433–472 行。
2. **根因**：
   - 当 `core.wait` 等待的环境事件源进入 `FAILED` 或 `DISABLED` 状态时，`self._unavailable_source(condition)` 已经匹配并返回了具体的 `SourceStatus`（包含 `unavailable.source`，如 `"workspace.fswatch"`）。
   - 但 `_ready()` 第 816–817 行当前直接丢弃了该返回值：
     ```python
     if self._unavailable_source(condition) is not None:
         return WakeReason.SOURCE_UNAVAILABLE, None, None, None, None
     ```
   - 这导致 `wait_for_cycle()` 产出的 `CycleReadiness.wake_topic` 与 `CycleReadiness.wake_source` 全部为 `None`。若 `TurnRunner` 仅读 `readiness` 生成 `wait_resumed` 文本，模型只能得知“某个监听源不可用”，而不知道究竟是哪个来源/主题停止了投递。

### 实施建议

- 在 [inbox.py](../../../tinysoul/kernel/loop/interaction/inbox.py) 第 816–817 行顺手透传已匹配到的主题与来源标识：
  ```python
  if (unavailable := self._unavailable_source(condition)) is not None:
      return (
          WakeReason.SOURCE_UNAVAILABLE,
          None,
          None,
          condition.topic,
          unavailable.source,
      )
  ```
- `turn.py` 构造 `wait_resumed` 叙事时，也可在 `readiness.wake_topic` / `readiness.wake_source` 为空时兜底读取 `pending_wait.topic` / `pending_wait.source`。这样生成的单行恢复提示能直接指明失效来源（如 `workspace.fswatch`）及有效下一步（改用主动动作检查或向用户说明，不再继续等待该事件源）。

---

## Tip 3：`ActionPhaseResult` 正向文本投影时严格白名单读取 `frame_data`，过滤内部异常类名

### 现象与原因

1. **代码位置**：
   - [tinysoul/kernel/action/planning/scope.py](../../../tinysoul/kernel/action/planning/scope.py) 第 171–191 行（Phase 2 `ActionPhaseResultStage.SCOPE`）
   - [tinysoul/kernel/action/execution/preparation.py](../../../tinysoul/kernel/action/execution/preparation.py) 第 115–135 行（Phase 3 `ActionPhaseResultStage.PREPARE`）
   - [tinysoul/kernel/loop/phases/phase2.py](../../../tinysoul/kernel/loop/phases/phase2.py) 第 98–103 行与 [phase3.py](../../../tinysoul/kernel/loop/phases/phase3.py) 第 135–142 行
2. **根因**：
   - 目前两处 `ActionPhaseResult.failure.feedback` 仅存简短固定句 `"Action scope preparation failed."` 与 `"Action batch preparation failed."`，单看 `feedback` 既未说明“本次没有动作被执行”，也未包含已选域或 `disposition=STOP` 的恢复指引。
   - 同时，`ActionPhaseResult.frame_data` 中混合了**模型侧业务上下文**与**内部 Python 异常诊断**：
     - `scope.py`：`{"error_type": type(exc).__name__, "selected_domains": list(selected_domains)}`
     - `preparation.py`：`{"error_type": type(exc).__name__}`
   - 若直接通用遍历 `frame_data` 拼进文本，会把 `ActionContractError` / `ActionInvariantError` 等内部 Python 异常类名暴露给模型，违反 `AGENTS.md`“局部失败保留稳定有限原因和短反馈，不携带原始异常”的约束。

### 实施建议

- 在 Loop 侧将 typed `ActionPhaseResult` 投影为单行 `phase_note` 时，**只读取明确的类型字段与安全白名单业务键**：
  1. **阶段与执行事实（`result.stage`）**：
     - `SCOPE`：明确说明所选域未能准备好可用的动作作用域，本次未进入动作生成与执行；
     - `PREPARE`：明确说明本次动作批次准备失败、**整批动作均未执行**（不伪造单个工具的 `action_result`）。
  2. **白名单业务上下文**：仅显式读取并校验 `result.frame_data.get("selected_domains")`（字符串列表），**显式忽略 `error_type` 及其他未知内部诊断字段**（`ActionPhaseResult` 对象本身仍保留 `frame_data` 供内部断言与诊断使用）。
  3. **局部 `disposition` 自然语言转译**：当 `result.failure.disposition is ActionFailureDisposition.STOP` 时，将其译为针对当前尝试的局部指示（如 `Do not retry the same selection/batch unchanged; choose domains with available actions or adjust the action combination.`），避免模型把局部 `STOP` 误读为需要终止整个 Turn。

## 实施核对

1. **采纳 Responses / Chat 分流。** Responses 发明确布尔值；Chat 和专用 Chat 适配器没有因普通工具增加 `strict`。本地 SDK 出站验证已跑；两种合成样本亦有独立的 external 测试入口，未运行线上探测。
2. **采纳来源回传，并同步约束。** `SOURCE_UNAVAILABLE` 必须有实际匹配的 `wake_source`，`wake_topic` 仅在等待条件指定时存在；普通 EVENT 的 topic/source 配对校验不变。没有在 TurnRunner 回退到期待中的 source/topic，避免把过滤条件误写为事实。已测仅来源、指定来源及主题、以及仅主题等待在下一 Cycle 中可辨认失效来源。
3. **采纳字段白名单。** SCOPE 仅读取校验过的 `selected_domains`；PREPARE 不读任意诊断字段。两者都从 typed 阶段与局部恢复意图生成叙事。测试注入私有错误标记，确认 note 不含标记但仍有执行事实与下一步；机器诊断对象未被裁剪。
