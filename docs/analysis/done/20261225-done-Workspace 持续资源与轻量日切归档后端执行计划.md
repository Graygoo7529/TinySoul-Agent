# Workspace 持续资源与轻量日切归档后端执行计划

- 日期：2026-12-25；状态：`done`。后端实施与本地验收见[实施核对](#9-实施核对)；不表示已部署或已迁移用户项目。
- 代码基线：`8d12efd9`，计划基线：`4fa4ef49`。接续[已完成的时区、PIN、项目与多模态计划](20261225-done-应用时区、工作区PIN与项目资源及多模态图片后端执行计划.md#实施核对)。[前端对接计划](20261225-done-应用时区、工作区PIN与项目资源及多模态图片前端执行计划.md)独立实施。
- 范围：后端、配置及资产、测试、设计与 Endpoint 文档。已实现 v7 清单与 v2 日切 journal；现行语义见 [Workspace](../../design/workspace.md)、[Reflection](../../design/reflection.md)、[Endpoint](../../endpoint/workspace.md)。
- 依据：[协作规约](../../../AGENTS.md)、[Agent](../../design/agent.md)、[引用](../../design/references.md)、[Session](../../design/session.md)、[Context](../../design/context.md)、[运行时输入](../../endpoint/runtime.md)、[历史检查](../../endpoint/inspection.md)。

## 1. 要解决的问题与决策

**日切只收走今天用完的东西。** 固定的文件和目录原地继续使用；普通文件进入当日归档。归档记得哪些资料当时在场，不假装保存了每份资料的旧正文。会话中的附图仍能按交互日期打开。

| 决策 | 目标与理由 | 状态 |
| --- | --- | --- |
| D1 持续保留 | 只实施 A。C 是用现有写入能力产出一份独立普通文件的用法，不是第二种存储模式；二者的底层复杂度相同。 | `done` |
| D2 历史与现状 | 冻结旧日清单，区分有正文与仅有记录。Memory Reflection 可显式读当前同路径以补充现状，不能把它当作旧日证据。 | `done` |
| D3 删除复制额度 | 取消 `max_pinned_bytes`、分组选择与跳过，不再根据文件长大决定是否保留。发现、文本、图片、语境预算不变。 | `done` |
| D4 输入文件 | `workspace:inputs/` 是由 Workspace 管理的日级输入目录。上传可直接复用，选择普通图才准备独立内容；不按文件名或 Session 回扫决定归档。采用活动日日期前缀，不依赖尚未分配的 Turn 编号。 | `done` |

### 1.1 改动前的证据与对应实现

- 旧实现移动整个根、逐件 `copy2` 并重建 `next-workspace`，重试可删除暂存。不能直接把复制改成移动，否则重试可能删除唯一副本。已由 [WorkspaceRollover](../../../tinysoul/plugins/workspace/storage/rollover.py#L42) 取代。
- 旧协调器以活动根消失判断完成并传入 `carry_forward_from`，同日还会重复初始化。已改为[按冻结清单分步恢复](../../../tinysoul/plugins/archive/transition/coordinator.py#L451)。
- 直接关联上限 64，旧实现未报告省略项或失效项。现由[项目解析](../../../tinysoul/plugins/workspace/storage/projects.py#L146)和[派生 PIN](../../../tinysoul/plugins/workspace/storage/reconcile.py#L33)分别解释。
- 已在[旧日视图](../../../tinysoul/plugins/workspace/engine.py#L164)及[归档段](../../../tinysoul/plugins/workspace/projection.py#L202)区分旧日可读文件与仅有记录的文件，避免误报 I/O 故障或两段重复展开。
- 原上传文件和发送副本分别落盘，现[复用受管输入](../../../tinysoul/plugins/workspace/engine.py#L720)。[排队恢复](../../../tinysoul/agent/dispatch/scheduler.py#L558)须在分配 Turn 前从来源日读取，此时尚无完成的 Session 记录。
- 讨论中在临时目录对**现状**做过的复现：不变文件两次日切后三份；固定 `inputs/` 同时固定上传与发送副本；项目 65 个实际目标仅前 64 个固定且无诊断；项目超额但父目录另被选中时，项目文件仍结转、关联文件却未结转。上述是动机，不是本计划通过的证据。

### 1.2 使用示例与非目标

| 12 月 25 日的操作 | 26 日工作台 | 25 日归档 |
| --- | --- | --- |
| `projects/app.project.md` 链接 `notes/plan.md`、`assets/` | 项目、笔记、目录及其后代仍在原处 | 当日清单、关联与类型等元数据；无这些文件的正文 |
| 同目录 `notes/scratch.md` 未固定 | 不在 | 原文件，可读 |
| 用 `workspace.create` / `compose` 写 `reports/2026-12-25.md`，不被任何固定来源覆盖 | 不在 | 当日日末的报告全文，可读 |
| 把固定的 `assets/ui.png` 发入对话 | 原图可继续编辑 | 工作图仅有记录；该次输入图有独立内容 |
| 26 日解除 `plan.md` 的最后一个固定来源 | 解除时不移动，仍可用 | 不补写 25 日；若 26 日日末仍未固定，只归入 26 日 |

“给我留一份阶段报告”是一次普通创作；“保留原样副本”需使用已有文件复制能力写到**未固定、未被项目引用**的独立路径，不能用 LLM 改写冒充逐字复制。不能放在固定目录下再用 `pin:false` 抵消继承。日切前仍可改、可删；只存日末结果，不承诺创建瞬间冻结或递归保存链接内容。无需 `snapshot`、`archive_now`、排除清单、目录特例或新按钮。

不建设第二套 Workspace、文件 UUID、历史版本库、跨日期内容去重、硬链接或文件系统快照。Archive 不替代备份；不自动改写 Markdown、不探测历史外部工程、不清理已有历史副本。只保留一个真实根和现有 `workspace:` 语法。固定不保证文件不会被用户、模型或宿主主动改动；保留发生在**实际日切**，不是午夜强制中断 Turn。

## 2. P1 资源规则与存储边界

状态：`done`。分类、编解码、只读解释与 P2–P4 共同交付。

### 2.1 Workspace 是唯一分类者

| 资源 | 活动行为 | 日切 | 历史读取 |
| --- | --- | --- | --- |
| 普通文件、普通空目录 | 现有读写和显式固定 | 移走 | 正文或目录 |
| 有效固定的文件、目录及其继承后代 | 路径不变，允许普通操作 | 原地保留 | 文件只有历史信息；目录仍按冻结清单导航 |
| 本身未固定、含固定后代的目录 | 仅为必要父路径，不能因此固定兄弟项 | 保留父目录；分开处理子项 | 目录按当日全部直接子项导航 |
| `jobs/`、`connections/` | 现有日级工作目录，不接受 PIN | 普通归档 | 按原契约读取 |
| `inputs/` | 日级输入文件，普通接口只读，专用输入操作写入 | 普通归档 | 可用历史 Blob；归档模型 Inspect 仍仅非文本元数据 |
| `.tinysoul`、实际 Manifest 与 Trash | 非资源，由各自存储逻辑管理 | 索引另写、Trash 单独移走 | 不作为 Workspace 资源暴露 |
| 项目外部根 | 仅显式 Execution / ACP cwd | 不动 | 旧日记录只表示当时线索 |

1. 复用 `WorkspaceRef`、`pinnable`、`derive_pins`。手动固定、项目自身、项目一跳关联、目录继承仍是正向来源；只移除手动来源，只有所有有效来源消失才变成普通项。目录后加入的资源同样继承；保留空固定目录。真实路径按平台身份处理，顶层保留名按组件判断，`inputs2` 不属于 `inputs`。
2. 以**日末完整扫描**为准。显式项随正式 move 迁移，Trash 保存原显式子集，同日 restore 无额度重算有效来源，外部改名不猜身份。移动项目或其关联文件不重写 Markdown；派生关系按现有链接重算。完整扫描才清理消失目标；扫描不完整不提交、不开始处置。
3. `workspace.pin` 的 1–32 个无片段已有引用、整批校验、`pinned=false` 仅解除手动选择不变。删除额度失败分支，不删除 `create/compose` 已写入但固定失败的真实回执（例如不支持固定的日级路径）；区分 `pin_applied` 与最终有效 `pinned`。IO/索引提交失败继续保留 `committed_refs`。
4. 删除 `pinned_bytes`、复制分组、`WorkspacePinQuotaError`、`quota_exceeded` 对应专用处理、提示、跳过事件与新索引中的 `carried_from/skipped_pins`。移除 `WorkspaceSettings`、严格解析白名单、标准/开发配置、Infra descriptor 和相应设置台账中的 `workspace.max_pinned_bytes`。不把它重命名成另一个限额。保留 `max_files`、所有读取/写入/模型预算；超出扫描上限时停止并给出可操作诊断，不抽样归档或自动删除。

### 2.2 清单 v7 与读取投影

- `WorkspaceManifestStore` 严格按版本解码。v7 持久顶层为 `schema_version, day, resources, explicit_pins`；资源保留现有定位、分类、大小、时间、固定来源和项目信息。持久决定仅为显式选择与磁盘文件；项目诊断及有效固定是本次扫描结果。归档直接冻结这份日末清单，**不按剩余文件重扫旧日**，不重新解释历史项目。
- `WorkspaceArchiveView` 对旧日文件统一解释：v5/v6 都承诺旧日内容；v7 中有效固定的文件只留记录，其余承诺内容。目录统一走清单，无文件正文。仅在 owner 内做一次判定，既不 `exists()` 推断归档政策，也不额外持久化一份可与 `pin_sources` 冲突的布尔值。新旧清单、Trash 记录和项目嵌套字段分别校验，不能用新 `pinnable` 拒读历史合法记录。
- **Endpoint 展示字段不是第二份存储格式**。由 owner 在已有 Manifest/记录响应投影中提供下列信息，Agent/Endpoint 不自行根据路径推导。活动 GET 与写操作返回的 `record/records/manifest.resources` 使用同一投影；旧归档保持原版本、原语义。不要将展示字段回写冻结清单。

| 目标字段 | 出现范围 | 精确定义 |
| --- | --- | --- |
| `can_pin: boolean` | v7 活动记录（含目录） | 此处是否接受手动固定操作；与是否已被项目固定无关 |
| `read_only: boolean` | v7 活动记录（含目录） | 普通资源操作不可改写；输入目录及其内容为 true。所有归档只读，不依赖此字段 |
| `body_status: "stored" \| "not_archived"` | v7 归档**文件** | 承诺有冻结内容 / 日末持续保留、故意未保存。非实时健康检查；v5/v6 文件按旧完整归档处理 |
| `project.unresolved_refs: string[]`、`project.omitted_count: number` | v7 项目记录 | 未解析到可固定资源的直接目标子集、超过上限未纳入的去重目标数；详见 P5 |

示例（仅列关键字段，不能作为完整落盘 JSON）：

```json
{
  "schema_version": 7,
  "day": "2026-12-25",
  "resources": [
    {"ref":"workspace:notes/plan.md","kind":"text","pinned":true,"body_status":"not_archived"},
    {"ref":"workspace:notes/scratch.md","kind":"text","pinned":false,"body_status":"stored"},
    {"ref":"workspace:inputs/example.png","kind":"image","pinned":false,"body_status":"stored"}
  ]
}
```

## 3. P2 原地日切与中断恢复

状态：`done`。保持 [Agent 日协调](../../../tinysoul/agent/lifecycle/day.py)、[Archive 生命周期协议](../../../tinysoul/plugins/archive/transition/contracts.py)、[journal](../../../tinysoul/plugins/archive/transition/journal.py) 的职责分界。

### 3.1 冻结一次，按清单移动

```mermaid
flowchart TD
    A["旧日 Turn 收尾、停止并等待来源、取得排他日权限"] --> B["检查布局与旧日，建立 pending 和 v2 journal"]
    B --> C["Workspace 完整扫描，冻结日末清单"]
    C --> D["Session 连同活动 Memory 归档"]
    D --> E["Workspace 归档 Trash 和普通子树，固定项不动"]
    E --> F["验证两侧，原子提交新活动日索引"]
    F --> G["各 owner 核对同日，发布归档，更新日绑定"]
    G --> H["恢复来源；按既有策略清理到期 Trash"]
```

1. 沿用根工作准入、generation/day lease、旧 Turn 必要收尾、Job 回收、watcher pause/join、`JoinedOperations` 和 Archive 写锁。无 LLM、无 Reflection 前置条件。相同日不发生迁移；跳过多日只关闭真实活动日；时钟倒退维持拒绝。先恢复 pending，再做普通日期认领，禁止对部分迁移后的根先跑常规 reconcile。
2. Archive 核对参与根互不重叠、归档与需移动来源在同卷、目标唯一、路径无跳转，保存 `operation_id/from_day/to_day/archive_name` 等。复用 `transition.json`，v2 加入 `workspace_prepared`，严格按 `workspace_prepared → session_archived → workspace_archived → active_initialized` 前缀推进；继续沿用现有 catalog 与最终目录发布顺序。验证来源绑定，跨卷不退化成复制后删除。
3. Workspace 在 owner 锁内完整发现并刷新项目正文（冻结边界不能只信相同大小和 mtime 的缓存），原子写 `pending/workspace/.tinysoul/workspace_manifest.json`。这份旧日 v7 清单**就是处置计划**，不是第二张日志。清单与 journal 校验通过才记 prepared，之前不移动任何参与者。重启遇清单已写而步骤未记，核对身份后复用；损坏、缺失或冲突不自行覆盖。
4. 复用 Session/Memory 的现有归档与校验；Workspace 单独处置配置的 Trash。不存在的源 Trash 创建空归档 Trash；已移走的 Trash 不再重建来源。Archive 不读 Workspace 私有字段、不计算 PIN，也不再以“活动根消失”证明完成。调整 `WorkspaceDailyLifecycle` 和测试替身，让 owner 分别承担准备、移动和按已冻结来源换日，去掉 `carry_forward_from` 与 `next-workspace` 重建。
5. 从冻结清单计算保留集合 `K = 有效固定记录 ∪ 其全部必要祖先`；选择所有不在 K 且父节点在 K 或为根的记录，按规范相对路径排序。这些是**互不嵌套的最大移动单元**，纯普通目录整棵移动，混合目录只创建必要目标父目录。根、K、内部目录不是移动单元；没有 PIN 时也不替换根。目录是否固定由有效来源决定，不能把祖先加入显式 PIN。只在同卷移动，不复制、不覆盖目标；不能以会覆盖既有文件的裸 `os.replace` 代替冲突处理。
6. 忽略目录及非索引项不是删除清单。未索引项随其实际父树处置：父树整体移动时原样随行，父路径原地保留时不单独搬运；不沿 symlink/junction 访问目标或将其暴露为资源。不能因遍历未发现、变更忽略规则或路径别名误搬已固定内容；发现与冻结记录冲突、必要祖先不可验证、内部存储落在待移动单元、活动配置与 pending 布局不一致时保留现场失败。禁止 `ignore_dirs` 隐藏受管 `inputs`。补充 Windows 大小写、空目录、根直属文件、混合子树与重定向用例。
7. 核对所有承诺归档的文件在目标侧、保留资源在原地、移动单元已离开活动侧，再记 `workspace_archived`。用冻结的显式选择与真实保留树生成新日候选，**校验完整再单次原子提交**，不先公开空索引或对旧活动索引做清悬空。保留根路径与固定文件实体，不承诺父目录时间戳不变。Session、Memory 与 Workspace 新日一致才记 `active_initialized`；仍需重获 SDK 日级服务。
8. 复用现有 `catalog.record`、pending 终态重命名及幂等校验；只在发布成功后返回合法 `ArchiveProjection`、清理到期 Trash、恢复活动来源。清理失败只诊断。新旧 side effect 只发布已提交语义，避免将固定资源伪造为删后重建或注入模型 Trace。失败未完成时禁止向旧服务或 watcher 放行半切换根，专项核对 `AgentDayCoordinator.preflight` 的 `finally` 恢复条件。

### 3.2 恢复矩阵

对**每个冻结移动单元**检查两侧，目录以单元根判定，不对必要父目录使用此矩阵：

| 活动侧 | 本次 pending 目标侧 | 行为 |
| --- | --- | --- |
| 有 | 无 | 校验类型、路径与边界，移动 |
| 无 | 有 | 核对目标，已完成，不重复移动 |
| 有 | 有 | 冲突，停止，不覆盖、不采取“较新者胜出” |
| 无 | 无 | 缺失，停止，保留 journal 和诊断 |

- 断点覆盖：journal 首写、冻结提交前后、Session 移走未记步、Trash 移动、普通树移动一半、所有单元移动但步骤未记、新索引已发布未记步、catalog 已写但最终 rename 失败、恢复后实际日期再次前进。**用新进程或新实例读盘恢复**，同时覆盖同进程重入。
- `from_day` 活动清单 + 冻结清单表示按步骤继续；已是 `to_day` 仅在步骤及保留树吻合时复用，不再搬新日文件。两侧类型不符、错误日期、重复 pending、无 journal 却有参与数据、未知步骤均失败；不因异常递归清除未知目录。外部进程可共写，owner 锁不等于跨进程快照；不引入内容 CAS 或逐文件写前复验。
- 单元同卷移动、单清单原子替换、journal 可恢复不等于整树断电事务。取消 join 已启动短操作；存储/不变量失败经原 Workspace → Archive → Runtime 边界，补齐不完整发现等具体异常映射，不吞错、不把半成品当可用归档。

### 3.3 设计验证（不是功能验收）

在本轮临时目录用现有 `derive_pins` 与上述 K 规则做了独立实验，不调用尚未实现的日切协议：

- 固定树含 5 个目录、7 个文件，含空目录、嵌套目录与根直属项。穷举 **4,096** 种显式选择，逐节点独立判断“自身、祖先或后代被选中”。每个应保留节点都留在原处，每个应移动节点都恰被一个移动单元覆盖。
- 固定 `notes/plan.md`、`assets/` 与 `empty/` 时，移动单元为 `notes/sub`、`notes/tmp.md`、`out`、`readme.md`。在移动 0–4 个单元后分别中断模拟、重新执行两遍；5 个断点均保持保留项文件系统身份、每个文件单份且内容正确。
- 这只验证了分树与同卷重入的可行性。真实 journal、崩溃重启、项目派生、外部共写、跨卷和旧版迁移仍须 P7 独立覆盖。

## 4. P3 让 Memory Reflection 读对资料

状态：`done`。复用 [Memory 目标绑定](../../../tinysoul/plugins/reflection/memory/task.py#L156)、[Workspace Profile 装配](../../../tinysoul/plugins/workspace/plugin.py#L198) 和 [Inspect 披露页](../../../tinysoul/kernel/retrieval/disclosure.py#L183)。**两个入口各回答一个问题，无隐式跳转。**

| 想知道什么 | 从哪里读 | 允许得出的结论 |
| --- | --- | --- |
| 当天讨论、执行和决定了什么 | 目标日 Session、活动 Memory、真实输出与有来源的记录；必要时 `core.context.search/inspect` | 只引用当时实际记录；读取回忆不代表存了完整正文 |
| 日末目录及文件当时是否存在 | `core.context.inspect` 读取已绑定 `workspace_archive:<day>[/path]` | 当时目录、资源元数据、项目及固定事实 |
| 当时的原文 | 同一入口读取确有快照的文本；续页只交该动作的 `continuation` | 仅已保存范围；旧 v6 即使固定也照读原文 |
| 现在项目进展如何 | `workspace.inspect` 显式读取 `workspace:<path>`；不确定位置时 `workspace.search` | 执行日同路径的现状，不保证同一身份、相同版本或仍存在 |

沿用 `MemoryReflectionTask.eligible`：存在目标日 Session 事实、活动 Memory 内容或已有 daily 才进入整理，不因工作台有 PIN 就产生新的整理任务。历史 Session 中的 `workspace:` 是**当时出现的引用**；`session:turn/…#resource/N` 是出现位置。保留原 `target_ref`、`source_day`、locator 与反链身份，不改写原文。需要核对原日文件时，从绑定的 `workspace_archive:<day>` 导航或使用该日的完整入口；对话中出现过文件名不等于保存过正文。把“原日查归档、现状查工作台”合并进现有 Memory 来源提示，不让模型在每个引用上重复学习日期规则。

### 4.1 具体交互预览

示例：26 日整理 25 日。25 日对话明确“决定采用 A”；26 日用户改了笔记，写成 B。

```text
core.context.inspect({"ref":"workspace_archive:2026-12-25/notes/plan.md"})

workspace_archive:2026-12-25/notes/plan.md · Markdown
Kept in the workspace; no text snapshot for this day.
For current content only: workspace.inspect → workspace:notes/plan.md
```

若只需整理 25 日决定，到此转查 25 日 Session，无须打开现状。若还需了解后续变化，可**直接**读当前入口，不要求先读历史卡：

```text
workspace.inspect({"ref":"workspace:notes/plan.md"})

workspace:notes/plan.md
…已改用 B…
```

25 日 daily 可写“当日确认 A”，不能只凭现状写“25 日已改用 B”。无目标日证据则省略该结论或明确未知；需要描述后续变化时分开标明观察日。不能用当前同名文件、mtime、文件大小或后来取消固定时留下的正文补全缺失版本。这里约束证据来源与呈现，不声称代码能验证模型生成的每个历史结论。

### 4.2 读取与投影规则

1. 目标日是当前日时沿用已完成 Session 与活动 Memory 视图，直接可用 `workspace:`；仅有 daily、未绑定归档或访问错误日期时不制造历史段。历史日保留原有 Working 与只读 `workspace_archive` 两段，后者优先展示**有正文的入口**，纯持续子树只作有界计数和根入口。显式展开目录仍列当日真实孩子，标识仅有记录的项；不在两个段中重复展开长期项目清单。
2. 对仅有记录的文件，`WorkspaceArchiveView.inspect` 在任何物理读盘前生成成功的 `view="metadata"` 页，含 `source_day`、`body_status="not_archived"`、原始历史引用和有限线索。`workspace:` 仅是基于相对路径的**现状候选**，不查询活动根、不保证存在、不制造历史引用边。有效历史文本片段只说明对应正文不可用，不伪造行号、覆盖或高亮；指向当前文件时去掉旧片段。目录非法片段、非法选择、无效续页保持原有错误分类。
3. 使用 `DisclosurePage` / `InspectPage` 的实际可见 `title`、`items` 和精简回忆共同表达“未存正文”，不能只往 metadata 塞字段；回忆仍保留日期引用与 `metadata` 语义，不能伪装读过正文。提示计入现有预算；不新增模型协议字段、工具或常驻长说明。固定文案归 `prompts/plugins/workspace.py`；来源引导归 `prompts/plugins/reflection.py`，不向 User / Home 注入历史说明。
4. 当前文件已删除、改名或同名重建：当前 Inspect 按现态成功或局部失败；不自动找“最相似”目标。需要时独立检索，不能自动合并身份。活动图片可按原视觉机制查看；历史图片有 Blob 也不等于 `core.context.inspect` 会重新展示像素。保留原生工具回放、阅读保护、同动作书签、压缩和按日 backlinks。现状候选不能被当作已查看的引用或跨日证据。
5. SDK 和 HTTP 文本、`full=true`、Blob、Range、图片恢复统一经归档 owner 的正文准入，不只挡一个路由。历史文件仅有记录时短路为类型化 `WorkspaceContractError` 子类，映射 **409 `workspace.content_not_archived`**；不存在的记录是 **404 `workspace.not_found`**，实际承诺的文件丢失仍是存储故障。先查历史清单再打开流，不返回空正文、错误的 200/206、跳转或当前文件。`/v2/resources/resolve` 仍只定位 `ref + day`，其 `read` 不保证正文存在，不为解析额外读盘。

## 5. P4 输入图片只保存必要的内容

状态：`done`。**按目录职责决定生命周期，按交互事实决定是否发送。** 不在归档算法里增加“被 Session 引用的 PIN 图片”分支。

### 5.1 为什么沿用 Workspace

- 与 `jobs/` 和 `connections/` 一样，`inputs/` 是现有根下的日级用途，不接受手动、项目或继承 PIN。文件仍可通过原 `workspace:`、模型 Inspect 与认证 Blob 读取。输入目录走 P2 普通整树归档，无需枚举对话、排队句柄、文件名前缀或引用计数。
- Session 只持有正式输入事实、引用和所属日，不接管 Blob；Agent 负责受理、排队与跨日衔接；Workspace 校验内容、保存和读取。另建 `session:attachment` 会连带改写受理前暂存、尚无 Turn 的排队请求、图片 loader、引用边及历史 API；无必要增加第二条路径。
- 与现状的明确差异：`POST /v2/workspace/inputs` 定位为**对话图片准备**，不再顺带产生可编辑、可固定的普通副本。想把图作为长期工作资料，仍使用普通 `PUT /v2/workspace/blob` 到自选非受管路径；随后可固定、链接或附入对话。无需“保存证据”开关。

### 5.2 两条来源，一条受理链

| 来源 | 准备 | 正式提交与日切 |
| --- | --- | --- |
| 本地选择、拖拽、粘贴 | 前端计划本地预览、发送时才 `POST /v2/workspace/inputs`。后端校验真实格式、像素、字节，以 `YYYYMMDD-<内容标识>.<实际扩展名>` 在当日 `inputs/` 原子保存或复用 | `snapshot_images` 验证匹配后直接复用同一文件，不再另写上传原件 |
| 已有普通文件（含固定图） | 不重复上传，只传所选活动日引用 | 受理时读一次当前内容、整组预检、按同一规则在 `inputs/` 保存独立输入。之后覆盖、移动或取消固定原图不改变该输入 |
| 已准备的日级输入 | 使用正式返回的 ref，不信文件名 | 同日内容相同可复用；重复引用仍按输入协议拒绝，返回正式顺序，不依赖客户端计算摘要 |
| 受理后排队跨日 | Handle 保留受理来源日和正式 refs | 从来源日归档校验并准备到实际 Turn 日，目标相同则复用，冲突或不可用只失败该请求。正式交互定位到实际 Turn 日 |

1. 复用 `stage_input_image`、`snapshot_images`、`image_info`、有界读取与单文件原子写入。将“规范目标 + 内容一致性 + 复用”收敛到一个 Workspace 内部实现。文件名只用于定位/显示，不判定是否发送。专用准备产生的目标重读校验实际类型、大小和内容身份；冲突不覆盖。旧普通上传作为来源时仍按内容准备独立目标。SDK/上传响应仍为原有类型和 `{record, manifest}`，`filename` 可作提示，不是持久身份。不要把大块字节写入 Session、Trace 回忆、日志或 Observation。
2. 在 Workspace 公共变更边界统一拒绝对 `inputs` 及子项的普通创建、覆盖、编辑、追加、批量写删、mkdir、移入移出、Trash/restore 与 PIN；专用准备复用内部提交点，不给调用者任意绕过参数。检查 Web/Resource/Compose 的实际写路径、路径大小写与目录操作。项目正文引用只作普通线索不获得 PIN，显式 `pins` 中的非法目标按项目头规则解释，不能覆盖日级约束。受信主机和直接执行仍可改盘，不承诺防篡改或跨进程锁。
3. 上传不是交互。先校验张数、引用与整组字节，再提交必要输入副本；格式或预算拒绝不产生半条消息或部分新发送副本。已单独上传的候选可能因取消、拒绝、断线留在当日目录并随日归档，不能声称已发送，也不能在其他请求可能复用时自动删除。磁盘故障沿用单文件原子性和部分提交诊断。不增加草稿数据库、后台 GC 或每日反复复制。
4. 防止**受理前**换日串图：创建、追加和回复命令顶层可选 `attachment_day: "YYYY-MM-DD"`，与 `attachments` 同批，仅有图可用（回复的图片仍在 `answer.attachments`）。前端从实际 Manifest 取日，不用设备日期；同一批必须同源日。通过 Endpoint → Agent 命令参数传到 `RootScheduler.snapshot_images`，在**同一个活动日 lease 内、读盘前**校验；不符返回 409 `turn.attachment_day_mismatch`、不启动、不提交。SDK 用 `CalendarDay`；旧调用省略沿用受理时活动日。只作命令前置条件，不进入 `QuestionAnswer` 的持久事实、模型提示或新服务。相同根命令重投先按已有 request 身份返回句柄，不重读今天的图。
5. 区分**已受理后**换日：不再用上述前置条件拒绝队列中的旧日请求。保留 `attachment_unavailable`、`turn.invalid_attachments`、问答约束、追加要求已有活动日和图片预算。`queued_request.day` 是来源日；已安装 `attachment_locators` 是正式读图依据。不同日因真实 Turn 需要准备的一份副本与对所有固定文件每天复制不同。

## 6. P5 项目诊断、语境与开销

状态：`done`。与持续资源直接相关的改进已完成，其余单列。

- **关联诊断**：沿用 CommonMark 与 YAML，去片段、去自身、按首次出现去重后保留前 64 个合格直接目标，额外计数 `omitted_count`；`unresolved_refs` 仅取 `linked_refs` 中本次完整清单未命中的项，最长 64。文件新增/删除、移动、恢复时即使项目正文缓存命中也重算存在性。目标缺失不授予 PIN；同路径重新出现则按链接重新派生，不冒充身份追踪。坏头及过长文档沿用既有诊断，不把断链或截断写进使 `resolve_working_directory` 失败的 `project.diagnostic`。不回写 Markdown 或沿普通文档继续递归。
- **有界可见性**：Working 优先项目与必要入口，大量继承后代不因固定提权到逐项常驻；目录摘要和 `workspace.inspect` 仍能到达全量。异常时才显示“有 2 个未解析链接 / 另 1 个未纳入”等短线索，具体列表由详情承载。保留当前页面预算、折叠统计、`workspace:` 根分页和地址解释，不新增热度数据库或自动聚焦动作。
- **去重工作**：先记录空、数百、接近 `max_files` 三种规模同日 work 与换日的完整扫描次数、耗时、移动单元数及复制字节；去掉同一 `ensure_active_day` 同日分支重复初始化。保留 Turn 准备、进程结束、切换前必要完整扫描、外部共写与 watcher 故障后的正式发现；不跨操作缓存不可靠快照。验收以内容、调用边界及无重复复制为主，不用机器相关毫秒阈值卡测试。
- **后续独立评估，非本轮完成条件**：到期 Trash 重复遍历的成本，按真实长历史测量后再决定是否优化；本轮只回归已有到期/禁用/失败行为，不引入清理游标。暂不实现按变化存档、全局摘要索引、自动断链修复、跨日文件跟踪及手动历史清理。

## 7. P6 迁移、风险与对接

状态：`done`。读写端及迁移前置检查一并交付。真实用户数据未被本次验证触碰。

### 7.1 已有项目升级

1. 停止旧实例前让正在执行的 Turn 正常结束，确认旧版没有未完成日切。离线备份配置、`runtime/` 和 `archive/`，记录实际根位置，不重置 Home 或清空旧根。新版本读已完成的 v1 journal；若检测到**未完成的 v1 pending**，在任何 v7 写入或移动前停止并提示用原版及原配置恢复后再升级。不能把 v1 暂存当 v2 计划，也不为正常路径永久保留旧复制执行器。
2. 检查旧活动 `inputs/`、指向它的显式/项目 PIN、含项目文档的占用、可恢复 Trash 及 `ignore_dirs`。有持续使用或可编辑的资料时，用旧版将其**另存**到普通路径、更新项目链接并解除原关联；目录中误放的 `.project.md` 需迁至普通路径，保留旧交互图片原件；必要时先恢复待处理 Trash。冲突不静默降级：升级预检按旧版规则识别有效/声明的固定来源及不兼容用途，给出有限 ref 和修复指引，在修改旧索引前停止。普通旧上传及 `sent-*` 继续按原 ref 可读、当日归档，不能按名称删除、改名或追认成新发送事实。
3. 删除已存在配置里的 `workspace.max_pinned_bytes`，同步配置资产、Catalog 及 Skill 差异。严格未知键校验保留，不暗中重写用户配置。更新应用级时区等沿用[已有迁移](../../endpoint/configuration.md#应用日历结转及图片)，不整体覆盖用户 Home。
4. v5/v6 活动根经完整发现、冲突检查后才升 v7，保留既有合法显式选择、实际在盘文件和有效 Trash；不补拷历史 `skipped_pins`，已跳过项按原来源日回看。旧归档及旧 Trash 可读，不重写、不重新派生、不探测旧项目根。新增 `inputs` 禁写规则也不能使旧记录的解析器拒读。对旧自定义存储布局无法安全处理时，在修改前明确拒绝，不猜路径。
5. 先在备份副本演练活动 v6、旧归档、恢复和跨日，再使用真实项目。v7 写入后不可直接用旧版打开；回退需停机恢复成套备份和对应版本，先另存升级后新产生的资料。已省略的日末正文无法从当前文件还原；不承诺旧归档自动瘦身。

### 7.2 文件与职责预览

下表为审查范围，不要求为了凑清单改动每个文件。保持单一 Workspace 组装门面，若分树逻辑明显挤占发现职责，可在 `storage/` 单独放一个有真实调用者的日切实现，不新建归档服务或日志。

| 范围（相对仓库根） | 工作项 |
| --- | --- |
| `tinysoul/plugins/workspace/storage/{manifest,projects,reconcile,mutations,trash}.py` | 版本化解码、PIN 分类与诊断、冻结及分树、受管输入、旧 Trash |
| `tinysoul/plugins/workspace/{engine,services,config,errors,projection,observation}.py`、`inspection/reader.py`、`actions/operations.py` | owner 生命周期、归档准入、准备图片、读写约束、去额度、模型投影和变化事实 |
| `tinysoul/plugins/archive/transition/{contracts,coordinator,journal}.py`、`tinysoul/agent/lifecycle/day.py` | 新协作协议、校验、步骤重入、来源恢复、去重复初始化；核对 `archive/catalog.py` |
| `tinysoul/plugins/reflection/memory/{task,context}.py`、`tinysoul/plugins/workspace/plugin.py`、`tinysoul/plugins/session/views/{interaction,navigation}.py` | 核对来源、当前读取权限、输入定位和反链。已有装配足够则只补协作测试 |
| `tinysoul/agent/{requests,commands,sdk,services}.py`、`dispatch/scheduler.py`、`errors.py` | 受理前日期条件、已受理跨日恢复、同日同内容复用、读取投影 |
| `tinysoul/gateway/endpoint/engine/{workspace,runtime,contracts}.py`、`http/{app,routes/turns,schemas/turns,routes/workspace}.py` | GET/写入一致的投影、输入命令、异常映射和流开始前失败 |
| `tinysoul/infra/config/catalog/context.toml`、`tinysoul/assets/{standard,development}/configs/workspace.toml` | 移除复制限额、校验正式模板与 descriptor |
| `tinysoul/prompts/plugins/{workspace,reflection}.py`、`tinysoul/assets/common/configs/action/catalog/workspace/`、`tinysoul/assets/common/home/skills_domain/workspace/DOMAIN.md` | 固定文案与可配置语义分别维护；核查 Home 中“当日文件”说明，无新模型行动 |
| `docs/design/{workspace,reflection,references,agent,session,context}.md`、`AGENTS.md` 资源与目录段 | 实施时同步真实生命周期、原日身份、输入和恢复边界；规范中的概括不写版本迁移史 |
| `docs/endpoint/{workspace,inspection,runtime,configuration}.md`、`docs/endpoint/contracts/` | v5/v6/v7 样例、展示字段、409/404、Blob/Range、日期前置条件和升级说明；同步示例、校验与前端计划 |

## 8. P7 验证矩阵与交付

状态：`done`。以下是验收矩阵，实测结果与范围见第九节。重点断言文件实体、实际送入请求的内容、错误类型和状态边界，不锁定可编辑文案。

| 验收位置 | 必须验证的结果 |
| --- | --- |
| `tests/plugins/workspace/storage/test_manifest.py`、`test_mutations.py` | v5/v6/v7、旧 Trash、损坏拒绝、迁移冲突零改写；目录继承/新增、空目录、手动与多个项目重叠、移动/恢复/最后解除、未完整发现、64/65、删除再出现、无关根仍可用 |
| `tests/plugins/workspace/test_workspace_engine.py`、`test_projection.py`、`test_workspace_observation.py` | 固定大文件不再受复制额度影响；写后固定失败回执；受管输入所有普通写路径被拒绝；仅有记录不尝试开文件；Working 与归档段预算、目录计数、无超额事件 |
| `tests/plugins/archive/test_engine.py` | 无 PIN / 全 PIN / 混合多层 / 重叠目录 / 忽略项 / 空目录 / 跨卷 / 目标冲突 / v1 pending / 多日跳转；逐个断点重启恢复、唯一副本无损、活动根与固定文件实体稳定、普通文件只在旧日、Session/Memory/Trash 完整 |
| `tests/agent/lifecycle/{test_calendar,test_workspace_sources}.py` | 跨午夜 Job、日 lease 失效、watcher 停启与失败、图片原件后改、同日复用、先受理后跨日、受理前日期不符、缺图只影响该请求、用户新轮/追加/问答和混合工具回放 |
| `tests/agent/test_reflection.py`、`tests/plugins/reflection/test_turn_boundaries.py` | 真实 profile + 脚本模型：旧日决定 A、现文 B。历史元数据页、下一模型请求及折叠回忆都不含 B 正文，显式当前 Inspect 后才看到 B；历史有正文可翻页，旧固定 v6 可读，改名/同名重建/错误日/仅 daily 不混淆 |
| `tests/gateway/endpoint/{test_contracts,test_endpoint_api}.py`、`tests/gateway/project/test_initializer.py` | 真 HTTP 的清单与响应、409/404/存储失败、旧日文件/Range、解析定位、输入预检/复用/附件 locator、旧配置拒绝与新模板可启动；旧问答示例仍可读 |

### 8.1 可重做的实物验收

1. 用临时项目准备一个持续目录、一份跨目录项目引用、一张既固定又发送的图和一份普通报告，记录实际路径、文件身份（平台支持时）和大小；用可控时钟连续 30 次日切。核对固定原件不换位、历史无对应正文，只有需要归档的普通报告与输入文件各按实际发生日存在。记录实际大小、扫描及移动次数，不以总目录大小不变为通过条件，索引和 Session 仍会增长。
2. 在同一个样例中改写固定笔记、移动目标制造断链、重新建立同名文件，再解除最后来源。旧日只见冻结元数据，当前 Inspect 读现状，解除当日归档真实正文，旧日不补写。用 HTTP 和 Memory Reflection 分别验证，不以磁盘检查代替用户侧读链。
3. 手工构造混合树日切半途退出、移动冲突及错误配置的副本；重启验证不清空、不覆盖、不重复发布，冲突修复后能继续。禁止在真实用户项目进行破坏性演练。

### 8.2 执行顺序与门禁

- [x] P1 分类、旧格式和新投影；P2 恢复协议与原地分树；P3 历史阅读；P4 输入与受理；P5 诊断和语境。读写端、输入保护及迁移预检共同交付。
- [x] P6 验证旧项目副本升级与回退，核对设计、Endpoint、配置、资产及前端夹具清单。
- [x] P7 按下列命令验证，确认聚焦测试实际选中；补记实物验收、未验证平台与依赖、文件清单和建议提交文本。

```text
uv run --locked --extra dev python scripts/test.py --suite full tests/plugins/workspace tests/plugins/archive tests/plugins/reflection tests/agent/test_reflection.py tests/agent/lifecycle tests/gateway/endpoint tests/gateway/project
uv run --locked --extra dev python scripts/test.py
uv run --locked --extra dev python scripts/test.py --suite full
uv run --locked --extra dev ty check
git diff --check
```

- [x] 逐条核对实现、文档与证据后标 `done` 并移入 `docs/analysis/done/`，同步双向链接。前端由独立计划验收，后端门禁不能代替浏览器验证。

## 9. 实施核对

| 阶段 | 实施与实际验证 |
| --- | --- |
| P1 | [Manifest](../../../tinysoul/plugins/workspace/storage/manifest.py#L206) 区分存储与两类展示。旧 v6 只读固定正文、新旧活动索引、重叠来源、目录继承、移动/恢复、无效批次与旧配置拒绝均有回归。复制预算、暂存重建及跳过事件已移除，旧字段只用于历史解码和原版本输出。 |
| P2 | 新增单个 `storage/rollover.py`，用日末清单确定最大移动单元，journal v2 校验步骤前缀与布局。覆盖[分树中断和重建 owner](../../../tests/plugins/archive/test_engine.py#L146)、各持久化步骤前后、跨卷模拟、同大小同时间项目改写、忽略后代、旧 pending 拒绝。配置激活失败后也检查原日是否可安全恢复监听。 |
| P3 | 脚本模型驱动真实 [Memory Reflection](../../../tests/agent/test_reflection.py#L271)：旧日 metadata 与回忆不含新正文，显式现状读取才收到 B；旧日普通报告仍可分页、反链不串日。[HTTP](../../../tests/agent/lifecycle/test_workspace_sources.py#L98) 验证仅有记录 409、未知记录 404、历史输入 Range 206 及原图一致。 |
| P4 | 活动日而非设备日作为名称前缀，同日相同图片复用；跨日先校验原日字节，再传递新日 ref。上传、纯图、追加、选择回复、受理前日期冲突、排队后覆盖原件、来源被篡改只失败本请求、普通写删拒绝和工具回放均已覆盖。没有把新前置条件写入 Session。 |
| P5 | 65 项、断链及重现、有效工程根、目录折叠与回忆均已验证。移除同日重复初始化；扫描从已解析的根按目录剪枝，不再为每个文件反复解析整个父链。没有为此放宽直接引用或重定向限制。 |
| P6 | 从 `4fa4ef49` 导出旧包在临时项目生成真实 v6 数据。旧键被拒绝；旧 `inputs/` 固定冲突时索引字节不变。用原版解除后升级 v7，项目、笔记留下，报告与旧上传、发送副本归档。将成套备份复制到另一临时根，原版重新打开并验证原固定选择。已同步[迁移说明](../../endpoint/configuration.md#workspace-持续保留升级)与前端计划。 |
| P7 | 聚焦 Full 303 通过；补充拒绝激活与篡改输入用例后最终 Fast 1530 通过、172 未选中；最终全仓 Full 1699 通过、3 未选中。`ty check`、变更 Python 的 Ruff F401/F821/F541、`git diff --check` 通过。 |

### 实物验证与边界

- Windows、本地临时项目，连续 30 次真实 owner 日切：项目、笔记、固定图片三项文件身份不变。旧日 Workspace 除索引外只存第一天的普通报告和实际发送的一份图片，固定正文归档为 0。不是“归档总占用为 0”。
- 独立子进程在移动首个文件后直接退出；重启拒绝更改发现布局及同名目标，确认两侧内容未覆盖，移开冲突后恢复发布，一份归档、无遗留 pending。另验证缺件、损坏步骤、缺 journal、模拟 junction 停止以及 Trash 清理关闭。未进行物理断电或真实异卷破坏实验。
- 同一主机单次采样，0 / 300 / 4900 个固定小文件；同日协调器完整发现 1 次，换日 3 次（认领、冻结、新日），普通资料目录整棵移动。优化逐项重复解析前后，4900 项同日约 14.0 → 0.60 秒，换日约 44.3 → 2.77 秒。样本仅比较本次实现内部优化前后，非跨平台保证，不作 CI 阈值。
- 未运行外部付费模型、公网、用户真实项目迁移或前端浏览器验收；模型测试验证消息、工具及来源边界，不证明每个模型都能正确撰写历史结论。Trash 全历史遍历优化仍是独立后续。

### 实际改动文件清单

除本计划的迁移和前端计划修订，下列路径相对仓库根。花括号表示同一目录下的实际文件。

- `AGENTS.md`
- `docs/design/{agent,context,memory,references,reflection,session,workspace}.md`
- `docs/endpoint/{configuration,inspection,runtime,workspace}.md`、`docs/endpoint/contracts/README.md`、`docs/endpoint/contracts/examples/question-reply.json`
- `tinysoul/agent/{commands,errors,requests,sdk,services}.py`、`tinysoul/agent/{composition/builder,dispatch/scheduler,lifecycle/day}.py`
- `tinysoul/assets/common/configs/action/catalog/workspace/actions/pin.toml`、`tinysoul/assets/common/home/skills_domain/workspace/DOMAIN.md`、`tinysoul/assets/{development,standard}/configs/workspace.toml`、`tinysoul/infra/config/catalog/context.toml`
- `tinysoul/gateway/endpoint/engine/{contracts,runtime,workspace}.py`、`tinysoul/gateway/endpoint/http/{app,routes/turns,schemas/turns}.py`
- `tinysoul/plugins/archive/{errors,runtime_bridge}.py`、`tinysoul/plugins/archive/transition/{contracts,coordinator,journal}.py`
- `tinysoul/plugins/workspace/{actions/operations,config,engine,errors,inspection/reader,observation,projection}.py`、`tinysoul/plugins/workspace/storage/{manifest,mutations,projects,reconcile,rollover}.py`
- `tinysoul/prompts/plugins/{reflection,workspace}.py`
- `tests/agent/{lifecycle/test_workspace_sources,test_reflection}.py`、`tests/gateway/endpoint/{test_contracts,test_endpoint_api}.py`
- `tests/plugins/archive/test_engine.py`、`tests/plugins/workspace/{storage/test_manifest,test_projection,test_workspace_engine}.py`

建议提交：`feat: retain pinned workspace files in place and archive dated conversation inputs`
