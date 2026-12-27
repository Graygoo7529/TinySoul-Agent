# Reflection 与日切设计

## 内部组织与配置

home、memory 子包分别准备情景与来源，turn 子包封装共享 Reflection 内核接入；根 Engine 只编排请求和候选投影。实际审核/写入执行器归 Home/Memory。配置使用 `reflection` section，Endpoint `/v2/reflection` 与 SDK 提交同一种类型化请求；情景可见性统一在 domain/action TOML 中声明，没有 Reflection 专属 catalog。

## 所有权

`plugins/reflection` 编排 Home 与 Memory 的模型维护任务、维护可用性投影；`agent/lifecycle` 拥有日期决策；`plugins/archive` 协调确定性归档。Reflection 是同一个 Agent 的专门执行情景，由 Home/Memory TurnProfile 提供整理提示、语境与插件能力；它与 User Turn 同级，复用同一 Turn/Cycle/Phase 和 Action 内核，不写 User Session。普通对话不挂载 Reflection 提示、整理请求动作或专属持久写服务。

SDK、Endpoint 和定时来源只能提交 typed request。Agent 将 daily 触发拆成独立 Home 与前一日 Memory work；Memory 请求必须有明确 target_day。执行日始终是 Agent 持有的当前 CalendarDay，历史目标不修改执行日或当前工作区。

ReflectionScheduler 属于 Reflection 插件，使用注入的通用 DeadlineTimer 进行异步等待；environment 不导入 Reflection 请求或调度规则。到期请求保存 scheduled_day 与稳定身份，满载时保留同一请求，重试跨午夜也不改变原目标日。Trigger 经类型化提交端口安排根 work，`reflection.due` 事件仅供独立订阅观察，不因重复投递再生成请求。启动晚于当日计划时刻不补跑。来源随世代启动和关闭，日切暂停/恢复不重建其到期游标。

## 日切与归档

Reflection 只定义本地触发时刻，时区来自应用时钟。按本地日期选择下一次触发目标，用两端时间戳之差等待，避免夏令时把实际间隔固定为 24 小时。

日切必须可靠完成，历史重访则是尽力而为的。旧日 Workspace 冻结完整索引，普通资源和日级输入进入归档，PIN 资料原地保留。归档不承诺永久可读，也不承担版本备份。

日期定位一次归档，不是整日资料的统一到期时间。Session 事实、语义地图和当日 Memory.md 长期保留。`reflection.archived_workspace_retention_days` 默认 90 天，包括正式输入、普通资源、执行工件和清单；`reflection.archived_trash_retention_days` 独立控制历史回收站，默认 14 天。各项 `0` 均表示不再新增到期决定。

以归档实际发布的应用日历日为起点，当活动日与起点相差至少 N 天时，该项停止读取、复制和视觉重访。停机补结转或延迟恢复以成功发布时的日期计时；交互和引用仍属于原日。跨午夜的 Turn 在持有原日 lease 期间不会突然失去来源。

Archive 在已生效世代首次正常准备和日切成功后清理，不依据尚未激活的候选配置删除数据。先原子记录到期，再核对日期目录、完成日志和目标，物理删除对应子树后记为已清理。未完成或重定向的目录不参与删除。失败只报告诊断，下一次日切或重启时重试，不回滚已完成的日切。已提交的到期决定不可撤销，延长期限不能恢复原件。

DailyLifecycleCoordinator 的 read/write lease 协调活动访问和排他日切。先准备 Workspace 的冻结清单，再由 Memory owner 校验活动记忆，Session 连同 Memory.md 归档，随后 Workspace 依冻结清单移动普通子树与 Trash。初始化顺序为 Session root、空活动 Memory.md、Workspace 新日索引。Home overlay 与持久 memory 跨日保留。

pending transition journal 绑定参与布局和有序的 owner 步骤，可在启动时恢复。恢复不从半移动的根重算固定关系，冲突不覆盖；新日一致并发布后才恢复来源。`archive/catalog.json` 登记日期、保留起点与分项状态。发布时日期目录必须具备 `transition.json`、`session/`、`workspace/` 和 `trash/`；历史读取时独立判断各来源，只向 owner 提供可用的只读入口。Reflection 不自行拼接 Memory 或 Session 私有路径。

Agent 启动和每项 work 前运行日切，随后刷新 Reflection availability；短文件操作等待完成后才传播取消。跨午夜活跃 Turn 的 day lease 持续到收尾结束，新日工作等待该 lease 释放。日切不依赖 LLM。

## 请求与 availability

手动入口表示用户明确允许本次指定整理（按 Home 或带明确 `YYYY-MM-DD` 的 Memory 选择，并可附带整理要求），HTTP/SDK 传递同一类型化请求与 `instructions`。每次授权产生一个独立排队 Turn，不抢占活动根、不形成持续许可；受理回执与完成结果分别报告。daily 只供自动策略，在 Agent 边界拆成独立 Home 与前一日 Memory 请求；按触发日/profile 去重。手动与自动 Memory 均允许更新已有 daily，触发去重与文档存在是两个事实。定时源不执行任务、不保存业务 cursor，启动晚于计划时刻不追补。

availability 是运行内存投影，不再写 availability.json。候选来自 Archive 日期目录、Memory daily 目录和当前日，重启重新查询 owner；每页最多检查 64 个日期，并返回 next_before 与扫描覆盖数量。memory_days 表示可再次整理的日期，missing_daily_days 只表示其中尚无 daily 的子集，不表示冻结或已完成状态。Workspace 过期不影响 Session 和记忆整理；个别归档来源损坏时报告诊断并使用其他可用来源。没有可用事实或已有 daily 时 skipped。活动数据和持久记忆损坏仍按原 owner 的失败边界处理。自动策略不会遍历所有历史候选。

## 三种 TurnProfile

Reflection 的固定任务输入、情景指引和 answer 语义位于 `prompts/plugins/reflection.py`。原 Reflection owner 继续选择 Home/Memory 情景、绑定日期与来源并授予服务；文字本身不形成整理授权，见[固定模型文案设计](prompts.md)。

Session 来源包含不可变历史与已提交解释，Reflection 通过同一只读视图 inspect；不获得 core.session.organize 的写服务。会话解释由 User Turn 自主整理，与 Home/Memory 持久维护属于不同提交边界。

三 profile 使用独立 Context/Action 视图、相同执行骨架和 core.answer 完成意图。User 使用 effective Home，只能改 runtime overlay 和活动 Memory。Home/Memory Reflection 使用 actual Home 作为判断基线，同时保留通用域和当前 Workspace 工作台，专属写动作分别归 Home/Memory domain；不会相互取得另一种持久写 Action。

Home 使用当前 Session、Workspace、memory:current 与可选 latest。Memory 使用目标日 Session、目标活动 Memory 和严格早于目标日的 latest；来源可属于当前日或历史归档，也允许仅凭已有 daily 继续整理，当前 Workspace 仍可操作。历史 Workspace 以只读 workspace_archive 段提供日期引用，经 core.context.inspect 分页检查；不会冒充今日 workspace: 资源。

普通 User 的按日历史授权不会传入 Reflection。Memory Reflection 可按需查看已绑定目标日的归档图片，受相同视觉预算和回收规则约束；从归档复制也只接受已绑定日且有正文的文件。历史对话中的既有判断与当前视觉观察分开，值得留存的资料通过原交互引用提供长期线索。Home Reflection 无归档来源。

整理过去的决定应以目标日证据为准。仅有记录的固定文件可核对其日末存在与用途，不能恢复原文。若还要了解进展，可显式用 `workspace.inspect` 读当前同路径，必要时另行 Search；文件可能已移动或换了内容。观察日和目标日分别表述，不用当前工作台上的新内容倒推昨日。仅有 PIN 不增加整理任务或改变来源资格。

core.ask 可以在确有信息缺口时暂停同一 Reflection Turn，回复、预算和取消仍由同一 Inbox 处理。core.answer 在 Reflection 中保存完成总结，不发布用户正式回答，也不写 User Session；等待超时、停止、耗尽和失败保留通用 TurnOutcome。

情景选择集中在对应 domain/action 文件的 visibility 中，按 Action owner 的同一规则编译。策略只在装配已授予能力内筛选，不能开启另一情景的持久写或不可用 backend。Phase1、Phase2 与实际批次执行使用同一有效视图，共享 catalog 不被修改。HomeReviewService 和 MemoryKnowledgeService 只注入对应情景，通用服务不暴露持久提交或日生命周期操作。三个 profile 名称不变，专属 Reflection domain 已删除。

## Home Reflection

Home owner 提供 diff snapshot 与基于 token/version 的接受/拒绝，其 actions/review 只按稳定 Home 引用选择条目并返回逐项结果。`home.diff` 无选择时给目录，明确选择时展开差异；`home.review` 接受或拒绝选项。

改写通过通用 home actions 修改 effective overlay，再重新 diff/review。只有 SKILL_MEMORY 的条目不能直接 accept，需要先把经验落实到有效 skill 修改，或拒绝该条。批量 review 逐项提交，失败不撤销已经成功的条目。Turn 结束时报告剩余计数，仅在 owner 确认全部解决后清除空 overlay；core.answer 不伪称所有 diff 已解决。

## Memory Reflection

目标日期在受理时固定，来源在实际准备 Turn 时绑定；未来日期在 Agent 受理边界拒绝。当前日绑定已完成 Session 的固定视图与活动 Memory 快照，后续追加事实不改变本次来源。历史日读取 owner 验证的归档；仅有既有 daily 也可整理。历史 Workspace 只读，当前 Workspace 保持可操作。模型通过 memory.search/inspect 查已有知识、通过 Context inspect/search 查来源；提示要求少量多步地复用、修正与沉淀。

memory.write_daily 写目标日完整 daily；memory.write 写一份 entity/concept/fact/note Markdown，两者执行器属于 Memory owner。无 daily 时整理完整文档，有 daily 时先读取，再修订、重组和补充，不要求冻结来源。Memory owner 校验完整候选 catalog 后原子替换单文档。引用或 redirect 目标须先存在，因此模型先建立目标再迁移来源；此前成功文档不会因后续写入失败而回滚。

没有 draft/preview/commit 八步控制器、多文档事务或专用 reflection.complete。task 的本轮绑定只保存 target 与只读来源，清理不撤销已接受持久写入。

## 失败与观察

可修正参数和 review/write 拒绝是局部 ActionResult；损坏存储、契约或配置错误在所属 owner 边界归类并由 owner bridge 映射。Reflection task 的已知 I/O 失败形成有限 task outcome；Runtime transfer 与取消保留原身份。取消后的 ReflectionOutcome 保留 task kind、target_day、底层 TurnOutcome 与已提交事实；不会返回裸 User outcome。准备、可用性和清理文件操作均通过 joined owner 边界完成。

必要 Turn finish 失败阻止成功发布，close 失败保留诊断。Observation 只提供请求身份、执行/目标日期、状态、计数和有限错误类型；不替代业务事实。reflection.started/completed 中 active_day 与内层 turn.started 都是当前执行日，target_day 单独表达历史来源。
