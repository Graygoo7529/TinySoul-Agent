# Chat 与运行时活动

Chat 以 c479ca0 的主对话体验为视觉基线，并使用 v2 的正式 Session/Turn 投影和 Observation 事件。两者职责分开：Session/Turn 决定哪些交互已经成为事实，Observation 只负责把正在运行的细节及时呈现给用户。

## 连续会话

`ChatView` 在当前日显示一条连续的阅读流：已完成的 User Turn 按时间顺序排列，当前活动 Turn 接在末尾。`turnController.refreshSessionTurns` 读完 `/v2/session/turns` 的目录分页，再读取每个 Turn 的正式 Session 投影；不可变的已完成正文在同一连接内复用。列表按 Turn ID 去重并稳定挂载同一组件，正式交互从活动投影切换到 Session 时不重新挂载回答或 Activity；刷新或重新连接仍从 owner 恢复正文。

顶栏右侧认知工作区按从左到右统一排列为 `语境 → 历史 → 整理` 等高图文按钮，与宿主重启/退出操作分隔。「历史」默认打开今日会话列表（栈底保留「全部日期」一键切换）：点击今日已提交轮次时，不切换为孤立单轮只读页，而是收起抽屉并在主实时连续流中平滑锚定高亮该轮；打开归档日或点击旧日任意轮次时，按时间正序挂载整日连续只读流（先由 `/v2/session/turns?day=` 生成整日骨架，优先并发水合锚点邻域轮次，其余远端轮次随视口滚动经 `IntersectionObserver` 懒水合），不能在其中写入 Action 或 Context。

当当前展示日包含至少两轮用户对话且主对话容器宽度充足（`@container >= 900px`）时，视口右缘呈现有界的「会话大纲」（`ChatOutlineRail`）：中间最多展示 10 条对话横线刻度（按视口阅读基准线 `readingY` 判定当前轮，指针进入大纲期间锁定切片下标防止跳动；纯图片无文字轮次自动回退 `[图片 ×N]` 摘要），最顶槽一键弹出当日会话历史列表，最底槽回归最新消息；悬停任一刻度在左侧平滑浮现上下双段式提问/回答预览卡，点击即平滑锚定。

输入框（`Composer`）底部栏左下角承载多模态图片选择入口（`ImagePlus`，并支持输入框粘贴截图、舞台/输入框拖拽投放及工作区图片「附入对话」与伴读速记框粘贴流转共四条输入通道），上方在选图后展开最多 8 个有序位置的微晶缩略图托盘（支持同图重复保序与左右拖拽调序，多图左上角标注 `#1..#8` 位置微标与模型侧 `ImageOrderPart` 视觉序号对齐，工作区直引图片标注来源角标并在跨日后以琥珀细框提示更新）；右下角采用 `2 + 2` 竖线分组：左小簇并列运行方案轻胶囊（`PresetEntry`，展示当前匹配方案名或自定义状态，悬停或展开时浮现 1px 静谧极光微光细描边）与恒宽纯图标推理强度入口（`ReasoningEffortEntry`，消费活动 Generation 的 `supported / choices / overrides` 投影：存在即时覆盖时以 1px 慢呼吸极光流光细描边点亮边框，右对齐向上弹出浮层按阶段同屏呈现已开启 `allow_effort_override` 任务链的离散胶囊滑块，非首选备选模型收折于与强度数值严格对齐的固定尾槽 `›` 二级子视图，变更经 `PATCH / DELETE /v2/runtime/reasoning-efforts` 提交而不改写持久 TOML 与运行方案）；`1px` 短竖分割线右侧为 `ContextUsageRing` 占用环与发送/停止按钮，占用环共用 `.aurora-sheath-calm` / `.aurora-sheath-hover` 微光细描边并经共享单飞状态消费 `/v2/context/session`（刚启动未对话时显示干净空轨圆环，运行或空闲终态按阈值变色并支持悬停迷你构成浮层，点击开关会话语境抽屉）。两个设定浮层互斥展开并抑制占用环悬停浮层。

Reflection 使用 Agent 保留句柄目录补入当天阅读流。已完成的整理按完成时间插入 Session 提交时间之间，当前根工作位于完成记录之后，待执行请求按受理顺序排列。执行日决定归属，Memory 的目标日只说明整理来源。目录超过保留窗口或 Agent 重启后，不承诺恢复已淘汰的整理，Observation 仅供留存 Trace 查看。

TopBar 与 Home/Memory 页面共用整理表单，受理后打开 Chat 中对应过程。整理气泡沿用 c479ca0 的右对齐、工具图标、淡底色与细边框，标明 Home/Memory、手动/自动及目标日；用户要求可就地展开。它不生成用户消息或正式回答，结果摘要也不播放 User 回答的打字收束动画。无差异的 Home 整理显示跳过与实际清理结果，不伪造思考活动。

## 输入与入场

Composer 在没有未完成 User Turn 时创建新 Turn；已有可接受输入的 User Turn 时直接追加，不提供发送模式选择。目标由运行状态、正式快照和本窗口的创建回执确定，并在提交时固定。已知目标尚未同步、取消中或收尾中时保留可编辑草稿，暂不发送；追加失败不会自动改投下一轮。QuestionCard 的明确回复与普通追加仍使用各自入口。Reflection 不接受用户追加，本窗口在其执行期间创建的 User Turn 由 Agent 调度。

初始输入立即成为顶部气泡，提交中和已接受提示只占气泡边角，不额外占行；正式输入接管时同一节点原位更新。草稿图片同时按单张 `workspace.max_image_bytes` 与单批累计 `context.max_image_bytes` 做温和前置大小预检，提交时经 `POST /v2/workspace/inputs` 暂存为同日 `{ticket, day}` 并缓存在草稿项供部分失败重试复用，活动工作区图片直接传 `workspace:` 引用不重复上传；同一批图片须具有一致的来源日并写入请求顶层 `attachment_day`（遇 `400 turn.invalid_attachments` 或 `409 turn.attachment_day_mismatch` 将文本与草稿附件无损退回输入框供调整确认），乐观回显接管的本地预览 URL 延后至正式交互安装或终态收敛后才释放。用户气泡、已答 `QuestionCard` 与历史 `SessionRefPanel` 按正式 `attachment_locators`（`{ref, day}`）与 `attachment_status` 呈现响应式缩略图画廊：可读图片支持多图 `ImageLightbox` 漫游（三图及以上展开底部微晶缩略图胶片条快速跳选，栈顶模态优先响应 `Escape`）、在对应日期工作区定位原图与一键另存至今日工作区；`expired` 或 `unavailable` 按原位置渲染轻量占位，不发起二进制读取；纯图无文字交互不渲染空文本气泡框。请求摘要仅在没有完整输入时作为内容线索（排队附图展示数量与来源日摘要），不单独显示排队文本条，也不据此判断执行阶段。正式 snapshot 已就绪后才出现单一 Agent 区域及 LiveStatus；准备态不依赖首条 Observation，实际未开始的请求只显示等待抬头，不虚构阶段和计时。

停止入口位于 Composer：目标可取消且文本与待发图片均为空时显示停止，有文字或存在待发图片（含纯图片免文字追加）时显示发送。LiveStatus 不重复提供停止按钮。停止请求只针对交互目标 User Turn，由后端确认执行状态。

整理的停止按钮位于自己的卡片操作栏，明确绑定整理 Turn。问题和预算复用共同组件，所有回复、补额与取消操作都使用该卡片的正式身份（待答 `QuestionForm` 在悬浮 `WaitingResponseDock` 中采用无嵌套边框样式，支持点选、粘贴或拖拽投入最多 8 张图片并支持托盘拖拽调序，随 `answer.attachments` 与顶层 `attachment_day` 一并提交，附图不替代必答选项或文本）；它们独立于 Composer 的 User 输入目标。显示或查看另一张卡片不会改变输入路由。

## LiveStatus 与思考流

`ActivityBuffer` 订阅 v2 Observation，并以 Turn scope 识别归属。`action.call` 形成计划条目，`action.execution` 更新执行图标，`action.result` 形成独立结果条目；取消、未执行与未知结果不伪造工具返回。思考流来自 `llm.model.response.reasoning.summary`，没有摘要时不生成思考文字。Working 从当前 Turn 已安装的 plan 段读取，不将模型 Control Tool 意图当成已安装事实。

活动缓冲不保留完整模型请求；响应只保留 reasoning、Phase1 域选择的 intent/域和控制调用身份。最多保留 2000 条事件并明确标记不完整。挂载或重连后，定向 replay 与现有流按 sequence 合并。需要查看完整模型请求、Context 和响应时，从 Trace 进入 ModelCall 详情。

User 与 Reflection 使用同一套按 Turn ID 组织的活动缓冲、快照适配和 LiveStatus。运行中、最近收束或主动定位的卡片才定向读取活动，普通历史列表不批量加载模型正文；卡片保留自己的已捕获展示。连接存续期间 ChatView 始终保持挂载，切换到其它 Tab 时仅以 `display: none` 隐藏，因此 ActivityBuffer、滚动释放位置和 gist 状态连续保留，隐藏期间的新事件继续进入现有缓冲；断开连接时才卸载 ChatView 并释放对应缓冲。隐藏导致布局尺寸为零时，滚动测量不改写滚动位置或 spacer。正式终态与等待由快照决定，未知终态不默认显示成功。

Activity 只把 `context.control.applied` 作为 todo、milestone、Background 加载/逐出的执行事实；初始背景快照和刷新事件不生成活动条目。模型请求提取局部任务 Skill provenance，以任务指导展示，同一 task 的相同挂载去重，并与 Background 共用资源标签。milestone 是事实寄存器，不默认标记为已完成任务。

Phase 边界只驱动抬头与计时，不添加 Understanding/Planning/Executing 空条目。运行句沿用 c479ca0；完成的阶段计时停止。顶部思考条只取 reasoning；域选择 intent 与 reasoning 共用思考条目样式和 Details 的 Thinking 筛选，正文可展开，所选域作为独立活动直接显示。任务指导归入 Context，长 milestone/todo 可就地展开；待处理的待办设置标为 Set todo，进行中的更新标为 Update todo，完成、取消和移除使用各自标签，悬停显示本次写入的具体状态。域选择请求由 Phase 完成事件确认，同一响应中完全相同的 reasoning/intent 不重复正文。思考与标题共用节奏，等待用户/预算保持活动卡，取消状态单独表达。

动作浮层复用 c479ca0 的紧凑结构：命令、两行输出尾部、前三个命中和修改 diff；完整结果留在 Trace。行先落位，预览再展开；快速释放的队列预展开。手动收起保持关闭，扩大轨迹时折叠滚动窗口外的预览。

预览保留原版缓动与 grow-in 包装。新活动只从顶部插入，旧行随正文流向下移动；计划和结果保持独立身份，执行状态只更新紧凑图标，不替换已落位的预览。深窗口在视窗外回收旧行，底部统一裁切与渐隐，允许半张卡片经过边界；不按卡片可见性自动折叠。

抬头与顶部思考共用 1500ms 节拍，活动堆栈独立逐条释放。顶部 reasoning 换段时，以该思考条目为锚点快速追齐；积压达到 10 条时先快速释放较早的 6 条。快速模式仍从顶部顺序插入，不把整批同时替换；标题文字单独变化不触发清空。

## Turn Trace

`ProcessPanel` 按真实 scope 顺序组织 Cycle/Phase，首个 Action 产生前也能显示模型任务，顶部状态以 `<StatusPill />` 呈现本地化轮次终态。Action 执行按 execution/result 所属阶段定位。阶段卡片保留推理预览、控制请求和模型 context 按钮；模型详情（`ModelCallPanel`）与语境段消息面板在同一 Inspector 体系中按 attempt 事件如实展示模型、延迟、token 用量、生效的推理强度与来源（`live_override` / `task` / `model`，未记录时省略），并将请求中的脱敏图像片段（`{type: "image", mime_type, size, digest}`）呈现为紧凑图像载荷胶囊。活动 Turn 定期刷新有界 Trace，历史读取明确显示留存窗口与缺失情况。

Working Context 显示最后一次留存模型请求中的 plan 快照，并标明捕获时点。Job 状态由 Turn snapshot 提供；历史 Activity 复用 `ActivityBuffer`。Trace 导出通过桌面保存对话框生成 ZIP 目录包，按 turn/cycle/phase/task/attempt 定位模型请求与响应；attempt 的 `meta.json` 如实投影 `llm.provider.started` 中的 `reasoning_effort` 与 `reasoning_effort_source`（缺失时记录 `null`，不反向推断）；`turn.md` 同步纳入 `"trace_visual"` 视觉消息标签与脱敏图像载荷元数据行；request 使用 provider-neutral messages、tools 和 tool selection 投影，保留固定窗口边界与截断标记，不承诺未留存的历史记录。

目录包只有一个 `turn-trace-<turn-id>/` 根目录，所有索引路径均相对此根目录。入口 `turn.md` 先给出 Cycle/Phase 状态及 Action 结果总览表，再从同一固定事件窗口按 sequence 生成可读时间线：展示 Phase1–3 的已观测状态、模型文本与工具意图摘录、task/provider 结果、Action 准备和执行状态及 Turn 输出，并链接完整证据。概览对 provider/task 生命周期合并重复段落，并对模型正文、上下文和失败信息使用固定摘录上限；完整 request/response 与 action 文件仍是细节证据。`cycle.json` 保留阶段生命周期事件；无 cycle scope 的事件不计入 cycle 数量。

概览从模型请求中摘录首次可见的输入、TaskPrompt、Trace 反馈及变化的 plan/jobs；反复出现的相同语境省略，长内容标记摘录并链接原请求。TaskPrompt 首次显示短摘录，后续按相同 label 与前一次留存请求的正文做逐行比较，只展示有界的新增/删除行并链接比较来源；增删两侧均保留摘录空间。连续相同正文省略，恢复到旧版本仍呈现变化，避免重复静态前缀掩盖尾部反馈。等待唤醒或失败反馈可能仅在后续请求中可见，此时只说明捕获位置，不推算原始发生时点。模型提出调用、task 接受、Phase 成功与 Action 执行分别呈现，不相互推断。导出不读取 Session 补齐历史，也不重新调用模型生成总结。

Details 的 Activity 恢复倒序、时间、All/Thinking/Actions/Context/Errors 筛选及行动详情入口。先按连续 Cycle/Phase 分组再筛选，阶段淡底色绘制在组容器上，组内行间无底色间隙；缺少阶段归属时使用中性色。此底色仅用于 Details，不改变 LiveStatus。旧事件缺少 applied 事实时不把控制请求推测为成功。

## Context Inspector

顶栏「语境」与输入框右下角占用环统一打开会话语境抽屉（`ContextInspectorPanel`），顶部采用单行三项 `SegmentedControl`：**会话语境 | 已加载 Home | 已加载 Memory**，始终默认打开「会话语境」，不包含历史追溯或跳转会话历史的入口。会话语境总览消费 `GET /v2/context/session`，在活动 User Turn 期间呈现实时语境（支持按需刷新），空闲时呈现本代当日最新已完成 User Turn 的最终语境快照，刚启动尚未对话时呈现清晰空态；数据映射为统一的 `WindowModel`（`live`），经 `ContextWindowBreakdown` 呈现真实比例的参考窗口条（斜纹预留区、压缩触发刻线，以及下方固定单行高度双层交叉淡入的悬停即时遥测条，配合跨间隙平滑悬停交接保证零布局跳动）、相对尺度的已用内容构成细条、按 Background / Trace / Working 分组的段预算水位条、无歧义 `[基线 X]` 胶囊与配置定位入口。进入单段面板后沿用同一池权重分母读取 `/v2/context/session/segments/{segment_id}` 的已装载消息正文。已加载 Home / Memory 子页优先读取会话语境背景快照，当前进程尚未对话但当日已有已提交会话时回退读取 Session 背景快照；标题、ref 和短正文直接呈现，长正文就地展开，不会调用 `read_top`，也不会改变 Agent 的 Context 或 Home/Memory owner 状态。

对于运行观察或整理轮的显式单请求检视，`ContextOverviewPanel` 仍通过 `GET /v2/requests/{request_id}/context` 按请求身份读取并标明 Reflection 情景徽章；Reflection 结束后不读取 User Session 背景作为替代。Session map 统一由「历史」抽屉与归档横幅承载，对稳定分组引用与关联提示做本地化映射，同日引用统一简化为日内序号，下级内容已包含成员轮次条目时解释卡内不再重复罗列裸引用芯片。Markdown 链接与协议内联代码引用统一由 `ResourceRouter` 携带资源、日期与 Turn 来源直接跳转，不附加行内悬停动作条或覆盖式对话草稿注入按钮。

## 渲染和交互

- 用户消息、Agent 回答、动作摘要和等待问题沿用主对话的卡片、Markdown、动画和滚动锚点；Agent 回答与活动卡片左侧采用 `30×30` 通透微晶极光细描边底托（`.agent-avatar-frame`，`minimal` 风格下自动降级为纯色中性细线框）承载立体双层眼屏 `<TinySoulBot mode="chat" />`（活动或流式输出时头顶灵魂星点轻呼吸，收束后静态常驻），独立历史思考行采用细线底托配单色 `<TinySoulBot mode="avatar" />`。
- 新 Turn 的初始气泡固定在顶部输入槽；从本地发送、回执绑定到正式输入及 Session 接管保持同一节点和表现 key，只入场一次。不同 Turn 保持独立槽位；未读取其运行快照前不提前展示 LiveStatus。追加与回复保留各自交互位置。
- `ConversationRows` 负责交互行与回答呈现，`ChatView` 负责当天布局与操作入口，`useConversationScroll` 管理滚动。最新 Turn 在顶沿下 20px 停泊；运行中不追逐卡片底部，仅长回答打字时跟随正文。滚轮和触摸交还用户控制。
- 回答在活动卡收束后流入，再从 terminal 样式过渡为文档；Session 接管时保持已显示交互的表现身份。历史正文和 reduced-motion 不重播这些动画。
- 完成栏使用正式状态与交互记录中的 Action 统计；正常完成状态以静默镂空勾标与文字呈现（异常终态使用 `<StatusPill />` 胶囊提示）；当同一挂载轮次上方已展示折叠态 `LiveStatus` 且终态为正常完成时，完成栏省略重复的状态词与耗时（异常终态及失败/超时动作计数始终保留），无历史 `LiveStatus` 的 Session 轮次完整展示完成栏。历史 Session 未提供的耗时和模型用量不以零值代替，留存模型详情从 Trace 按需读取。
- 活动动作只显示有限的语义摘要；完整输入输出、失败诊断和模型消息在 Trace 中按需展开。
- Trace 的阶段状态、已接受域和耗时来自真实 Phase 事件，模型 token 只统计留存响应，并标明统计范围。
- 新增功能通过现有 Chat/Trace/Context 组件接入，禁止引入第二套 Turn/Chat 状态机或平行的 v1 事件派生模型。
- v2 API 缺少界面所需事实时，应补充稳定的 owner 投影或 Observation 字段，再由前端适配；不通过读取 runtime 文件或猜测字段补齐。
