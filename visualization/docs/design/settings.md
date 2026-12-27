# Settings 与配置管理

Settings 页面维护 Agent 配置草稿、后端配置视图与项目共享界面偏好。Agent 字段目录、类型和可用性来自 v2 catalog/config/actions；界面偏好来自独立 presentation 接口。页面不直接读写配置文件。

配置来源、owner 校验、Endpoint 投影和文件写回的共同职责见 [统一配置链路](../../../docs/design/infra.md#统一配置链路)。展示配置的项目级边界见 [Presentation 设计](../../../docs/design/presentation.md)。

## 草稿与应用

系统网络、LLM/专用 provider、MCP、ACP、Web 和 execution 复用 `NetworkPolicyEditor`。编辑器只表达继承、直连和完整覆盖；切换 mode 写入完整原子对象并移除不适用的地址，仍由原有草稿执行 diff/apply。Endpoint/interpreter 的覆盖放在所属对象高级设置；provider 可编辑缓存 key 请求头。

系统与诊断中的网络代理页编辑 `infra.network`，根选项呈现为继承环境、关闭代理、开启并指定代理。下方消费 `GET /v2/config/network` 的脱敏已保存路由，分别以 `↳ 继承`（中性细线胶囊）、`→ 直连`（青蓝细线胶囊）和 `✦ 覆盖`（极光细框胶囊）标示模式，并展示 HTTP/HTTPS、绕过地址、配置来源和直接上级，包含默认继承和未启用条目；这些是配置解析结果，不是连通性或运行状态。概览复用页面路径路由跳转到对应配置项，专用 provider 数组以 id 定位。保存、应用或全局刷新后，随保存快照重新读取；本地草稿不改变概览。Endpoint 与来源页面保留根模式摘要和跳转入口。前端不推算代理环境、不测连通性，也不把网络设置加入模型选择或运行方案。

用户可以先批量修改本地 ConfigDraft，主应用入口通过 `POST /v2/config/apply` 一次保存并发布；`POST /v2/config/reload` 激活已保存候选。后端还提供仅保存候选的 `PATCH /v2/config`，页面编辑控件不会逐项调用它。已装载配置视图的 `activity.can_reload` 随连接层刷新的实时 `RuntimeStatus` 同步更新（保留配置控制器的 `can_write` 边界），使设置底栏与对话页运行方案弹层在 Turn 启动、失败或收尾完成时即时锁定或恢复可应用状态。发布前失败保留草稿，用户可修正或放弃；已发布后的清理诊断不反转成功结果。

运行方案使用 `/v2/config/presets` 创建、查看、重命名和删除，从当前配置捕获任务链、路由与可选预算，引用稳定模型 ID。`PlansPage` 采用主从双栏卡片结构，当前生效方案以干净卡片底配 1px 静谧极光微光细描边（`.aurora-sheath-calm`）及纯极光同色系星芒胶囊（`✦ 当前生效`）标识，次级重合方案降级为中性细线胶囊（`✓ 匹配当前配置`），与普通点击浏览选中态清晰区分；详情区通过 `SegmentedControl` 在声明内容与结构化差异表（`当前值 → 方案值` 胶囊对比及对应设置页直跳入口）之间切换；输入框右下角分组内的运行方案轻胶囊（`PresetEntry`）直接显示当前匹配方案短名或自定义状态，并在弹层内共享同一套方案详情、差异对比与草稿确认应用流程。应用只更新声明项，保留后来新增的任务和其它配置；保存不纳入本地草稿，待激活状态留在全局配置状态页。对话输入框并列的推理强度即时覆盖（`ReasoningEffortEntry`）仅作用于当前活动 Generation 的内存状态，切换方案、激活草稿、外部重启/重载引发世代切换或断开连接时自动同步/清空，不影响运行方案匹配判断。

## 页面语义

Context 页维护全局窗口上限、预留开销、压缩触发与目标比例、TurnTrace 段落预算、Working Plan 预算与独立图片字节预算。页面顶部由统一的语境窗口卡（`ContextWindowCard`）承载共享的 `ContextWindowBreakdown`，支持在活动轮次的“实际”占用视图与当前运行代各情景（`GET /v2/config/context?scenario=`）的“配置”估算视图之间切换，全局窗口字段紧贴图下方即时反映草稿变化。窗口输入使用普通正整数控件，清空生成 delete 草稿；有效参考窗口取配置上限与模型标称窗口的较小值并标明受限来源，固定段按上限轮廓标示，弹性池按已声明 `budget.config` 路径代入保存值与草稿估算，保底超额等约束直接预警；无活动轮次时不虚构实时用量。Trace、Session 与 Home 共用 `SegmentBudgetControl` 在 `pool_share` 与 `fixed` 之间切换（切入固定模式时从当前运行代布局声明补齐上限，不复制后端默认常量）；Home 同时展示受保护基线的 `home.max_skill_catalog_tokens` 与动态加载顶层的 `home.context.*`。Trace、Plan、Session、Home、Workspace、Jobs 与 ACP 子智能体统一通过 `ContextBudgetSection` 呈现各自段预算、User 情景派生配额说明及回跳入口。

运行方案按声明呈现窗口等预算，未声明项保持当前值、显式 null 恢复默认；新捕获包含预算时读取当前窗口配置。内容和应用差异复用既有组件，不维护前端预算白名单。

- 模型页维护各类 provider、模型及排序；稳定的 provider/model ID 保持原样。提供方链、任务链模型顺序与专用模型提供方绑定统一复用基于 Pointer Capture 的实时位移重排行（`OrderableRow`），支持手柄拖拽实时让位预览、`Escape` 取消还原以及无障碍方向按钮/键盘微调。任务链页维护有序模型列表、链内单模型推理强度持久基准（`reasoning_efforts`，未设时沿用模型默认档位，全部回到默认时生成 `delete` 清除表项）与对话即时覆盖开关（`allow_effort_override`）；删改链内模型或重命名模型并勾选更新引用时，同步清理或迁移对应强度基准键。
- 行为页维护 Action 的模型用途、Search 策略、Loop 设置与 Reflection 调度。Loop 设置页统一维护 Phase1/Phase2 任务链绑定、各情景 Cycle 预算及应用日历时区 `agent.timezone`（提供常用 IANA 时区建议与「填入当前设备时区」草稿快捷钮，不自动触发重载；Reflection 调度页与系统页只读展示当前生效应用时区并提供直跳入口）；Reflection 调度页维护每日定时整理开关、本地时刻、归档根目录以及归档工作区与归档回收站的独立保留天数（`archived_workspace_retention_days` / `archived_trash_retention_days`，`0` 表示禁用自动清理，会话历史长期保留不受影响）。模型绑定的编辑值按实现分支收窄（提交不含其它实现的字段），可选项留空即省略（默认值由后端 owner 解释），运行投影只读展示不参与编辑回填；"待应用"按草稿与保存快照的同形态比较。对象编辑页（`ObjectEditorLayout`）右栏与单页编辑器共享统一的居中 `max-w-3xl` 圆角悬浮卡片流布局。
- 数据页维护 Home、Memory、Session、Workspace 等 owner 的配置。
- 工具页维护 MCP、ACP、Web（含 Kimi 服务、网页提取/发现及 `capabilities.web.download` 图片下载开关与字节上限）和执行能力；集合布尔项与普通设置行统一消费像素级稳定的 `<Switch />` 原语并置于 `.settings-field-control` 对齐容器内。
- 「界面与外观」分组按 **界面 → 快捷键 → 外观与风格** 顺序分设三页，均纳入左上角全局设置搜索索引且独立于 Agent generation 重载：
  - **界面页（`InterfacePage`）**：维护项目共享语言、界面密度、减少动画设置，以及客户端本机的顶栏自动隐藏、桌面关闭到系统托盘行为、本地数据目录与项目共享展示资产。
  - **快捷键页（`ShortcutsPage`）**：维护项目共享键盘快捷键（`presentation/configs/shortcuts.toml`），按全局导航（全屏 `F11`、语境 `Mod+Shift+C`、历史 `Mod+Shift+H`、设置 `Mod+,`）、工作区操作（保存 `Mod+S`、读写切换 `Mod+E`、重命名/移动 `F2`、检索 `Mod+Shift+F`）与 Markdown 编辑器（一级/二级/三级标题 `Mod+1/2/3`、代码块 `Mod+Shift+K`、数学公式块 `Mod+Shift+M`、引用块 `Mod+Shift+Q`）三组呈现，支持点击录制组合键、跨项冲突拦截、清空、单项重置与全部恢复默认。
  - **外观与风格页（`AppearancePage`）**：维护项目共享明暗主题（默认 `dark`）、组件风格（默认 `luminous`，提供 `luminous` / `etched` / `minimal` 三栏实时微缩示意图）、分层的界面字体（`font_sans`，默认思源宋体 `noto_serif`）与文档/对话字体（`font_prose`，默认思源宋体 `noto_serif`）、代码字体（`font_mono`）、字号（默认 `15`）、代码块字号（`code_font_size`，默认 `13`）、正文行距（默认 `1.7`）与段落间距（`paragraph_spacing`，默认 `0.75em`），并提供同步真实主舞台底色、文档柔和墨色与代码块边框质感的实时阅读排版预览。

总览先呈现运行配置与可应用状态，再呈现真实存在的本地修改、待激活修改和运行方案；配置来源与运行代次按需展开。底部应用栏统一处理全部草稿，总览只解释状态并提供定位。

Action 页面先显示情景下的可用状态、用途和模型绑定，再显示 Search 策略关联；只读执行策略、来源与协议详情折叠呈现。模型页与专用模型页按家族与 `order` 权重呈现候选梯度及 `summary` 定位标签，左侧筛选胶囊、分组标题、右侧未选中总览胶囊与提供方列表（含未选中时的提供方快捷胶囊）共用明暗双主题调校的极光宝石光谱色板（`prismForId`）；编辑区将供应商顺序、主要能力与必要协议直接展示，列表显示元数据（分组、定位标签、显示顺序、默认折叠）和扩展请求参数放入次要分组。Reflection 与普通情景共享同一套模型用途配置，布局不改变绑定与权限。

## 项目共享界面设置

`uiPrefsStore` 保存服务器确认值与一份待保存 patch，`presentationController` 统一处理读取和自动保存。App、导航栏主题开关和 Markdown 图表共同消费这一投影；项目共享偏好不再写入 localStorage。客户端连接信息、窗口宿主行为和导航状态仍使用原有本地机制。

控件完成修改后即时预览并提交声明字段，数字输入在 blur/Enter 时确认。单次保存期间的后续修改合并提交，旧响应不覆盖较新的编辑；失败保留待保存值，支持重试或放弃修改并重新读取。默认恢复提交服务器提供的 defaults。读取失败时禁用编辑，不把启动渲染默认值写回。

新连接、重连、进入界面或外观页、以及手动刷新时读取项目值；普通刷新保留未保存修改。连接 epoch 隔离旧请求，切换项目清空旧偏好投影和待提交值，generation/day 变化不清空。其它客户端在重新读取后看到共享修改，无实时同步协议。

界面页与外观与风格页共用同一套加载与保存状态条，恢复默认按钮按各自页面所辖字段范围重置为服务器提供的 defaults；两页均不经过 Agent ready/can_reload，也不显示 Agent 的应用栏或激活失败横幅。保存不进入运行方案、Agent 草稿或 pending activation。

共享资产区展开时查询实际目录，支持普通图片预览和文件下载。鉴权 Blob 转 Object URL 的生命周期与 Workspace 复用，资源切换和卸载时回收；资产不会自动变成字体选项。协议见 [Presentation Endpoint](../../../docs/endpoint/presentation.md)。

## 布局与渐进展开

页面导航与对象选择共用响应式选择面板，依据 Settings 实际可用宽度在常驻列表和弹层之间切换；表单始终只有一份，切换宽度不重新挂载输入。对象列表保留搜索、分组和新增入口，选择后关闭；窄屏（`< 1200px`）未选中时将对象列表承载于居中 `max-w-3xl` 圆角悬浮卡片内并展示可点击行引导，选中后顶部呈现圆角切换卡条并在点击时弹出毛玻璃选择面板；宽屏未选中时在右侧引导下方提供分组统计胶囊或首项快捷入口。ACP/MCP 集合复用同一布局，仍按自身集合协议编辑。`Context` 页的窗口遥测头在卡片高度范围内粘性吸顶，配置估算模式下将按实际计入的静态段合并为槽位底部的紧凑芯片行，拖动下方全局窗口滑块时可同屏观察窗口比例条实时联动。

字段排列依据编辑区域宽度，窄屏将长标签、输入和排序操作分行。应用栏参与正常页面布局；窄屏保留主应用按钮，将重置此页、放弃全部收进更多操作，并显示各自作用范围。宽窄布局共用草稿和应用流程。

扩展分组折叠时保持输入挂载，标题显示本地修改或字段问题；错误及字段定位自动展开对应分组。搜索定位先展开再滚动，定位高亮随后消退。配置标识、完整路径、只读原因和原始诊断仍可按需查看。

## 共享语言与本地化

界面页维护项目共享的 `locale`、密度与减少动画偏好，外观与风格页提供「灵感套系」快捷组合胶囊，并维护主题、三大可组装表面插槽——`component_style`（`luminous` / `etched` / `minimal` 对话卡片与气泡）、`backdrop`（`starfield` / `aurora` / `blueprint` / `plain` 全站舞台画布）配 `backdrop_motion`（`off` / `subtle` / `vivid` 画布动感）、`chrome_style`（`starfield` / `aurora` / `blueprint` / `plain` 侧栏与顶栏外框，均在同一卡片中提供实时明暗联动的 CSS 微缩示意图）——以及界面字体、文档字体、代码字体、字号、代码块字号、正文行距与段落间距。`locale` 只有 `zh-CN` 和 `en-US` 两个值，默认固定为 `zh-CN`，全部十五项项目级展示偏好统一保存到 PresentationService 的 `presentation/configs/interface.toml`；它们不进入 Agent 配置、连接凭据或浏览器本地连接目标。修改后当前客户端立即预览，其它客户端在重新读取项目展示配置后更新。

前端固定文案集中在 `visualization/src/i18n/`，以稳定 message ID 组织双语字典；Settings 页面和导航通过页面/分组 ID 找到对应文案。ConfigCatalog 的字段、document 字段、collection 和 choice 使用后端声明的稳定 path/id/value 做中文显示投影；动态 surface/group 标题继续显示后端 source。英文直接使用后端当前 source catalog，中文没有登记的字段身份回退 source 文本。搜索同时索引源文本、本地化文本、稳定路径及项目展示偏好关键字。

凭据页从已声明的 credential reference 收集引用，既读取普通配置对象，也读取按 ID 定位的对象列表。分组使用 catalog 身份，标题只负责显示；同名不同组保持独立，跨组共用的凭据只显示一份。语言或标题变化不会重建正在编辑的凭据行。Phase 绑定候选来自任务链投影，默认选项暂存删除来源覆盖，不在前端另存一套后端默认任务名。

Action semantic、模型/provider/action 名称、配置值、路径、引用、用户输入、Agent 回答和后端错误详情都是动态内容，保持原样。稳定协议 code/value 可以显示前端固定摘要；未知 code 使用后端原始 message。字典不生成配置 schema、默认值或校验规则；新增 catalog 条目可以先回退，不需要为可编辑内容更新测试快照。
