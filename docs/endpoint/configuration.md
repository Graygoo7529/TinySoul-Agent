# Configuration

本页描述 Agent 配置的结构化查询、编辑和激活协议。前端读取后端投影、维护本地草稿并提交修改；配置 owner 校验候选并经 Infra 写回项目文件，Endpoint 只映射协议。新增文件须进入受管加载范围，保存与生效遵循下述 PATCH/apply/reload 语义。整体职责见 [统一配置链路](../design/infra.md#统一配置链路)。

## 上下文窗口配置

`context.max_window_tokens` 是 catalog 中的可选正整数，单位为 tokens。它通过现有配置查询、草稿、PATCH/apply/reload 读写；删除该声明恢复为使用模型窗口，不写 TOML null。两套模板默认 262144；其它更高优先级配置来源仍遵循既有覆盖规则。

`llm.models.<id>.context_window_tokens` 是模型标称窗口。后端对每个候选模型取标称窗口与全局上限的较小值作为有效窗口，输入、工具、回放和预留输出共同占用；压缩触发与恢复目标使用此窗口。配置视图提供两种原始值，不增加持久化的有效窗口字段。

## Execution 输出编码

`execution.interpreters.<python|bash|powershell|cmd>.output_encoding` 是配置 catalog 中的字符串字段，使用现有配置读取、PATCH/apply/reload。Python/bash 默认 `utf-8`，PowerShell/CMD 默认 `platform`；platform 在 Windows 使用 OEM 代码页，其它平台使用 UTF-8。更换为 pwsh 时可显式设为 `utf-8`。未知或非文本 codec 通过既有 `config.invalid` 返回，保存不会立即改变活动世代。

`GET /v2/config/actions` 中 execution.run/start 的有效 schema 含可选 `output_encoding`，省略时沿用解释器配置；该参数仅指定如何解码本次 stdout/stderr。模型无需每次填写编码。Job 日志和 collect 返回的文本统一为 UTF-8，stdin 继续使用既有 UTF-8 契约。没有新增配置路由或外部执行 API。

## 出站网络配置

网络设置复用配置 catalog、草稿、PATCH/apply/reload，并由 `GET /v2/config/network` 提供只读的脱敏路由概览。`network` 是一个原子 object；选择另一模式时整体替换，避免 direct/inherit 残留旧地址。支持 `mode = inherit | direct | override`；仅 override 接受 `http_proxy`、`https_proxy`、`no_proxy`，至少填写一个代理地址。override 完整替换父配置，未填协议直连；no_proxy 未填写默认绕过 localhost/127.0.0.1/::1，空字符串不绕过。

`no_proxy` 是逗号分隔的目标绕过列表，支持 IP、域名及子域、可选端口和 `*` 全部直连。未填端口匹配该主机的全部端口；例如 `example.com:443` 只绕过该域及子域的有效 443 端口，包括省略端口的 HTTPS URL。它按请求目标匹配，不按代理服务器地址或目标 DNS 解析结果匹配，也不授予 Web 私网访问权限。该语义适用于 TinySoul 装配的 HTTP 客户端；子进程接收相同配置的环境提示，具体遵循方式由外部程序决定。接口字段与保存、apply/reload 流程不变。

| 配置路径 | 上级 |
| --- | --- |
| `infra.network` | Infra 读取的 dotenv/process 常规代理环境 |
| `llm.providers.<id>.network` | infra.network |
| `llm.providers.<id>.endpoints.<mode>.network` | provider.network |
| `infra.model_services.providers` 数组项的 network | infra.network |
| `capabilities.expand/subagent/web.network`、`execution.network` | infra.network |
| MCP server / ACP agent / `capabilities.web.kimi.network` / execution interpreter 内的 network | 所属模块 network |

```toml
[infra.network]
mode = "override"
http_proxy = "http://127.0.0.1:7897"
https_proxy = "http://127.0.0.1:7897"
no_proxy = "localhost,127.0.0.1,::1"

[llm.providers.opencode]
enabled = false
api_key_envs = ["OPENCODE_API_KEY"]
cache_key_header = "x-opencode-session"
```

两个 profile 的根配置位于 `configs/infra/network.toml`；standard 默认 inherit，development 默认使用本机 `127.0.0.1:7897` 的 override。发布模板仍可按项目需求修改。普通代理变量由 Infra 显式解释，不通过 SDK 隐式环境发现；进程来源优先于 dotenv。同一来源小写变量优先；`ALL_PROXY` 仅补未声明协议。TOML/TINYSOUL_ 的普通配置来源优先级保持不变。配置校验不探测网络；影响运行的修改在 apply/reload 激活。保存后的 Anthropic 能力查询立即使用保存配置自己的网络设置。

Provider/endpoint 等嵌套对象编辑保留其它字段；专用 provider 仍按原有数组整体提交，保持顺序。不存在旧的专用 provider.proxy。MCP/ACP 的 env/env_refs 不接受代理变量，使用所属 network。前端共用 NetworkPolicyEditor，继承提示显示上级位置，不模拟后端路由或隐含环境值。运行方案默认范围不增加网络字段。

`cache_key_header` 是通用 provider 的可选字符串。它仅把当前请求已有的 PromptCache.key 写到指定头，无 key 时省略。与 provider/endpoint 的同名静态 headers/header_refs 冲突时校验失败，头名称忽略大小写；不允许插值模板。普通 User-Agent 可在现有 headers 中覆盖；默认身份为 TinySoul。上述字段不进入 model options 或模型上下文。

## 网络状态概览

`GET /v2/config/network` 返回 `{root, consumers}`，根据当前已保存配置和环境快照计算网络路由。Endpoint 复用各 owner 的解析器，列出已配置 provider/endpoint、专用模型 provider、MCP/ACP 模块与条目、Web/Kimi Search、execution/解释器。未填写 `network` 时也返回默认继承；未启用的条目仍列出，不表示已经建立连接。每次查询重新读取保存配置，不激活运行世代、不探测网络、不修改配置。

每个条目的结构为：

| 字段 | 含义 |
| --- | --- |
| `path` | 网络策略的逻辑配置路径，用于前端定位对应页面；专用 provider 数组项使用稳定 id |
| `mode` | `inherit`、`direct` 或 `override` |
| `source` | 声明该策略的配置来源 id；默认策略无声明时为空，数组项使用所属数组来源 |
| `parent_path` | 直接上级策略路径；根为 null，继承环境变量 |
| `effective.http_proxy` / `https_proxy` | `{scheme, host, port}` 或 null（直连）；未指定端口为 null；不包含用户名、密码 |
| `effective.no_proxy` | 绕过地址列表，对上述协议代理继续生效 |

该投影不含密钥或完整环境；配置错误沿现有 422 `config.invalid` 返回。前端分别呈现 HTTP/HTTPS 路由，根编辑仍提交 `infra.network` 原子草稿，消费者覆盖仍在原页面编辑。保存/应用/重新读取配置后刷新概览；尚未激活的差异由全局配置状态呈现。

## 查询

- `GET /v2/config?view=saved|active`：默认 saved；active 来自最后成功发布的配置快照，saved 读取当前配置文件。两者都包含 activity、sources、effective fields、Runtime generation/activation、LLM Provider 凭据就绪状态和 process shell projection。pending_reload 比较保存值与活动值。
- `GET /v2/config/catalog`：Infra 维护的 surfaces、field groups、collections、field/document descriptors、choices 和 references。
- `GET /v2/config/context?scenario=user`：当前已激活情景的静态语境布局，空闲时可读。情景为 `user`（默认）、`home_reflection`、`memory_reflection`；未知情景返回 `422 config.invalid_scenario`，Endpoint 未绑定或不可用返回 `409 service.unavailable`。
- `GET /v2/config/actions?scenario=user`：当前 Runtime Generation 指定情景的 domain/action 定义、visibility、selection、granted/supported/available、runtime policy、tool schema、execution、model_uses、retrieval、source binding。scenario 支持 user、home_reflection、memory_reflection，默认 user；未知情景返回 422 config.invalid_scenario。

Action catalog 是配置页面的运行时投影，不是聊天 Action API；它由当前 Generation 的 ActionEngine 生成，Endpoint 不缓存。

Context 布局返回 `generation_id`、`scenario`、`window` 与按实际装配顺序排列的 `segments`。窗口取 `config_limit_tokens`（已激活配置上限）和 `model_limit_tokens`（Phase1/2 首选模型窗口的较小值）中非空来源的最小值；未设置的来源为 `null`，两者均缺时参考值为 131072。另给出 `reference_window_tokens`、`trigger_ratio`、`target_ratio`、`trigger_tokens` 与 `reserved_overhead_tokens`。这不是某次调用命中的模型窗口。

每段给出 `id/owner/slot/shape/order/capabilities` 和预算声明（模式、上下限、权重、目标比例、是否参与全局回收）。`budget.config` 将可编辑属性映射到 `/v2/config/catalog` 的 `fields[].path`，而非当前模式的生效字段列表。豁免段的 `config` 和 `target_ratio` 为显式 `null`；不可编辑的映射子键不出现。例如 Workspace 只返回 `max_tokens` 的路径。样例见 [config-context.json](contracts/examples/config-context.json)。

PATCH 保存后布局不变，成功 apply/reload 后才换代，激活失败仍返回上次成功的布局。布局不计算草稿或候选模型，不含本轮弹性池、实占、引用或折叠。客户端应按 `(generation_id, scenario)` 与活动 Overview 配对；不能把旧代模型窗口当成草稿更换任务链后的精确预览。

`GET /v2/config/catalog` 的 collection 条目中，`create_source` 是可选字符串；未声明时省略该字段。Provider、任务链等保留固定创建来源；`llm.models` 不声明默认文件，由前端根据 family 与当前 saved + draft 来源选择目标。`allow_create` 独立表达是否允许创建，不能以缺少固定来源判断集合不可创建。新文件使用 `create_source` 操作，已加载空文件直接使用 `set`；同批向一个新文件添加多个模型只声明一次创建。PATCH 操作始终携带明确的 source_id。

selection 的 enabled/source 表示按“动作情景→域情景→动作 default→域 default→true”解析出的值与来源。unavailable_reason 为 not_granted、executor_unavailable、hidden 或 null。用户通过同一 PATCH 文档事务编辑 visibility.default 或 visibility.scenarios 对象；runtime.enabled 和 loop/reflection 的旧动作开关表不再接受。三个情景共用候选校验，显式启用未授权动作时拒绝保存，单纯域默认选择不增加授权。

`execution` 只含 executor 身份与 options，不再包含 backend kind/handler。`model_uses` 按 consumer 返回 operation、implementations、各实现的 options 约束、embedding_owner 和当前 binding；binding 含 consumer、implementation、target、options。`retrieval` 返回已登记的 source、operation、属性范围、Context 选项和分页/输入预算；tool.schema 由同一 retrieval policy 编译。模型侧 ActionCall 选择六个操作函数的组合、抽象语义和业务参数；操作内部的 implementation/provider/model 由用途配置透明绑定，Search 请求不携带这些内部实现选择。

`GET /v2/config/catalog` 描述 `action.models.bindings`、`action.retrieval` 和 `infra.model_services.providers/models/uses`。Action retrieval policy 只声明六个高层操作的来源、步骤、范围和预算；各操作内部的 implementation/provider/model 由对应 model-use binding 配置，Search 请求不携带这些选择。PATCH 以完整对象替换值；provider 的 api_key_env 是环境变量名称，对应凭据值脱敏。专用 model 的 provider_bindings 按数组顺序切换；Embedding 的 dimensions/batch_size 属于 model；use 通过 model_id 绑定一对一能力。Home 的 `home.search.embedding_use` 与 Memory 的 `memory.search.embedding_use` 引用同一模型目录中的逻辑用途，各自维护索引。

配置形态、consumer、实现/target/options 和来源支持的 source/operation 在候选编译时校验；已选模型依赖在有效动作装配和激活前校验。未选专用目录可以保留未就绪凭据。当前结构见 [模型使用与检索设计](../design/action-model-retrieval.md)，本轮契约与验收见 [检索执行计划](../analysis/done/20260927-done-检索统一内容流与来源契约执行计划.md)。

`runtime.llm.providers` 是当前 Runtime Generation 的只读、无 secret 投影。每项包含 Provider `id`、`credential_state`（`configured` 或 `missing`）以及声明的 `api_key_envs`；它不复制 `enabled`，后者继续由 effective fields 表达，也不返回任何凭据值。

`GET /v2/config/catalog` 也描述 `capabilities.expand.servers.*` 与 `capabilities.subagent.agents.*` 的集合、传输/命令、环境引用和有界运行限制。`env`/`headers` 保存可见的非敏感固定值；凭据使用 `env_refs`/`header_refs`，其 value 为环境变量名称，由 owner 装配时解析并覆盖同名固定值。引用名称可见，对应 dotenv/environment 的值在 sources/effective fields 中脱敏。候选 PATCH 只检查配置形态、本地依赖、可执行文件和引用是否就绪，不启动外部服务或枚举远端工具；首次 Action 才建立连接。

MCP `tools` 是完整对象值，`tools_default` 提供默认选择、单项覆盖。编辑含点或数字的远端工具名称时，PATCH 路径止于 `capabilities.expand.servers.<id>.tools`，把工具选择映射整体作为 value；这些名称不被展开为配置路径。所有 catalog 标记为 object 的字段均保留这种对象边界。

## 检索配置与结果

action.retrieval 的 catalog value_kind 为 object。home.search、core.context.search 等含点 Action ID 是 map 内原子键，不是层级路径。前端读取当前完整 map，修改其中的 Action，再以 source_id=project:configs/action/retrieval.toml、path=action.retrieval、op=set 提交整个 value；其它 Action 项也须保留。保存后仍按普通 reload 流程激活，不 PATCH action.retrieval.home.search.page 等子路径。

retrieval.where 与 tool.schema 来自 owner 的 typed 属性声明：日期允许 YYYY-MM-DD 的值或 before/after，集合属性允许包含条件。Memory query 显式提供 document_ref 变体；refs 可没有 steps，也可直接 filter/rerank。MCP query 表达 literal/regex，directory → select/rerank 表达没有词面预筛的语义发现。具体允许能力以当前情景 catalog 为准。

某个 Action 的 retrieval.operations 为空时，仍可调用已开放的 source；其 tool.schema 允许省略 steps 或传入空数组，非空步骤不合法。客户端应以实际 catalog 中的操作集合和 schema 为准。

SearchPage 是 Action/SDK 结果；页面 POST search 直接返回同一契约，见 [浏览与定位](inspection.md)。其契约如下：

| 内容 | 客户端解释 |
| --- | --- |
| result_handle、next_continuation | 前者供已启用的 result 来源再加工最终集合，后者仅用于下一次 continuation 请求；均绑定所属运行生命周期 |
| items[].content_coverage | 来源内容快照为 full、excerpt 或 metadata |
| items[].preview_coverage | 此页实际预览的覆盖，不能代替来源或模型输入事实 |
| items[].evaluation | 当前请求最后一次模型步骤的 op、step_index、input_coverage 及可用分数；无模型步骤可以省略 |
| items[].evidence | 真实片段的 ref、text、kind、location、basis、matches；空 basis 是普通内容预览 |
| evidence[].matches | 相对片段 text 的零起始 start、尾后 end，保留代表性命中种类和可选真实关系；不承诺列举全文全部出现位置 |
| coverage | 来源扫描与通道覆盖、本次步骤统计及最终成员数；分页不删候选 |

LLM 的 basis 为实际输入片段指认，Embedding 为真实向量贡献，decision model Score 不产生片段指认；不能把任何普通预览称作模型理由。result 派生保留来源内容及覆盖，清除旧模型评估后执行本次步骤，原视图仍保持旧评估。内部单元 ID 和模型短 ID 不暴露为持久资源身份。全文深读使用所属 owner 的 Inspect/read/describe。

## Mutation

`POST /v2/config/apply` 接受非空 `operations` 或 `preset_id`，必须且只能提供其中一种。候选统一校验并 prepare generation 后，原子保存文件并发布；发布前失败恢复此次事务触及的文件，保留调用前已经存在的 pending 配置。只有 idle 且没有排队根 work 时可激活。成功响应为 `state=active`、`generation_id`、`pending_reload=false`，并带 `changed_fields`、`changed_sources`、`matching_presets`。`reload` 沿同一发布流程激活已保存配置。

Web/Resource 的启用能力在候选世代构建时检查本机依赖与所需凭据，PATCH 不执行这些运行就绪检查。apply/reload 缺失依赖或凭据返回 `422 config.invalid`，`details.key` 为 `capabilities.web.dependencies.<id>`、`capabilities.resource.dependencies.<id>` 或 `capabilities.web.kimi.api_key_env`；依赖键是诊断位置，不是可编辑配置字段。关闭 Action visibility 不跳过已启用能力的检查，全部关闭的 capability 不检查其可选依赖。

已有项目升级 Kimi Web：将 `search_by_kimi` 的 `base_url/api_key_env/network` 移入 `[capabilities.web.kimi]`，在本机环境提供对应密钥（默认变量名 `KIMI_WEB_API_KEY`）；删除旧 `model/max_tool_rounds/max_search_tokens/max_output_tokens`。使用新版 Web Action Catalog，包含新的 `fetch_with_kimi` 定义；`search_by_kimi.enabled` 和 `fetch_with_kimi.enabled` 独立。标准模板默认均关闭，开发模板均开启。保存后须成功 apply/reload 才改变运行代。成功 search payload 为 `mode/results/result_count/truncated/untrusted_external_content`，溢出有 `see_more_at` 和 `hint`，无 `answer` 或模型 usage。

候选准备失败时，apply 不保存本次修改，保留调用前已有的 pending 配置；reload 保留已经保存的候选。两者均不更换当前世代或使其服务失效，修正候选后可以再次激活。非配置的 Runtime 激活失败仍返回 `500 config.activation_failed`，不统一降级为 422；当前不可激活仍为 `409 config.activation_unavailable`。

`GET/POST /v2/config/presets`、`GET/PUT/DELETE /v2/config/presets/{id}` 管理运行方案，方案记录存于 `configs/presets/`。

`llm.tasks.*.max_cycles` 是每个生成步骤的模型链遍历上限（含首轮），缺省为 5；不要从 `loop.user.max_cycles` 或 Reflection 预算推断此值。`/v2/config/catalog` 的 `llm.tasks` 新建模板也提供此默认值，已有显式值优先。预装 `frame-phase1/2` 要求 `text_input`、`tool_calling`，无独立回答正文且必选工具；包括链尾备用在内的每个模型都必须满足 `required_capabilities` 才能保存。`llm-action` 不继承此工具要求。

任务配置 `llm.tasks.<profile>.reasoning_efforts` 为可选对象，如 `{ "deepseek-flash": "low" }`。按整个对象 set / delete，只能引用 `models` 中的 ID 和该模型在当前选项下可用的档位；模型删改或重命名时应同批修正映射，不按数组下标绑定。缺失条目沿用模型强度。`allow_effort_override` 为布尔值，缺失时 false，仅控制临时写入，不影响基准。两项随完整任务 profile 捕获/恢复。两套新项目模板及四个预装方案的三个任务已开启；已有项目不会被升级程序改写。

`GET /v2/config` 的 `runtime.llm` 还包含当前代的 `reasoning_effort_control`（是否支持）、`reasoning_effort_choices`（模型 → 合法候选）、`reasoning_effort_overrides`（profile → 模型 → 临时值），不属于 saved/active 文件差异。用 active 字段组合滑块前，确认其 `generation_id` 与 `runtime.generation_id` 一致；不一致时重新读取。详见[运行态强度控制](runtime.md#运行态推理强度)。

- 创建请求为 `name, description?, include_budgets=true`。从当前配置文件捕获，不接收来源选择或草稿操作；保存方案只写方案文件。
- PUT 默认只修改名称/说明；提供 `capture: {include_budgets: true|false}` 时从当前配置重新保存定义。DELETE 只删除方案文件。
- 列表返回 `presets` 数组，摘要包含 `id/name/description/included_scopes/matches_current/validation_issues/created_at/updated_at/schema_version`；详情另含 `definition` 和可用时的 `changes`。
- `matches_current` 只比较方案声明项与当前配置文件。有效方案的 `changes=[]` 表示声明项一致；其它配置不参与匹配。
- `changes` 每项为 `{path: string[], before: JsonValue, after: JsonValue}`。path 是分段路径，含点 consumer ID 保持为一个段；模型顺序用完整有序数组表达，binding 按 consumer 对齐。before 为 null 表示未设置，after 为 null 表示恢复默认；响应保留这些 null，默认值由业务 owner 解释，不展开为猜测值。
- 无法构造或校验候选时返回 `validation_issues`，省略 `changes`。客户端应显示不可比较并禁止确认应用，不能把缺失字段当成空差异。

方案声明每条任务 profile 的完整配置、每个已捕获 Action consumer 的完整 binding、Phase1/2 路由，以及检索策略的 query.channels；可选包含执行与语境预算。应用时把这些声明项写回当前配置：任务按 profile、binding 按 consumer 更新，检索和预算只覆盖声明字段。任务中未声明的可选参数恢复默认；后来新增的任务、binding、检索 consumer 及未声明字段保留。空任务/绑定声明不表示清空整个集合。

包含预算的方案允许只声明已登记预算的子集，新捕获包含 `context.max_window_tokens`。未声明该预算时保持当前值；显式 null 表示删除配置声明、恢复 owner 默认。关闭 `include_budgets` 时不允许携带预算字段。方案详情与应用差异均按真实声明项生成，不为缺失预算补默认值。

方案只通过稳定 ID 引用模型，不捕获 `llm.models`、Provider 连接及凭据、专用模型目录、知识库 embedding_use、能力授权、路径或内容。只读来源或缺失依赖使候选不能符合声明时拒绝应用。预览与应用共用配置候选构造、校验和声明比较；读取详情不写文件。应用请求仍是 `{preset_id}`，服务端重新读取当前文件并沿既有流程保存和加载；差异为空也可应用。不提供预览 token 或第二套运行态 diff，文件与运行态的差异由全局配置状态负责呈现。

设置页与聊天入口共用应用预览弹窗。有本地草稿时在同一弹窗中选择先处理、丢弃后应用或取消；预览与捕获均不包含草稿。应用成功后才清除明确同意放弃的草稿。未知方案为 404 config.preset_not_found，当前不可激活为 409 config.activation_unavailable，其余配置问题为 422 config.invalid。

LLM model 的 `family`（默认空）、`collapsed`（默认 false）、`summary` 与 `order` 只提供显示元数据。`summary` 是用于展示或搜索的单行字符串，不接受 CR/LF，空或缺失表示无标签。`order` 是可选非负整数（允许 `0`，不接受布尔值）；同一 family 内越小越靠前，未设置的排在已设置的之后，同权重按 ID 排序。这些字段不改变实际任务链、供应商顺序、可用性或运行方案匹配。

通过现有 `/v2/config/catalog` 发现字段、`GET /v2/config` 读取已配置值；沿用同一模型来源的 `set` / `delete`。清空 `order` 应删除声明，不写 `null`；区分未设置与 `0`。配置草稿及保存/激活仍按原流程处理。

`PATCH /v2/config` 接受 `operations` 数组。每项是：

```json
{"op":"create_source","source_id":"project:configs/llm/models/qwen.toml"}
```

或：

```json
{"op":"set","source_id":"project:configs/llm/models/gpt.toml","path":"llm.models.gpt-sol.providers","value":[{"provider":"openai","provider_model":"gpt-5.6-sol"}]}
```

或：

```json
{"op":"delete","source_id":"project:configs/llm/models/deepseek.toml","path":"llm.models.deepseek-pro.adapter_options"}
```

`create_source` 只声明一个尚不存在、位于项目 `configs/` 下且可由 include 图加载的 TOML 来源；同一批次随后用 `set` 写入模型。`set` 的 value 是不含 null 的递归 TOML/JSON value；`delete` 不携带 value。未知 op、缺失/多余字段和 `set(null)` 返回 `422 request.invalid`。PATCH 与 SDK 的 `patch_config()` 都只校验并保存候选，返回 `state=saved, pending_reload=true`，不替换当前 Generation。随后调用 `POST /v2/config/reload`（无请求体）或 SDK `reload_config()` 激活；成功返回 `state=active, pending_reload=false`。活动或等待中的 Turn、Reflection、daily transition 或既有 activation 使 reload 返回 `409 config.activation_unavailable`；候选保存仍可用。不要求 revision。

Provider 在 `llm.providers.<id>.endpoints.<api-mode>` 配置 base_url、headers/header_refs，共用 provider 的 api_key_envs 和可选请求头；Google GenerateContent endpoint 可选 `api_version`（默认由 SDK 使用 v1beta），该字段属于连接配置，不属于 model adapter option。Model 只选择一个 adapter，按该 adapter 的 api_mode 筛选兼容 Provider，并用有序 providers 数组保存 provider/provider_model。`GET /v2/config/catalog` 的 `rules.llm.api_modes/adapters` 返回四种模式、组合后的 common_options/variants、选项 source 和 runtime_available/reason；前端不另存供应商规则。四种 API mode 均可由 Registry 创建真实 SDK adapter；Anthropic/Google 的请求、工具、推理状态回放和缓存行为由 adapter 负责。Model 顶层 `reasoning_effort` 从 `adapter_options.choices.reasoning_effort` 的有效候选中选择；request_overrides 和 task settings 支持 top_p。Endpoint table、Provider Chain 和选项沿原有草稿/diff/PATCH 提交，候选配置失败整批不持久化。

`POST /v2/config/models/anthropic-capabilities` 按 `provider_id` 和远端 `model_id` 调用已保存 provider endpoint 的 Anthropic-compatible Models API，只返回 `ModelCapabilityLookupResponse` 中定义的 model capability 和 token limits 投影。它是显式触发的只读查询，不修改 TOML、Generation 或前端草稿；前端可将结果作为候选配置供维护者采纳。错误经 Endpoint 请求错误协议返回，不携带密钥或原始 SDK 错误正文。这个查询只反映所选 endpoint 的响应，不构成 Anthropic 官方模型或代理兼容性背书。

请求为 `{ "provider_id": "anthropic", "model_id": "claude-opus-5-5" }`。响应包含 provider_id/model_id、可空的 display_name/lifecycle/max_input_tokens/max_tokens，以及可空的 thinking/reasoning_effort；后两项在已提供时为 `{supported: boolean, choices: string[]}`。缺失能力保持 null；空 choices 不推断支持任何档位。无效本地配置沿 `422 config.invalid`；远端查询失败为 `502 config.model_capability_lookup_failed`，details 仅含稳定 kind。多 binding 由用户明确选择一次查询对象。

每个 option 的 `requires` 是「其它选项名 → 允许值数组」，`excludes` 是互斥选项名数组；后端使用同一规则校验，前端据此筛选可添加项并清理模式变更后失效的依赖项。`choices` 声明模型可用的选项候选，`choice_rules` 只按已有选项值（包含顶层 reasoning_effort）收窄候选；两者均由同一配置草稿保存。catalog 的 default 表达适配器默认行为，fixed 为 true 时前端直接展示，不提供无效开关。Kimi k3 的 variant 选项提供 implicit 与 5m/1h TTL；k2 不提供这组缓存选项。`native_replay` 的候选按模式收窄为 none/content、none/encrypted 或 none/signed；Google explicit cache 的远端资源名不属于配置字段。候选档位编辑与顶层选定值分开，移除已选档位后清空失效值，用户按需重新选择。

disabled Provider 可以在没有凭据时长期保存。把 Provider 改为 enabled 时，候选配置必须能从其 `api_key_envs` 中解析到至少一个非空值；否则 PATCH 返回 `422 config.invalid`，`details.key` 指向 `llm.providers.<id>.api_key_envs`，配置文件和当前 Generation 均保持不变。该校验只表示本地装配就绪，不探测远端服务。

`.env` 作为 `dotenv` source 读取和写入；dotenv mutation 值必须是字符串。进程环境和进程外壳配置可读但不可由该 endpoint 改写。
### 已有项目的模型读页与 Job 接口迁移

1. 从本版本正式资源更新 `configs/action/catalog/` 中 core、workspace、home、memory、expand、execution、subagent、web 的受影响动作及域策略；保留自行编辑的描述和运行限额。删除 `expand.describe_servers/describe_tools` 两项声明，加入 `expand.inspect`，替换旧 `expand.call` 参数声明。Catalog 的 `trace_mode` 必须与相应 executor 配套。
2. 手动核对 effective Home 的 Workspace domain skill：静态页只传书签；不覆盖已有 actual Home、overlay 或待审正文。更新项目自己的脚本/SDK 客户端：Search 从顶层 `next_continuation` 翻页，Job 输出将 `next_cursor` 原样 JSON 编码成 `cursor` 查询参数。不把老实例的活动句柄跨重载使用。
3. 在空闲时按正常 apply/reload 流程激活 Catalog，并部署匹配版本的后端和客户端。已完成的 Session 记录不迁移；旧历史中的 token 不能在新一轮恢复原页。

已有项目如需更新工具类型树和成文引导，应合并正式 Catalog 中各 `inspect`、`home.diff`、`core.answer`、`core.reason` 的定义；Search 类型树由后端结合有效 policy 编译。按需采纳 `home/skills_domain/core/DOMAIN.md`，不要用模板覆盖用户维护的 Home 或待审 overlay。客户端读取纯文档页用 `text`，读取结构化历史事实的解释用 `narrative`。

## 应用日历、结转及图片

已有项目在启动新版前，将 `[reflection]` 下的 `timezone` 原值移到 `[agent]` 并删除旧键（含覆盖项）。不要重置项目。新建项目采用可确认的本机 IANA 名，否则 `Asia/Shanghai`。`agent.timezone` 在行为设置中编辑，需激活，不能使业务日期退回；本机设备时区只是建议。旧日编号不改写。

| 配置 | 模板默认 | 语义 |
|---|---|---|
| `reflection.archived_workspace_retention_days` | 90 | 从实际发布日算起，第 N 天起停止读取并物理清理该日 Workspace，包含 inputs、普通资料、工件和清单；0 禁用 |
| `reflection.archived_trash_retention_days` | 14 | 从实际发布日算起，第 N 天起物理清理该日 Trash；0 禁用 |
| `capabilities.web.download.enabled` | true | 允许通过 Web 下载公网图片 |
| `capabilities.web.download.max_bytes` | 5242880 | 单次下载字节数，还受 Workspace 单图上限约束 |

两项均为非负整数，未指定时使用上表默认值。Session、语义地图与当日 Memory.md 不自动清理。按既有 apply/reload 流程生效；候选配置激活前不删除文件。**缩短保留期可能导致下次正常准备时永久删除文件。** 已提交的到期决定不会因延长期限或设为 0 而撤销，尚未完成的清理仍会重试。

**从统一查阅期限迁移**：先结束旧实例的工作，确认没有未完成的日切，备份 `archive/`、`runtime/` 和配置。删除 `configs/reflection.toml` 及覆盖配置中原有的 `reflection.archive_access_days`，明确设置以下字段。旧字段仍存在会拒绝加载，不把过去的查阅限制当作删除授权。若希望先保留所有文件，将两项都设为 `0`。

```toml
[reflection]
archived_workspace_retention_days = 90
archived_trash_retention_days = 14
```

旧日期索引 v1 可以直接查阅。首次结转写入 v2 索引时，已有日期从该次结转日获得完整保留期，不按早年的来源日追溯删除。新日期按实际发布日计时，包括停机后补结转和恢复。升级后不要直接用旧程序打开新版索引。

合并内置 Catalog 的 `workspace.pin`、`workspace.copy`、`web.download`、相关域和 `workspace.create/compose/inspect/move`、`core.context.inspect`、`execution.run/start`、`subagent.connect`；按需合并 workspace、execution、web 域 Skill。配置启用不代替 Catalog 注册。图片单文件与总语境预算分别由 `workspace.max_image_bytes`、`context.max_image_bytes` 管理。

对话图片接口切换需同步客户端：上传返回 `ticket + day`，排队展示使用数量，正式交互返回独立定位器。旧归档和正式附件无需改名。User 的 Context 布局含仅按需读取的 `workspace_archive`，没有默认日期目录。

### Workspace 持续保留升级

1. 停机前让旧实例结束工作；备份配置、`runtime/` 与 `archive/`，保留原版和原配置。未完成的旧版 `.pending-*` 必须先用旧版恢复，不要手删。运行根与归档应在同一卷。先在项目副本验证。
2. `inputs/` 只用于正式对话输入。用旧版将需长期编辑或固定的资料另存到普通目录，处理原目录中的项目文档、关联固定与待恢复 Trash；保留旧交互依赖的图片原件。解除原固定及关联，不要将 `inputs` 配为忽略目录。发现冲突会停止升级，不会静默放弃原固定。
3. 从 `[workspace]` 及覆盖项删除 `max_pinned_bytes`，该键不再接受。固定资料留在原处不再每天复制；`max_files` 等发现与读取限制仍有效。合并对应 Catalog 和 Skill 后启动新版本。v5/v6 活动索引通过完整扫描后升级；已发布旧档保持原样。
4. 检查活动清单、旧历史及附图。若需回退，先另存新增资料，再停机恢复**同一备份**的原程序、配置和数据。不要直接用旧版打开新版活动根或未完成的新日切。新归档不会再保存固定资料每日正文，不能从现状恢复过去版本。
