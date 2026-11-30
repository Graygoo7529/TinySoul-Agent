# Settings 与配置管理

Settings 页面维护 Agent 配置草稿、后端配置视图与项目共享界面偏好。Agent 字段目录、类型和可用性来自 v2 catalog/config/actions；界面偏好来自独立 presentation 接口。页面不直接读写配置文件。

配置来源、owner 校验、Endpoint 投影和文件写回的共同职责见 [统一配置链路](../../../docs/design/infra.md#统一配置链路)。展示配置的项目级边界见 [Presentation 设计](../../../docs/design/presentation.md)。

## 草稿与应用

系统网络、LLM/专用 provider、MCP、ACP、Web 和 execution 复用 `NetworkPolicyEditor`。编辑器只表达继承、直连和完整覆盖；切换 mode 写入完整原子对象并移除不适用的地址，仍由原有草稿执行 diff/apply。Endpoint/interpreter 的覆盖放在所属对象高级设置；provider 可编辑缓存 key 请求头。

系统与诊断中的网络代理页编辑 `infra.network`，根选项呈现为继承环境、关闭代理、开启并指定代理。下方消费 `GET /v2/config/network` 的脱敏已保存路由，分别显示 HTTP/HTTPS、绕过地址、配置来源和直接上级，包含默认继承和未启用条目；这些是配置解析结果，不是连通性或运行状态。概览复用页面路径路由跳转到对应配置项，专用 provider 数组以 id 定位。保存、应用或全局刷新后，随保存快照重新读取；本地草稿不改变概览。Endpoint 与来源页面保留根模式摘要和跳转入口。前端不推算代理环境、不测连通性，也不把网络设置加入模型选择或运行方案。

用户可以先批量修改本地 ConfigDraft，主应用入口通过 `POST /v2/config/apply` 一次保存并发布；`POST /v2/config/reload` 激活已保存候选。后端还提供仅保存候选的 `PATCH /v2/config`，页面编辑控件不会逐项调用它。发布前失败保留草稿，用户可修正或放弃；已发布后的清理诊断不反转成功结果。

运行方案使用 `/v2/config/presets` 创建、查看、重命名和删除，从当前配置捕获任务链、路由与可选预算，引用稳定模型 ID。详情呈现声明值和当前值→方案值的差异，应用只更新声明项，保留后来新增的任务和其它配置。保存不纳入本地草稿；设置与聊天共用应用预览弹窗，应用前在同一弹窗处理草稿。待激活状态留在全局配置状态页。

## 页面语义

Context 页维护全局窗口上限、预留开销、压缩触发与目标比例、TurnTrace 段落预算、Working Plan 预算与独立图片字节预算。页面顶部由统一的语境窗口卡（`ContextWindowCard`）承载共享的 `ContextWindowBreakdown`，支持在活动轮次的“实际”占用视图与当前运行代各情景（`GET /v2/config/context?scenario=`）的“配置”估算视图之间切换，全局窗口字段紧贴图下方即时反映草稿变化。窗口输入使用普通正整数控件，清空生成 delete 草稿；有效参考窗口取配置上限与模型标称窗口的较小值并标明受限来源，固定段按上限轮廓标示，弹性池按已声明 `budget.config` 路径代入保存值与草稿估算，保底超额等约束直接预警；无活动轮次时不虚构实时用量。Trace、Session 与 Home 共用 `SegmentBudgetControl` 在 `pool_share` 与 `fixed` 之间切换（切入固定模式时从当前运行代布局声明补齐上限，不复制后端默认常量）；Home 同时展示受保护基线的 `home.max_skill_catalog_tokens` 与动态加载顶层的 `home.context.*`。Trace、Plan、Session、Home、Workspace、Jobs 与 ACP 子智能体统一通过 `ContextBudgetSection` 呈现各自段预算、User 情景派生配额说明及回跳入口。

运行方案按声明呈现窗口等预算，未声明项保持当前值、显式 null 恢复默认；新捕获包含预算时读取当前窗口配置。内容和应用差异复用既有组件，不维护前端预算白名单。

- 模型页维护各类 provider、模型及排序；稳定的 provider/model ID 保持原样。
- 行为页维护 Action 的模型用途、Search 策略和 Loop 设置。模型绑定的编辑值按实现分支收窄（提交不含其它实现的字段），可选项留空即省略（默认值由后端 owner 解释），运行投影只读展示不参与编辑回填；"待应用"按草稿与保存快照的同形态比较。
- 数据页维护 Home、Memory、Session、Workspace 等 owner 的配置。
- 工具页维护 MCP、ACP、Web 和执行能力。
- 界面页维护项目共享主题、字体、字号、行高、密度及减少动画设置，并按需列出共享资产。

总览先呈现运行配置与可应用状态，再呈现真实存在的本地修改、待激活修改和运行方案；配置来源与运行代次按需展开。底部应用栏统一处理全部草稿，总览只解释状态并提供定位。

Action 页面先显示情景下的可用状态、用途和模型绑定，再显示 Search 策略关联；只读执行策略、来源与协议详情折叠呈现。模型页将供应商顺序、主要能力与必要协议直接展示，列表显示偏好和扩展请求参数放入次要分组。Reflection 与普通情景共享同一套模型用途配置，布局不改变绑定与权限。

## 项目共享界面设置

`uiPrefsStore` 保存服务器确认值与一份待保存 patch，`presentationController` 统一处理读取和自动保存。App、导航栏主题开关和 Markdown 图表共同消费这一投影；七项偏好不再写入 localStorage。客户端连接信息和导航状态仍使用原有本地机制。

控件完成修改后即时预览并提交声明字段，数字输入在 blur/Enter 时确认。单次保存期间的后续修改合并提交，旧响应不覆盖较新的编辑；失败保留待保存值，支持重试或放弃修改并重新读取。默认恢复提交服务器提供的 defaults。读取失败时禁用编辑，不把启动渲染默认值写回。

新连接、重连、进入界面页或手动刷新时读取项目值；普通刷新保留未保存修改。连接 epoch 隔离旧请求，切换项目清空旧偏好投影和待提交值，generation/day 变化不清空。其它客户端在重新读取后看到共享修改，无实时同步协议。

界面页使用自身的加载与保存状态，不经过 Agent ready/can_reload，也不显示 Agent 的应用栏或激活失败横幅。保存不进入运行方案、Agent 草稿或 pending activation。

共享资产区展开时查询实际目录，支持普通图片预览和文件下载。鉴权 Blob 转 Object URL 的生命周期与 Workspace 复用，资源切换和卸载时回收；资产不会自动变成字体选项。协议见 [Presentation Endpoint](../../../docs/endpoint/presentation.md)。

## 布局与渐进展开

页面导航与对象选择共用响应式选择面板，依据 Settings 实际可用宽度在常驻列表和弹层之间切换；表单始终只有一份，切换宽度不重新挂载输入。对象列表保留搜索、分组和新增入口，选择后关闭；键盘关闭恢复入口焦点。ACP/MCP 集合复用同一布局，仍按自身集合协议编辑。

字段排列依据编辑区域宽度，窄屏将长标签、输入和排序操作分行。应用栏参与正常页面布局；窄屏保留主应用按钮，将重置此页、放弃全部收进更多操作，并显示各自作用范围。宽窄布局共用草稿和应用流程。

扩展分组折叠时保持输入挂载，标题显示本地修改或字段问题；错误及字段定位自动展开对应分组。搜索定位先展开再滚动，定位高亮随后消退。配置标识、完整路径、只读原因和原始诊断仍可按需查看。

## 共享语言与本地化

界面页同时维护项目共享的 `locale`、主题、字体、字号、行高、密度及减少动画设置。`locale` 只有 `zh-CN` 和 `en-US` 两个值，默认固定为 `zh-CN`，保存到 PresentationService 的 `presentation/configs/interface.toml`；它不进入 Agent 配置、连接凭据或浏览器本地连接目标。修改后当前客户端立即预览，其它客户端在重新读取项目展示配置后更新。

前端固定文案集中在 `visualization/src/i18n/`，以稳定 message ID 组织双语字典；Settings 页面和导航通过页面/分组 ID 找到对应文案。ConfigCatalog 的字段、document 字段、collection 和 choice 使用后端声明的稳定 path/id/value 做中文显示投影；动态 surface/group 标题继续显示后端 source。英文直接使用后端当前 source catalog，中文没有登记的字段身份回退 source 文本。搜索同时索引源文本、本地化文本与稳定路径。

凭据页从已声明的 credential reference 收集引用，既读取普通配置对象，也读取按 ID 定位的对象列表。分组使用 catalog 身份，标题只负责显示；同名不同组保持独立，跨组共用的凭据只显示一份。语言或标题变化不会重建正在编辑的凭据行。Phase 绑定候选来自任务链投影，默认选项暂存删除来源覆盖，不在前端另存一套后端默认任务名。

Action semantic、模型/provider/action 名称、配置值、路径、引用、用户输入、Agent 回答和后端错误详情都是动态内容，保持原样。稳定协议 code/value 可以显示前端固定摘要；未知 code 使用后端原始 message。字典不生成配置 schema、默认值或校验规则；新增 catalog 条目可以先回退，不需要为可编辑内容更新测试快照。
