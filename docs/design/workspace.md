# Workspace 设计

## 所有权与内部边界

**Workspace 负责正在做的事，Archive 负责已经发生的事，Memory 负责值得记住的事。** 工作可以跨越很多天；昨天的记录不应被今天的修改覆盖，长期记忆也不依赖每天复制整张书桌。

Workspace 是活动文件、目录、索引与 Trash 的 owner。磁盘是内容事实；manifest 保存活动日、显式固定和可重建的资源分类、大小与时间。Working 段准备时从一次索引快照生成有界目录树；目录显示子项计数和引用，不保存文件正文。

对外装配入口是 WorkspaceEngineBuilder/WorkspaceEngine；Action、SDK 与 Endpoint 通过 WorkspaceService 调用同一个 owner。服务由 Agent 注入世代与日级准入作用域，切换后旧对象失效。归档访问使用 WorkspaceArchiveView，只读目标日快照，旧日引用不解析到新日同名文件。

内部 storage 封装 manifest、reconcile、文件变更与 Trash，inspection 提供有界文本/图像/文档读取和搜索。Engine 组合这些职责并拥有同一进程内锁、日期与变更发布。actions 按显式操作、LLM 生成/分析和结果投影划分，不建立第二份文件或索引状态。

## 文件与轻量索引

资源身份使用 `workspace:<relative-path>`。owner 拒绝绝对路径、越界、内部元数据目录以及 symlink/junction 跳转。`workspace:` 可作只读目录入口或目录搜索范围，不是文件或写入目标。

Manifest v7 保存有效固定来源与项目线索。活动旧索引经完整扫描和用途检查后升级；旧归档按原版本读取，不重写、不追认新的固定策略。扫描受记录数量上限约束；不完整时保留原 manifest，不把未访问资源当作删除。目录展示 token 水位独立于扫描上限，优先保留项目和直接固定入口，继承后代不逐项提权。不能解释的存储数据作为 owner 不变量失败报告，不自动清空。

PIN 决定日切时是否留在原地，不是备份或版本管理。显式固定随正式 move 移动，入 Trash 时解绑，同日恢复原显式选择。解除手动固定不取消项目关联或父目录继承；最后一个来源消失也不立即搬走，下次日切按当时状态处置。内部目录、inputs、jobs 和 connections 不可固定。完整扫描清理已消失的显式目标。

若需留存阶段成果，用现有写入或复制能力在固定范围外创建独立普通文件，确认没有项目直接关联。归档保留其日末内容，不冻结创建瞬间，不递归保存文中链接指向的文件。

`*.project.md` 仍是普通 Markdown。可选 YAML 头声明标题、命名主机目录和直接固定目标；正文的本地 Markdown 链接及图片也参与一跳关联。引用目录保留后代，普通文档的出链不级联。坏头不使扫描失败，仍保留项目自身和可识别的正文入口。目标按首次出现去重，取前 64 项。未命中和超出上限分别报告，不阻断有效 cwd；缺失项随完整扫描重新判断，不自动改写文档。Working 展示标题、根名及必要异常，不常驻物理路径。外部目录只用于显式进程 cwd，不挂载、不索引、不归档。

同一 Engine 的短操作由可重入锁串行化，单文件内容使用原子替换。没有 digest/revision、read-set、mtime CAS 或提交前来源复验。外部进程共写时可能覆盖内容，owner 锁不构成跨进程锁或文件系统快照。调用方须明确创建/覆盖意图。

## 行动与提交

| 行动 | 行为 |
|---|---|
| inspect/search | 根、目录和文档片段的分页披露；检索有界候选 |
| pin | 设置或取消显式固定；create/compose 可随写入请求固定，固定失败不抹去已提交写入 |
| create | 写入短 UTF-8 字面量，默认拒绝覆盖已有目标 |
| edit/append | 唯一锚点替换或前后插入；末尾原样追加 |
| copy | 将活动文件、受管输入或获准且有正文的历史文件原样另存至活动普通路径；不覆盖，不递归，不重编码 |
| move/mkdir | 移动或重命名活动文件/目录，或创建目录；已有目标冲突不覆盖 |
| delete/restore | 可恢复删除、按精确 Trash 身份或当日原路径最近一项恢复 |
| compose | 在当前 Action 内生成全文或指定标题/行范围的替换或插入文本 |

edit 对每一项在前项结果中优先精确匹配；仅零匹配时按完整行忽略尾部空格/tab。歧义的诊断有界列出行号，整批最后一次提交。before/after 行边界插入会补缺失换行，行内不补。

所有文本修改均受完整文件写入上限约束。move 更新资源及子项的索引身份，不重写已保存的 Session 引用。

move 与 restore 在 owner 锁内移动内容，再由 reconcile 重新索引；不预写中间索引。已移动但索引失败保留已提交引用，不声称回滚。

copy 和 move 均要求完整来源和目标，不接受片段。copy 经来源视图核验正文资格，按块复制到目标目录临时文件并原子替换，再统一索引和发布。副本不继承源显式 PIN，目标位置和项目链接照常决定固定关系。另存输入或取回归档不改写原件、历史引用或项目链接。需要跨日持续工作时，另行固定或关联项目。

Resource/Web 通过 write_bundle 预检全部目标、覆盖策略及待删旧资产，在同一锁内依次提交并刷新索引。每个文件原子替换，多个文件不构成断电事务。后续文件或索引失败时，WorkspaceIOError 保留 committed_refs；已发生的副作用不回滚，也不伪称整个操作未执行。

批次的唯一性、写删冲突、父子冲突与结果匹配都基于 owner 解析后的 Path，不能仅比较输入引用字符串；Windows 大小写等价路径不能成为同一批中的两个目标。reconcile 按同一平台路径身份保留元数据。包装内部删除或索引失败时，外层合并内层已经确认的 committed_refs，准确保留全部已提交内容变化；这些事实沿既有 bridge、SDK 与 Endpoint 协议传播。

Trash 条目保存原身份、日期、子项记录和内容。内容存在是可恢复事实，没有多阶段 marker 或恢复 Trap。移动未发生或恢复已完成的仅元数据条目不列为可恢复内容；损坏或丢失元数据作为边界失败，原内容保留。恢复目标存在时返回局部冲突。Archive 的日切 journal 是不同的确定性存储协议，继续由 Archive owner 维护。

## 有界读取与模型输入

`core.context.inspect` 按 `workspace_archive:<day>[/path]` 查目标日清单。User 按需打开已完成的归档，不默认加载历史目录；Memory Reflection 只绑定目标日；Home Reflection 不提供该入口。目录披露当时直接子项和计数，文本按标题/行范围与内容绑定分页；明确检查有快照的图片才请求视觉呈现，文档和普通二进制披露元数据。未存正文的固定项只返回记录和现状入口提示，不打开文件，也不允许复制。返回页、覆盖、回忆和视觉引用均保留目标日。`workspace.inspect` 只读取现状，不保证仍是同一文件。页面有界不代表内部流式读取。

两段的目录文本和折叠摘要来自同一份准备好的投影。摘要只数最终可见但未展开的非空目录，以及因根层容量省略的根项，不数隐藏子树中的目录；不改变磁盘或索引。

compose 的固定引导、输出说明及资源包装由 `prompts/plugins/workspace.py` 管理；owner 解析引用、选择正文和组合 TaskPrompt，限制来自真实调用参数，见[固定模型文案设计](prompts.md)。

WorkspaceReader 提供 owner 绑定的文本分页、全文可编辑读取和 blob 流式 Range。Text continuation 绑定实际文件 digest 以识别内容变化，但不形成 CAS；full 读取超过写入上限拒绝，归档视图 editable=false。Agent SDK 负责 generation/day lease，HTTP 不直接打开任意路径。

`stat` 提供元数据；`workspace.inspect` 与 SDK Inspect 读取当前资源，没有内部模型调用。引用可指定行或 Markdown 标题；小文本完整返回，大文本按 continuation 续读，并报告实际行/字符覆盖。文本、目录与元数据复用语义披露页，max_chars 同时约束机器页面和模型文字，包含引用、说明及续页开销；长正文只切正文，目录返回直接子项。活动或归档图片的模型 Inspect 经真实格式、尺寸及内容校验后请求 Trace 视觉呈现，普通 SDK 浏览保持元数据读取。续页绑定选定内容，不锁定文件、不构成 CAS。当前文本 Inspect 仍可能全文读取和扫描。

`workspace:inputs/` 是日级正式对话输入目录，普通操作只读。上传只生成当日私有暂存凭据，不进入清单、事件、归档或模型输入。排队受理时冻结所选文件；日切不查 Session，调度器在根工作准备时保留排队仍需的来源日，清理由 owner 管理的过期暂存。完整性校验只服务暂存交付，不给普通文件增加版本协议。

正式附件按 `HHmm-Tnn-nn.ext` 保存，例如 `1432-T07-03.png`。前缀是应用本地 Turn 开始时间和日内正式序号，末尾是该轮第几张图（含追加、回复）。序号至少两位；扩展名来自真实格式。重复内容仍有独立位置与副本，原工作文件日后编辑不影响附件。直接提及文件或调用 Inspect 不生成输入副本。交互、日期与文件的联系来自正式记录而非文件名；已存在的历史引用原样有效。主机绕过 owner 直接改写仍可能破坏原图。

search 明确区分文件、目录前缀和整个 Workspace。来源字符预算、共享候选快照预算、模型输入及页面预算各自归其 owner；实际文件读取经 joined owner 边界执行。原生 matcher 在原始正文逐行做 literal/regex 匹配，跨内容单元的文本不丢失，casefold 后的命中仍映射回原文行列。正则共享一次 0.2 秒匹配预算；超时或来源超预算返回 scope_required，不能当作零命中。SDK 与 Action 只使用同一 search 服务，不在 matcher 内按展示数量提前截掉候选。

Inspect 的实际正文页进入正式 ActionResult，并以可读文字进入当前 Trace；收到一次主循环模型响应后才允许容量折叠。精简投影保留资源说明、精确引用、请求和实际覆盖、执行状态及是否有后续，不保存旧正文或续页令牌。Session completion 使用该精简投影，重读文件沿现态进行。Search 折叠保留引用、标题和真实命中摘录。正文不进入 Working；LLM 内部任务继续通过 target_ref/references 局部读取。

`workspace.search` 使用 `query`、`directory`、`refs`、`backlinks`、`result` 来源，并可组合 `filter`、LLM/decision model `select` 与 `rerank`。query 保留 literal/regex 与文件/目录范围；backlinks 扫描当前 Workspace Markdown 的真实链接，可接收跨 owner anchor，返回源文件和行证据。文件资格由类型/日期筛选，与 exclude_refs 一起在正文读取前处理；Workspace 不建立隐式 Embedding 索引。共享 SearchSession 保存完整结果快照，按 Turn 或 SDK 日 lease 隔离。

compose 由 `workspace.compose.generate` 绑定普通 LLM task profile。无片段为整文件创建/显式覆盖；有片段则目标必须存在。按同一标题/行规则取得切片，把相邻上下文标为只读，按剩余写入容量验证输出，拼回未涉及部分。生成期间不持锁，最终不比较来源版本。截断目标、无效定位、超限结果均不写入。提交后从已提交文本生成有界首屏，不再独立读盘确认。模型按写入范围或 `workspace.inspect(continuation=…)` 续读；选区改变则重新打开。折叠只保留写入、覆盖与来源。未知扩展名可返回本次生成摘录，不改变文件分类，也不签发无法兑现的文本书签。

## Turn、进程与日切

日切前完整扫描并重读项目，将旧日清单冻结在本次 pending 中。固定资源及必要祖先留在原处；不在保留集合中且父目录仍保留的节点是互不嵌套的移动单元。普通子树同卷整棵移走，混合目录仅移动其中的普通部分。未索引内容随所在父树处置，不单独删除、不跟随重定向。只有清单和应归档的内容进入历史；不按长期资料的字节数筛选去留。

冻结清单也是恢复依据。每个移动单元只有来源在时继续，只有目标在时复用；两侧都有或都没有则保留现场并失败。验证归档和保留项后按原显式选择重新发现，完整才原子提交新日清单；已提交则核对后复用。日切不替换工作区根，不承诺跨进程共写下的整树事务。

Turn preparation、必要查询以及受控进程结束后进行 reconcile。execution 经窄内部接口取得真实当天 cwd 和输出位置，默认每个 Job 独立目录；文件即时存在，collect 只读取输出。停止或取消不回滚已写文件，详见 [Execution 与 Job](execution.md)。

执行源码由 Execution 按解释器编码，Workspace 的执行准备接口接收明确 bytes 并原子写入 Job 工件，不判断语言或输出编码。原始源码资源不被改写；stdout/stderr 日志由公共进程采集器统一保存为 UTF-8，运行中的已有日志也可通过 Workspace 读取。

活动 Turn 从准备到全部收尾持有同一日 lease；跨午夜 Job 仍使用旧日根。下一根请求前，Archive 协调各 owner 归档 Session、Workspace 和 active Trash，再建立新日。Home overlay 与持久 Memory 不随 Workspace 归档。

Workspace 段接收刷新意图，在 prepare 中读取 owner 已提交的最新快照，在 install 中替换本轮投影。Action、SDK、Endpoint 和 execution 不再各自传递整份快照；事件适配进入同一 Context 批次。Context 压力只收缩模型投影，不移动或删除文件。

正式写入的成功结果提供实际写入引用，与前后 manifest 差异共同形成同一变更投影；文件大小和时间戳相同也不能抹去已提交写入。Observation 与待发布环境事件共用此事实，合并待发布变化时保留写入引用；这些关联只存在于当前发布批次，不增加内容哈希、存储版本或操作日志。外部监听仍通过 reconcile 识别变化。

WorkspaceRuntime 绑定当前世代的 owner 发布端和可选文件监听。environment 的单一 watchfiles 后端只交付变化线索；owner 按现有规则过滤内部索引、Trash、原子写临时文件和 ignore_dirs，完成 reconcile 后发布领域变化。监听建立后先执行基线扫描，自身写入的原生回声若没有新 manifest 事实就不重复发布。外部重命名按旧路径消失与新路径出现处理，不猜测身份或迁移人工元数据。

`workspace.watch` 配置默认启用，支持关闭与合并窗口，沿普通配置候选/reload 路径生效。只监听当前 Workspace；Home、Memory、Session、Archive 和配置文件没有热监听。日切前停止并等待旧监听回调，归档及新根准备完成后再绑定。暂停监听不撤销正式操作的 owner 发布端；世代关闭才释放它。

## 失败与观察

链接不存在、范围无效、编辑歧义、覆盖冲突或模型输出无效属于可修正局部结果。根不可用、索引/Trash 损坏和持久提交失败停在 Workspace 边界，经所属 runtime_bridge 转换，不伪装成参数反馈。Runtime payload 只保留 module/kind、错误类型和已提交引用等有限事实，不包含原始异常、绝对路径、traceback 或正文。

短 owner 操作开始后必须 join，再传播取消；长模型/进程工作使用各自执行生命周期。已提交文件与后续索引失败、取消或观察失败分别表达。

WorkspaceContractError 可以携带 owner 明确整理的短 feedback；Action 和 Endpoint 使用该反馈，否则沿用通用请求错误。诊断 message 不自动成为模型叙事，原始 IO 异常仍由 Workspace bridge 处理。

Engine 在同一提交锁内形成 WorkspaceChange，锁外分别投影为业务事件和 Observation。`workspace.changed` 业务事件区分同步 Action 产物（`workspace.action`）、SDK/后台 owner 写入（`workspace.owner`）与外部监听（`workspace.fswatch`）。来源由实际写入调用确定，不由文件路径或共享服务实例推断。三者都刷新 Working；只有已由同步回执说明的写入省去 Trace 回声。变化按来源合并，携带日期、操作、数量和有界引用/摘要；Observation 不因 Trace 静默而取消。无活动订阅时下一 Turn 从现态开始。

普通文件通知可在 Inbox 合并，不占用输入、回复或 Job 终态预留；被捕获的批次不变。它刷新状态但不强迫已完成回答再运行一轮模型。原生监听失败停止该来源，SDK/Observation 报告有限诊断，相关 EVENT 等待收到来源不可用反馈；正式操作和显式扫描继续。重新激活使用 reload/restart，不设置自动恢复循环。owner 扫描/存储失败保留 owner 归属，通过插件事件适配进入合法 Turn bridge，不伪称成功刷新或普通监听降级。

## 验证

owner 测试覆盖创建/覆盖、编辑全或无、目录移动/恢复冲突、损坏存储、扫描覆盖、正则超时、分页和局部生成。跨模块测试验证 Endpoint 共用服务、Context 压力不删除文件、真实进程跨午夜取消后才归档，以及旧日服务失效。旧 CAS、mirror、压力删除和 Trash 恢复状态机不作为保留契约。
