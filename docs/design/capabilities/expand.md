# MCP 工具发现与调用

ExpandEngine 是 MCP 服务绑定、运行期目录、原始工具定义和结果归一的唯一 owner。四个本地 Action 接入现有 Action/LLM Task；远端工具不成为新的 Action Catalog、Context 段或 Job。连接可以跨 Turn 复用，一次调用始终在当前 Action 内收敛。

## 四动作与同一目录

| Action | 职责 |
|---|---|
| `expand.describe_servers` | 按需取得允许服务及工具摘要，支持服务范围和有界分页 |
| `expand.describe_tools` | 按结构化工具身份列表或完整服务范围取得原始定义，二选一，支持分页 |
| `expand.search` | 以词法 query 或 directory/refs/result 形成候选，组合 filter 与已配置 LLM/decision model select/rerank |
| `expand.call` | 对指定 server_id、tool_name 和 arguments 校验并调用一次 |

工具身份固定为配置 server_id 与远端原始 tool_name，不把不同服务的同名工具混同。服务目录不常驻挂载。已知身份可直接 describe_tools；search 已返回完整定义时可直接 call，不要求走完四个动作。单个服务不可用时返回其有限状态，其它服务结果继续可用。

owner 完成一次上游目录分页遍历后才发布本地目录。超过容量、中途失败或分页不收敛时不发布半份列表。目录命中有效 TTL 时复用；列表变更通知使其失效，下一次访问刷新。现代订阅与旧通知由 SDK adapter 归一，监听失败停止监听并使目录失效，不自动后台重连。没有 TTL 的目录在后续访问时重新读取。完整遍历不承诺远端跨页事务一致性。

describe_tools 面向模型的分页按完整定义分组，同时限制条目数和总大小，单个 schema 不拆页。page 只是 owner 内的有界临时引用，操作类型不匹配、目录已换或引用过期时要求重新描述。模型无需管理 revision/digest。各 projection 和调用约束始终派生自同一份目录。

## 有界语义搜索

MCP 页面 GET 只读取 ExpandEngine 已发现目录和连接状态，不 connect/discover；refresh 才明确触发 owner I/O。目录变化发布轻量 Observation。空闲 ACP connection 由 SubagentEngine generation 共享并可跨 Turn，Job 与连接状态分别投影；UI 不创建连接。

来源由 ExpandEngine 的真实 server/tool directory 提供，先应用服务启用、工具选择和显式属性/排除，再构造包含完整原始定义的内容快照。query 在名称、描述和参数定义上做 literal/regex 匹配；directory 直接形成候选，供自然语言 select/rerank 使用，不经过词法初筛。没有 MCP 向量索引或递归内部搜索。

公共 SearchSession 使用 query、directory、refs、result 来源和 filter/select/rerank 管道；refs 保持显式顺序。ActionTaskFactory 提供局部 Skill 与可选 Context，MCP 默认 context=none。模型输入和页面使用共享真实内容投影并标明覆盖；摘录不足以确定参数时，通过 describe_tools 读取完整定义再 call。不能把 Search 的 schema 摘录当作完整工具定义。LLM 指认依据、decision model Score 与完整结果分页遵循 [公共检索契约](../action-model-retrieval.md)。

候选内容或模型总输入超预算返回 scope_required，由父 Agent 缩小服务范围；显式模型步骤失败不冒充空结果。指定来源中有服务器不可用时返回 source_unavailable，父 Agent 可选择可用服务重试，不把缺失服务的范围说成完整。describe_servers 仍可列出各服务的有限状态。Search 翻页只读冻结结果，目录缓存仍归 MCP owner。

## Schema、结果与失败

Action 的受限 schema 只校验调用外壳；远端 inputSchema/outputSchema 交 infra/json 的标准 validator。支持默认 2020-12、2019-09 和 Draft 7，拒绝未支持的必需 vocabulary、非法 schema 和无法解析的引用；引用只在给定 schema 内解析，不联网抓取。超过完整定义上限的工具明确不可调用。协议 header 等传输语义由 SDK 处理。

短文本与结构化内容有界返回，相同内容不重复投影。长文本、图片/音频和嵌入资源经 Workspace 写成引用；总反馈过大时保存 `result.json`。外部 resource URI 保持外部身份，不自动抓取、不伪装 Workspace。原始 stdio 日志和诊断不进入 Context。

isError、参数不符、服务不可用和协议能力不足为局部结果；Workspace 写入失败、配置与必要关闭失败保留 owner bridge。写调用超时或断流返回结果未知，可能已产生副作用，不自动重放。取消交 Action 执行事实处理，不伪造工具响应。现代 input-required 自动续交次数为零，不启动隐藏的授权、sampling 或 elicitation 流程。

## 用户配置与生命周期

模块默认和单个 server 的网络策略继承 Infra 设置。Streamable HTTP 使用显式 HTTP client 和公共 TinySoul User-Agent；stdio 使用相同策略生成完整进程环境。配置中的普通 env/env_refs 继续承载程序参数与凭据，代理统一由 network 表达，不允许两套入口相互覆盖。连接仍延迟创建并归 MCP owner 关闭；网络设置不触发后台探活或自动切换。

安装 TinySoul 的 `.[external-tools]` extra，使用 MCP SDK 2.2.0 和 jsonschema 4.26 系列以上的支持范围。用户自行安装本地服务或准备远程 URL，然后通过正常配置 include、候选 PATCH 与空闲 reload 加入服务：

```toml
[capabilities.expand.servers.notes]
enabled = true
description = "读取个人笔记"
transport = "stdio"
command = 'C:\Tools\notes\python.exe'
args = ["-m", "notes_mcp"]
cwd = 'D:\Notes'
env_refs = { NOTES_API_KEY = "NOTES_MCP_API_KEY" }
tools_default = true
tools = { "notes.delete" = false }

[capabilities.expand.servers.docs]
enabled = true
description = "检索团队文档"
transport = "streamable_http"
url = "https://mcp.example.com/mcp"
header_refs = { Authorization = "DOCS_AUTHORIZATION" }
tools_default = false
tools = { search = true, read = true }
```

配置位于 `configs/capabilities/expand.toml`。工具名中的点与数字原样保存在完整 tools 映射中；tools_default 提供域内默认选择，单项覆盖同时约束发现、描述、搜索与调用。普通 domain/action visibility 控制情景选择，不能绕过服务或工具硬边界。User/Home Reflection/Memory Reflection 复用这套能力，不因此获得其它 owner 的专属写权限。

stdio 直接使用 argv 和受控进程；cwd 省略时使用项目根，相对位置以项目根解析。Streamable HTTP 可连接 localhost 或远程服务；TinySoul 只拥有本地 client，不拥有远端服务进程。env/headers 用于非敏感固定值，env_refs/header_refs 引用 ConfigEnvironment 变量并覆盖同名固定值；Authorization 使用包含认证前缀的完整值。配置投影只暴露引用名称并脱敏被引用环境值。

候选检查只验证配置、本地依赖、可执行文件和引用，不启动进程或联网枚举。第一次操作才建连，服务新工具随下一次目录刷新出现，无需编写新的 Action TOML。日切及世代关闭释放连接与目录，后续按新绑定重建。没有自动服务注册、包安装、旧 SSE 传输、OAuth 登录、resources/prompts 浏览或 MCP Tasks 平行任务体系。
