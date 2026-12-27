# Session 设计

## 定位与内部组织

Session 拥有同一 CalendarDay 内已完成 User Turns 的不可变业务事实，以及有来源、可修订的会话理解。records 封装事实与恢复，annotations 封装语义节点、关系和原子变更，views 从两者派生地图、线性交互和渐进读取。Engine 是唯一 owner，Service 提供按权限划分的异步门面；不另存森林、交互副本或平行摘要日志。

Session Map 的事实列表、语义解释和话题森林是同一组内容的不同职责。森林是有界导航投影，底层关系可共享或形成回路；一个 Turn 可属于多个话题，不设置唯一主要话题。Session 不承担通用运行日志、前端审计库或跨日语义地图职责。

## 不可变事实与完成

输入可以仅含图片。Session v12 的可选 attachments 按顺序保存正式输入引用；重复提交同一图片也有独立位置。输入节点产生真实 references 边，交互提供带 Turn 日期的定位器；历史 Background 不自动载入图片，也不在摘要再列正文已展示的引用。折叠后仍可保留必要入口。文件归 Workspace，不从文件名推断轮次或发送事实。视觉呈现不是另一条交互或历史 note，检查过的图片沿用统一阅读回忆。

User 的 `core.context.inspect` 可用 `session:history/YYYY-MM-DD` 浏览或以 query 定位指定日期的交互，按目录分组、Turn、输入和输出逐步披露。完整 Session 不设置自动过期，不将历史裁剪为另一份聊天文本。跨日访问不合并地图、不安装新的 Background、不授予旧日写权限；当前 Search 和 Organize 的范围不扩大。

附件曾经出现是不可变事实，原件是否仍能打开是查阅时的状态。工作区仍在时，阅读叙事指向 `workspace_archive:YYYY-MM-DD/path`；工作区过期或缺失时，说明原有图片数量及不可用原因。SDK 仍返回原始引用、顺序及来源日，不重写当时的正文和回复。历史回答、注释与 Memory 能解释当时的判断，不代表本次看到了像素。

唯一 Turn completion 管线从 typed Trace 保存原始输入、追加与回复、plan 终态、来源引用、段快照、正式输出、执行状态和必要反馈。时间线记录输入安装/可见、Action 请求/开始/结算及交付事件的 owner 观察顺序；受理顺序单独保留，不把并行结算顺序当作请求顺序或外部因果时间。

输入身份与 reply_to 可精确连回成功的 core.ask；行动使用请求登记次序的 occurrence ref。success/failed/timeout 保存 canonical result，cancelled/not_executed/unknown 保留实际执行事实，不伪造结果。正文只存一处，时间线只引用输入、行动和必要 note；Session 段 seal 只保存历史来源，不递归复制 prior-Turn 正文。

Session completion 位于必要 finish 的最后，通过 joined owner 等待本地提交。前置 finish 失败仍保存已知事实，不把回答候选发布为正式 output；后续 close 失败只追加诊断，不二次提交。

Turn record 与 manifest 使用当前严格协议。正式身份为 `YYYY-MM-DD/<sequence>`，日目录内记录保存为 `turns/<sequence>.json`，读取时校验记录归属日。record 相同身份/业务事实幂等复用；冲突失败。reconcile 只恢复事实索引，收养已写入但未进入 manifest 的孤立记录，不改写注释。不提供旧格式兼容或静默迁移。

## 语义解释与 Organize

`core.session.organize` 是 User Turn 内唯一的模型整理动作，属于 core 规划域、由 Session 插件执行。Phase2 给出完整小批变更，Action 不调用额外 LLM，不建立新 Reflection 情景或后台整理任务。SDK 和 Reflection 只有 Session 只读服务。

v2 语义节点表达 thread/note，节点有原始事实来源。thread 以非空 turn_refs 声明同日已完成轮次成员；note 的可选关联轮次不改变分类。关系表达顺接、分支、澄清、修正、支持、否定、解决或转向，端点经校验；短说明与直接 source_refs 均可为空。节点来源不冒充边的直接证据，程序不声称证明关系成立。事实 contains/precedes/replies_to/references 确定性派生，不由模型改写，也不自动推断话题或因果。

同批新对象以局部 key 互相引用，owner 分配稳定 ref；修订使用原 ref 和完整语义字段，来源可以纠正。撤回保留原身份和状态，必须同时处理该节点仍活动的关系。合流建立新解释入口，旧分支与历史 ref 保持可读；不移动事实以制造唯一父节点。变更历史沿原有 Action 记录追溯，不再保存对象版本链。

整批候选经来源、对象与关系校验后，在 Session 锁内一次原子替换 map.json，再发布内存快照。缺少该文件表示尚无注释；损坏文件不能降为空图。没有 CAS、图数据库或跨文件事务。

### 当前轮证据

活动 Turn 只读 facts 与 Inbox pending 分离呈现，queued 根请求不是已安装输入；完成后以 Session record 替换活动 projection。QuestionContent/QuestionAnswer 是 Action、Inbox、Session codec 和 Endpoint 共用类型。问题保存说明、核心问题、完整选项及回答约束，完整 text 在读取时派生；回复保留用户选择/comment 或自由回答。Trace、Session 单项读取与线性历史从对应问题补全回复叙事，不改写输入原文。动态资源 locator 只采用记录的真实 binding。

Context 提供只读 ContextTurnFacts，Action 在事件循环取得快照后交给 joined owner 操作。Session 共用完成时的引用映射，把当前已接受输入、已结算 Action 转成最终 Session occurrence；不 seal 活动 Trace、不对已结算子集重新编号。

当前证据只可解释已有历史，不进入 prior-Turn 目录、话题成员或线性交互正文。段更新时绑定本轮证据快照，精确读取标注 active_turn；完成后相同 ref 读取不可变 record。未接受输入、未来结果和未结算 Action 被局部拒绝；若完成记录未能保存，来源报告不可用，不伪造证据或回滚已提交 map。

活动 Action 的披露复用完成记录的同一投影，只增加活动来源标记；失败原因、反馈、结果和资源引用在 Turn 完成前后保持一致。活动 Turn 仍不进入 Session manifest、历史目录或线性交互正文。

## 同一 Session 段的两个投影

Background 先展示语义地图，再展示按历史顺序排列的线性交互。地图只包含解释、关系和 refs；正文从同一 Turn records 投影，每个 Turn 只出现一次，未归类 Turn 也在候选中。

交互流按 Turn 包装，保留初始输入、追加、问题、完整有序选项与说明、回答和 comment、显式 core.reason 产物、Action 请求与实际结果、正式 output。reason 的产物保留其实际结构，不称为统一结论，也不包含供应商隐藏 reasoning。只有正式 output 已表达的成功 core.answer 才去重；失败、超时、取消、未执行和结果未知保留实际事实，无 output 不伪称已发布回答。行动结果按结算位置呈现，不能提前到开始位置，使中途追加与执行反馈的顺序保持准确。

输入 Trace Entry 在 completion 时映射回原 input occurrence，不再保存为 note。Session 资源出现位置使用 ref，目标资源使用 target_ref。foldable Action 持久化其精简事实：Inspect 记住目标解释、返回范围和后续页状态，不保存已读取资源的旧全文；Search 可保留真实命中摘录。预算衡量实际渲染文字，先保留完整交互，超限再摘录长结果或折叠整轮；问题与回复共同保留或折叠，不产生孤立选择。

Segment 在 open 时固定 prior-Turn manifest 和注释快照。Organize 提交后发 Signal，prepare 读取最新注释并共用已缓存的不可变记录，install 同步替换视图；不扩大本轮历史集合，不每 Cycle 重扫文件。SDK 新读取可见最新提交，已取得的固定视图保持快照语义。render 与 reclaim 无 I/O。

### 预算和压力

地图导航和线性正文共用 `session.context` 的 token 额度（可固定或按池份额），inspect 使用独立 `max_inspect_chars`（默认 8192 字符）。导航优先近期成员与来源，地图以目标额度的 30% 为上限（最低导航头除外），节点与关系各自只展示一次，超限折为标题/ref；其余内容由话题、注释、未归类与完整历史目录覆盖，不要求枚举全部节点。

线性候选去重后，优先最近三轮、解释直接引用的较早 Turn、未归类 Turn，再考虑其余历史；最终仍按稳定历史次序呈现。正常容量内完整展开多轮。超限时省去普通 Action 详情，对长输入/输出明确标记摘录；问题和选项不截断，连同回复仍放不下则整 Turn 折为线索/ref，不留下孤立的“第二项”。

Inspect 的压力缩减复用读取事实的语义预算，保留目标解释、完整引用、实际范围/数量与后续状态；省略条目详情时明确计数，不对格式化结果直接截取前几个字符。请求意图仍完整呈现，不依赖保存旧续页令牌。最低读取事实仍放不下时折叠整 Turn，不切断引用；缩减不会改写已保存 Action 结果。

L0 保留对话、推理产物、里程碑与有界行动摘要，不内联写入正文或推理请求模板。L1 折叠过程，长输入/输出标明摘录；L2 保留诉求、结论或真实终态、里程碑及关键引用；L3 仅走地图目录。按段额度或全局请求目标降档，最低保留目录入口。回收只缩小已准备、已披露的内容，不补选新分支、不改写事实和注释。Organize 更新沿用已收紧预算，下一 Turn 才按初始容量重建。

L1 的长输入、追加与正式回答保留首尾，省略符计入单字段 600 个估算 token；行动计数可缩短，但 `#actions` 引用保持完整。L2 的诉求与结论同样保留首尾，里程碑值只取有界前缀。字段限额不是整条消息的额度：完整问答不够放时整轮降档，不剪问题选项或把回复单独留下。这些摘录只改变 Background，精确 Inspect 仍读原始记录。

## 渐进读取与分页

`core.context.inspect` 通过 session: 路由访问：

- 地图入口通向话题、全部注释（含撤回）、未归类 Turn 与完整历史；较多历史分成稳定的 Turn 组。
- 语义节点返回解释、直接关系、关联入口与事实来源，不递归复制成员正文。
- Turn 返回与 Background 相同的完整交互流，另给 Action、timeline、输入、输出、Working、note 和资源入口。
- 行动集合按请求顺序列 occurrence，事实叶子返回原始请求、已知结果或中断事实。资源引用保留来源日，不读取今日同名文件。

Turn 目录的 note 线索是导航而非另一份事实：文本提醒直接摘录，决策先显示请求的控制名再附简短可见内容，历史结构化提醒按已知字段取线索。`#note/N` 和范围查询仍读原记录，目录长度不限制可定位的证据。

所有层级复用语义披露页和 opaque continuation。owner 先构造可读交互、关系或导航项，再按完整项分页；长正文切片保留角色、标题、引用与覆盖，问题的长选项说明保留对应选项身份。模型直接阅读页面，宿主保留完整项的结构化事实；部分正文不能冒充完整问题或注释对象。query 在地图范围搜索事实与解释，在 Turn 范围搜索其事实，在语义节点范围搜索自身与直接事实来源；不沿任意横向关系递归检索。精确 ref 读取不依赖 query。

读取历史 Search Action 时，Background 的短摘要不充当正文。Inspect 按保存顺序呈现每条已存命中的标题、引用与整段已存摘录，超出单页才分页；范围内的 `query` 在同一份正文上定位。当时展示但未保留详情的结果不补取，原文件今天的内容也不作为历史证据。

回复在活动证据、历史 input 详情和 Turn 内交互中使用同一问答投影。长 reply 的后页保留核心问题、选择标签或自由回答线索，并标明当前属于关联提问、选项说明、comment 或回答；正文仍包含完整提问说明。查询和目录使用相同的回复标题，不让冗长说明开头代替问题定位。

语义节点声明的直接 Turn 来源覆盖该 Turn 的完整事实范围；声明的输入、Action、note、resource、output 或 working 叶子只覆盖对应叶子。Turn inspect 返回的子 ref 可以继续逐级 inspect，分页只展开当前页面的直接内容，不切断渐进读取链。

分页绑定日、固定来源集合、过滤条件和实际读取内容。解释正文、关系或该范围查询结果变化使旧 token 局部失效；无关注释变化和背景折叠不使未变页面失效。事实正文页不混入可变话题标签。inspect 不修改 Background，不常驻展开集合；本次完整返回页先进入一次取得响应的主循环 Phase1/Phase2 LLM 请求，之后才允许按 Trace 规则折叠，Action 内部模型调用不解除保护。读取历史 Action 不修改其已保存结果，本次 Inspect 自身的结果独立折叠。

`core.context.search` 通过段的来源入口查询固定 prior-Turn 事实和已安装解释，支持 `query`、`directory`、`refs`、`backlinks` 及显式 filter/select/rerank 管道；不以已压缩 Background 作为搜索语料。查询命中保留可 Inspect 的原始 ref，解释及其来源关系与原始事实分开。SDK SessionService.search 使用独立的日级 SearchSession 和只读快照，没有活动 Context。辅助选择调用不 seal Trace、不提前记录 Turn，也不解除 Inspect 展示保护。

## 日生命周期与服务

已完成 Turn 的段快照包含当时已安装的 Home/Memory Heap 正文。Session 的只读背景页直接呈现该快照，当前资源后来改变不会改写历史；没有保存正文的旧记录明确表示不可用。动态资源的原日绑定继续沿记录解释，背景快照不替代 Home/Memory 的事实所有权。

Session root 包含 Memory owner 维护的活动 Memory.md；map 与 turns 一起归档，新日为空图。同日重启保留注释，归档与 Reflection 共用只读 SessionView，不创建可写归档 Engine。Memory facts 从原有记录派生，不把模型解释升级为 Memory 的原始证据。

SessionService 暴露读取；SessionOrganizeService 只注入 User profile 的 Action 和可更新段，两者共享同一 Engine。SDK 保持只读并绑定世代/日 lease；没有外部 Session 编辑 HTTP API。visibility 筛选不能授予缺失写服务。

## 失败边界

无历史、无效来源、未知 ref、冲突变更与不完整撤回返回有限 OrganizeResult，整批不提交；inspect 的未知 ref/token 失效映射为 Context 局部失败。活动存储损坏、I/O 与内部不变量仍经 RuntimeSessionBridge 处理。按日重访时，打不开的历史来源只使本次历史请求不可用，不改写旧日清单，也不替换当前 Session。

提交成功而后续 prepare 失败时保留真实持久变更，不重放 Action；已开始的本地提交在取消前完整 join。附属清理诊断不覆盖已记录主结果，必要记录失败如实报告。没有围绕假设故障建立补偿事务或第二套恢复状态机。
Search 的 L0 从已保存的来源、候选数、覆盖和真实命中引用投影为短摘要；旧 `source/selected` 记录只在读取侧解释。Compose 的回忆是写入事实，不标记为 Inspect 或保留生成全文；Job 的历史输出摘录不改写采集时的截断状态。
