# LLM 绑定重试与 Phase 配置契约校准执行计划

- 状态：`done`；日期：2026-12-05 UTC。范围、实施结果与验收如下。
- 背景：开发模板单模型三绑定，503/503/503 与 401/503/503 在旧十轮策略下分别可达 60、50 次请求。生成步骤、逻辑 LLM Task 和 Agent Cycle 不能混为一谈。

## 设计与变更范围

1. `LLMTaskRunner._run_step` 按模型持有其本步骤已拒绝的 provider ID，替代原本仅标志“是否尝试过模型”的集合。`_try_model` 只从当前有资格的绑定中按序执行；以 adapter 已归类的 `kind + scope` 为准，不再解释 HTTP 字符串。provider 范围的 AUTH、CONFIG、明确的 CAPABILITY 拒绝不再服务于同一步骤；MODEL 范围错误仍沿模型链切换。TRANSIENT 保留原地重试，失败后若还有链轮可在下一轮继续尝试。PARSE/UNKNOWN 不主动触发新轮，也不永久屏蔽；CONTEXT_LIMIT 不作永久拒绝。全部原始可路由绑定均报告容量不足才使用原容量路径，不能因过滤缩小分母而误报。跳过绑定不占尝试号、不发尝试 Observation、不产生 provider 切换等待；成功偏好仍以完整配置顺序判断，不污染代内路由状态。
2. 记录与单次 `_run_step` 同生命周期：补齐工具、新任务、压缩后重建请求和并发任务独立。保留逻辑 Task 的推理强度快照、attempt 计数、取消与时限。无全局熔断、持久化或新策略开关。
3. `RetryPolicy`、配置目录的新建任务模板、开发/标准的三条任务及四份 v2 preset 都设 `max_cycles=5`。原地重试 1 次、等待、偏好窗口和显式用户覆盖保持不变；不改 Loop 或 Reflection 预算。预装 Phase1/2 声明 `["text_input","tool_calling"] / none / required`，Action 默认保持 `["text_input"] / json_object / disabled`。不按 profile 名在 parser 中强制特殊值。模型能力字段文档说明模型声明、adapter 增强与运行时硬约束的区别，不增加无证据的能力标志。
4. Orca 候选仅为 `deepseek/deepseek-v4.1-flash-1017` 与 `deepseek/deepseek-v4-pro-0813`；先用临时候选配置、显式 Orca binding 和合成输入进行外部测试，再决定模板替换。两款需在原思考配置下验证 JSON、工具/结果往返和原生推理回放；Flash 另需验证图片字节、公开 HTTPS 图片 URL。只更改通过验收的 Orca 绑定，不改内部模型 ID、官方/OpenCode、provider 顺序或能力。没有凭据或验收失败则保留旧绑定，记录阻塞，不把目录查询或跳过当成通过。
5. 文档同步：LLM 设计、配置目录描述、项目 README/Endpoint 配置说明。配置查询已投影 catalog，无需新 HTTP 路由。前端若另有任务创建/未设值的硬编码缺省，交接前端 owner 读取 catalog，不在后端工作中修改 `visualization/`。不做方案预览、降档、输出预算策略或已有项目迁移。

## 实施与验收

- [x] **R1 重试。** 确认同一步骤只有 provider 范围的 AUTH / CONFIG / CAPABILITY 加入该模型的跳过集合。以单模型三绑定、原地重试一次验证：持续 503/503/503 各 10 次，401/503/503 为 1/10/10，401/401/401 各一次。另一用例中 503 连续两次后下一轮恢复成功，跳过前一条拒绝的绑定没有新增切换等待。已覆盖事件计次、混合容量不误触发压缩、PARSE/UNKNOWN、不跨模型/补齐/新任务；取消、全容量与强度快照既有用例通过。
- [x] **R2 配置。** 逐个初始化两套项目，初始都匹配 DeepSeek；预览、应用、读回四套方案。标准项目使用真实 Agent 激活，开发项目走配置事务和真实 parser，未开启开发机的外围服务。三条链上限均为 5，显式 10 仍解析为 10；两个 Phase 为文本+工具 / 无正文 / 必选，Action 保持文本 / JSON / 禁用工具。纯文本备用在 `llm.tasks.<profile>.required_capabilities` 被拒绝。对照原模板及原方案确认除约定字段与方案更新时间外未变，Loop/Reflection 预算、输出上限和 provider 顺序不变。
- [x] **R3 快照。** 用临时候选项目指定 `TINYSOUL_RUN_REAL_LLM_API=1`、`TINYSOUL_REAL_PROVIDER=orca`、`TINYSOUL_REAL_MODELS=deepseek-flash,deepseek-pro`，通过 `scripts/test.py --suite external` 定向运行两款的 `test_real_model_json/tools/reasoning_replay`，另跑 Flash 的 `test_real_model_image` 和 `test_real_model_remote_image_url`。8 项通过，无跳过（报告 `ace6f9a30ec944f389cae097aa5f48c3`）。SDK 仅访问 Orca Chat Completions，使用上述两个新 `provider_model`；确认工具调用/结果、原生推理状态传回后的回答、Flash 字节及公网 URL 图片内容。验收后才替换两套模板的 Orca 项，未宣称验证其它路由或新增能力。
- [x] **R4 交付。** 已同步设计、配置契约、初始化 README 和配置目录。下列本地门禁全部通过，计划归档。前端单独交接：`visualization/src/features/settings/models/LlmTaskChainsPage.tsx` 在缺失 `max_cycles` 时仍显示字面值 10；新建和预装的显式 5 不受影响，旧项目省略字段时 UI 应读取 catalog 默认值。本次未修改前端、旧项目或其已保存方案。

### 验证命令与结果

```
uv run --locked --extra dev python scripts/test.py --suite full tests/llm tests/infra/config/descriptors/test_config_catalog.py tests/gateway/project/test_initializer.py
uv run --locked --extra dev python scripts/test.py
uv run --locked --extra dev python scripts/test.py --suite full
uv run --locked --extra dev ty check
git diff --check
```

聚焦 311 项、Fast 1461 项、Full 1621 项通过；外部验收单独运行。`ty check` 与差异空白检查通过。

### 改动文件

- Runner / 配置：`tinysoul/llm/execution/task.py`、`tinysoul/llm/protocol/routing.py`、`tinysoul/infra/config/catalog/models.toml`。
- 资产：`tinysoul/assets/{standard,development}/configs/llm/{tasks.toml,models/deepseek.toml}`、`tinysoul/assets/common/configs/presets/{claude,deepseek,gemini,gpt}.json`。
- 契约与迁移说明：`docs/design/llm.md`、`docs/endpoint/configuration.md`、`tinysoul/assets/common/README.md` 及本计划。
- 测试：`tests/llm/execution/test_routing.py`、`tests/llm/config/test_config.py`、`tests/llm/adapter/test_real_provider_api.py`。
