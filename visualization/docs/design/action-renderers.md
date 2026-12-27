# Action 渲染器覆盖矩阵（F4-B，计划 §9/§21.3）

本文档记录 `src/features/trace/` 的 ActionRenderer 注册与覆盖情况。Action ID 以当前 Action Catalog 的 canonical 名称为准（`tinysoul/assets/common/configs/action/catalog/*/actions/*.toml` 的 `name`，共 59 个），注册表是 `registry.ts` 的 `ACTION_FAMILY` 显式映射：精确 Action ID → 一个主结果族 → 通用结构视图兜底。无别名、无旧名兼容映射。

`registry.test.ts` 把下表 ID 全集作为快照断言：后端增删 Action 时，注册表、本矩阵与测试一起更新，不存在静默漂移。

## 结果族规则

- 一个 Action 只选一个主结果族；族之间复用共享组件（引用按钮、事实行、Search 卡片、有界文本），不为每个 Action 复制组件。
- 渲染器只处理呈现与导航，不执行后端动作；摘要行与展开内容全部来自该次调用真实记录的 payload/params，缺字段就少显示，不猜。
- 事件是过程详情的定向读取来源；正式状态以 owner 投影为准。失败、未执行、取消、结果未知按正式执行状态分别展示，不压平成"工具返回文本"。
- 未知 Action（例如更新后端的新动作）落入通用结构视图：保留可读 JSON（结果与调用参数），不吞掉结果。当前 Catalog 中没有任何已知 Action 以通用视图验收——全部 59 个 ID 都有明确族归属，见下表。

### 不虚构原则（全部渲染器共享）

1. 没有历史 before/after 就只显示操作与 locator，并注明"未记录变更前后"——打开链接看到的是 owner 当前内容，绝不查询当前文件冒充历史差异。
2. 无 result 的 Action 按执行态如实说明（未执行/已取消/结果未知/进行中），不伪造工具结果。
3. 高亮只用后端 matches 区间（Unicode 码点映射后切片）；无 matches/basis 时正常显示真实片段，不在前端补造语义命中。
4. source_score 与 evaluation.score 是两个分开的事实，永不合并成一个排行分数。
5. Search 卡片展示 Agent 实际返回的那一页；continuation 属于原 Turn/profile，不提供翻页按钮，Turn 结束不保留假可用游标。
6. 模型调用视图按 task_id/call_id/search_id(+step_index) 定向读取并在打开时固定 through 上界；缺失记录显示"未保留/已截断"，不从别的调用拼补；导出只含实际保留记录并附截断说明。
7. LLM 请求是 TinySoul provider-neutral 记录，不称"网络原始请求"；只展示实际记录的 reasoning summary，不声称能展开供应商内部推理。
8. Reflection 处理对象（home.review/diff、memory.write/write_daily）展示提交结果与读取入口，不提供前端直接审核/编辑按钮；Session 整理只描述语义解释变化，不显示为编辑原始会话。
9. llm.model.started/completed/failed 的 payload 没有 attempt 字段（只有 request/response 与 llm.provider.* 有），作为任务级 model 生命周期头/尾呈现，绝不参与 attempt 分组制造"Attempt ?"伪组；provider 失败类型读 provider_error_kind（若携带整数 `http_status` 则一并展示如 `HTTP 503 · transient`，不虚构状态码），多尝试回退完成时头部模型优先展示实际成功的 attempt。

## 覆盖矩阵

"摘要字段"指对话内联卡（ActionGlimpse）收起时的一行摘要；"展开内容"指卡片展开/详情面板的族视图；"关联"指资源（ResourceRouter）、Job 面板、模型调用 Inspector 的导航。

| Action ID | 结果族 | 摘要字段 | 展开内容 | 关联 |
| --- | --- | --- | --- | --- |
| core.answer | core-dialog | 回答摘录 | 实际披露内容与引用（成功回答在对话流中为答案卡） | 引用 → 资源路由 |
| core.ask | core-dialog | 问题摘录 | 选项与说明（成功提问在对话流中为问题卡 §6） | — |
| core.reason | core-dialog | 推理摘录 | 实际披露的推理文本 | — |
| core.wait | job-control | 等待条件（event_kind/topic） | 超时、条件、实际等待结果 | — |
| core.job.status | job-control | job_id · state | Job snapshot 描述 | Job 面板 |
| core.job.stop | job-control | job_id · 停止意图 | 停止回执（不冒充已结束） | Job 面板 |
| core.session.organize | session-organize | N 个解释 ref 更新 | changed/created refs、不可变事实注记 | ref → Session 历史 |
| core.context.inspect | inspect | 所读 ref/范围 | DisclosurePage 内容、范围或已折叠 `inspected: true` 读取回忆 | ref → Context/资源 |
| core.context.search | search | 结果数 · source | Search 卡片（§9.2）或已折叠检索回忆 | item ref → 资源路由；search_id → 模型 Inspector |
| execution.start | execution | job_id · state / exit | JobSnapshot、启动事实 | Job 面板；产物链接 |
| execution.run | execution | exit N | stdout/stderr 尾部、截断注记 | Job 面板；产物链接 |
| execution.stdin | execution | job_id · state | 写入事实与 Job 状态 | Job 面板 |
| execution.collect | execution | job_id · exit N | 终态、输出尾部 | Job 面板；产物链接 |
| expand.call | mcp | 内容摘录 / 落盘引用 | 服务与工具、`is_error`、`structured` JSON，按返回顺序逐块呈现四类 `content`（内联文本 `Excerpt`、单块落盘文本 `{ref, summary}` 就近卡片、单块落盘媒体 `{ref, media_type}` 产物条、`external_resource` 按 `http(s)` 外链与自定义 scheme 等宽标识分流；未知块单块回退 `JsonTree`），底部 `LinksBlock` 承接整包 `result_ref` / 折叠 `result_refs` 并与块内 `ref` 去重（不递归扫描 `structured`） | 块级与整包产物 → Workspace；`http(s)` URI → 外部浏览器 |
| expand.inspect | mcp | N servers / N tools | `mcp:` 服务列表、`mcp:<server>` 工具摘要、`mcp:<server>/<tool>` 完整定义或已折叠读取回忆（`mcp:…` 安静降级为等宽文本） | — |
| expand.search | mcp | 结果数 · source | Search 卡片（MCP 目录管道复用）或已折叠检索回忆（`mcp:<server>/<tool>` 安静降级为等宽文本） | search_id → 模型 Inspector |
| home.search | search | 结果数 · home | Search 卡片或已折叠检索回忆 | item ref → Home；search_id → 模型 Inspector |
| home.inspect | inspect | 所读 ref | DisclosurePage/目录内容或已折叠读取回忆 | ref → Home |
| home.diff | reflection-write | N items | overlay 变化条目（review json/缺失说明） | link → Home |
| home.review | reflection-write | N items 处理 | 各项决定/原因；无前端审核按钮 | link → Home |
| home.top.write | write | 目标 link | 操作 + locator + 无 before/after 注记 | link → Home |
| home.top.patch | write | 目标 link | 同上 | link → Home |
| home.top.delete | write | 目标 link | 同上 | link → Home |
| home.resource.write | write | 目标 link | 同上 | link → Home |
| home.resource.patch | write | 目标 link | 同上 | link → Home |
| home.resource.delete | write | 目标 link | 同上 | link → Home |
| home.prompt_mount.write | write | 目标 link | 同上 | link → Home |
| home.prompt_mount.patch | write | 目标 link | 同上 | link → Home |
| memory.search | search | 结果数 · memory | Search 卡片或已折叠检索回忆 | item ref → Memory；search_id → 模型 Inspector |
| memory.inspect | inspect | 所读 ref | 文档内容、direct refs 或已折叠读取回忆 | ref → Memory |
| memory.memorize | write | memory:current | changed/cleared/chars 事实 | — |
| memory.write | reflection-write | 提交 link | 原子替换结果、读取入口 | link → Memory |
| memory.write_daily | reflection-write | 提交 link | 同上 | link → Memory |
| subagent.agents | acp | N agents | 已配置 agent 列表 | — |
| subagent.connect | acp | connection_id | 连接事实 | — |
| subagent.delegate | acp | job_id · state | 委派输入、Job 状态 | Job 面板 |
| subagent.respond | acp | connection_id | 回应事实 | — |
| subagent.collect | acp | job_id · state | 待处理请求、结果 | Job 面板 |
| subagent.disconnect | acp | disconnected | 断开事实 | — |
| web.search_by_kimi | web | 查询词 / 结果摘录 | `mode`（`PRO`/`BASIC`）、过滤约束（`sites`/`time_window`）、来源列表（`site_name`/`date`/`authority`/`snippet` 与有界 `chunks` 片段及分数）、旧轨迹 `answer` 兼容、空结果提示、截断 `see_more_at` | 结果链接 → 外部浏览器；`see_more_at` → Workspace |
| web.fetch_with_trafilatura | web | 页面标题 | extractor、标题、摘录、产物 markdown、警告码 | markdown_link → Workspace；来源 URL → 外部 |
| web.fetch_with_defuddle | web | 页面标题 | 同上 | 同上 |
| web.fetch_with_kimi | web | 页面标题 | 同上（`extractor="kimi"`） | 同上 |
| web.discover_pages | web | N pages · host | 来源、逐页目录（链接/visited-failed-candidate 状态/失败原因，截断显示+计数）、停止原因 | 页面链接 → 外部浏览器 |
| web.download | web | 目标 ref · 像素尺寸 · 大小 | 落盘 `target_ref`、媒体类型、像素尺寸与按日可读缩略图（外部来源 URL 分离） | target_ref → Workspace；来源 URL → 外部浏览器 |
| workspace.search | search | 结果数 · workspace | Search 卡片或已折叠检索回忆 | item ref → Workspace；search_id → 模型 Inspector |
| workspace.inspect | inspect | 所读 ref / 首行摘录 / 图片尺寸 | `DisclosurePage` 内容（按 `view` 分流 `text/content` 带行号覆盖区间、`directory` 子项、`image` 按日缩略图与像素元数据、`metadata` 零二进制拉取）或已完成轮次的 `inspected: true` 覆盖回忆（兼容无顶层尺寸的归档精简事实） | ref → Workspace（含 `workspace_archive:`） |
| workspace.compose | analysis | 目标 ref · 片段 · 生成字数 | 指令、参考引用、定位片段/模式/行区间（局部覆盖时附 `/ total_lines`）、写入首屏有界预览（`preview` / `generated_excerpt`）、产物资源 | 产物 → Workspace |
| workspace.convert_with_pypdf | analysis | 转换产物 · 行数/字符数 | converter、产出 Markdown 规模（`markdown_lines` / `markdown_chars`）、产物资源、视觉引用、警告码 | 产物 → Workspace |
| workspace.convert_with_markitdown | analysis | 转换产物 · 行数/字符数 | 同上 | 产物 → Workspace |
| workspace.create | write | 目标 ref | 写入内容预览、操作 + locator、`pin_applied / pin_feedback` 固定回执 + 无 before/after 注记 | ref → Workspace |
| workspace.append | write | 目标 ref | 同上 | ref → Workspace |
| workspace.edit | write | N 项编辑 | `replace` 行级差异或 `before/after` 锚点上下文插入预览 + 产出引用 | ref → Workspace |
| workspace.mkdir | write | 目标 ref | 操作 + locator | ref → Workspace |
| workspace.move | write | 目标 ref | 来源与目标 locator | ref → Workspace |
| workspace.copy | write | source_ref → target_ref | 来源引用（含 `workspace_archive:` 原日跳转）、目标工作区引用与大小事实 | source_ref / ref → Workspace |
| workspace.pin | write | 固定/解除状态 · 目标 ref | 各记录最终 `pinned` 状态与有效 `pin_sources`（显式固定 vs 项目/父目录派生固定） | ref → Workspace |
| workspace.delete | write | 目标 ref | 移入回收站事实（`trash_ref` 保持非路由单宽句柄） | ref → Workspace |
| workspace.restore | write | 目标 ref | 按 `trash_ref` 或原 `ref` 恢复后的资源引用 | ref → Workspace |

## 代表性样例（测试锚点）

每个族选能区分真实行为的样例，不为每个 Action 复制用例：

- **search**：`searchResultView.test.tsx` 用契约 fixture `search-evidence.json`——真实 evidence 高亮（码点映射含 emoji/CJK）、无 matches 片段如实显示、双分数分离、覆盖注记与 continuation 提示。
- **inspect / write / web / analysis / execution / job-control / acp / mcp / session-organize / reflection-write / core-dialog / generic**：族视图经 `ActivityGlimpse.test.tsx`（`edit` 替换与锚点插入预览、失败 feedback、`discover_pages` 逐页目录与失败原因、`compose` 与 `convert_with_*` 摘要、`DisclosurePage` 正文预览）、`panels.test.tsx`（`DisclosurePage` 行号与 `inspected` 回忆卡、`expand.call` 四类内容块与整包 `result_ref` 去重及 `structured.ref` 负向隔离、失败详情、无 result 说明、模块域关联模型调用、Job 分页）与 `SessionMap.test.tsx`（已完成 Turn 页与 `#action/N` 叶子页的 `SearchRecollectionView` / `RecollectionView`、`content_slice` 分支、历史 `{ day, turnId, ref }` 资源跳转与 `mcp:…` 非路由降级）覆盖；generic 兜底由 `registry.test.ts` 的未知 ID 断言与 `FAMILY_VIEWS.generic` 存在性保证。

## 已知边界

- 已完成轮的 Session 事实页（`SessionRefPanel`：Turn 页 `interaction` `role === "agent.action"` 与 `#action/N` `session_action`）直接消费 Session 持久记录中的 `canonical_payload`，对检索回忆（`searched: true` / `source + selected`）与渐进读取回忆（`inspected: true`）复用 `SearchRecollectionView` / `RecollectionView`，区分当时展示数 `shown`、保留证据 `selected`、`has_more` 与 `incomplete_source`（差额不是待拉取分页，被 `DisclosurePage` 切出的 `content_slice` 保持纯切片与原翻页），并向 `openReference` 透传 `{ day, turnId, ref }` 使历史 `workspace:` 落回对应归档日、动态/相对引用按当轮绑定解析；实时完整 `SearchPage` 与调用级过程细节仍由保留窗口内的 `ActionDetailPanel` 定向读取事件流呈现。
- `expand.call` 仅解释 `content[i].ref` 与顶层正式引用字段（`result_ref` / `result_refs`），绝不递归扫描 `structured` 业务字段，也不把外部 `uri` 当作 TinySoul 引用；整包超限返回顶层 `result_ref` 时仅提供打开 `result.json` 的资源入口，不在前端自动拉取反解子块。
- Action 参数只存在于 verbose 事件流；保留窗口截断后详情面板标注 truncated，不从别处拼补。
- Observation level 为 normal 时 model 级 request/response 不记录，模型 Inspector 如实显示"未记录"。
- Detail 的 Trace 导出生成 ZIP 目录包。LLM request/response 按 cycle/phase/task/attempt 保存；相同 task request 只保留一份，attempt 通过引用关联。Phase3 的 LLM 调用按实际 scope 导出，辅助模型调用放在所属 phase，Phase2 的 action.call 与 Phase3 的 action.result 分开保存并由索引关联。
- 所有文件共用一个包根和同一套 cycles 目录；根目录 `turn.md` 按观测顺序提供带证据链接的阶段、模型返回和行动概览。概览是有界的导航投影：合并重复的 provider/task 生命周期，只保留有限模型、上下文和失败摘录；完整 request/response、attempt 和 action 文件提供细节证据。ActionResult 的模型可见正文以实际后续模型 request 为准；缺失的反馈和未记录的事件不由概览补造。
