# Runtime 与 Turn

Turn 内的 Search/Inspect 通过 Agent 的 Action 执行与事件返回，不提供任意 `/v2/actions/run`。页面通过绑定 Turn 的只读 Context 接口及独立 SDK Search 查询资源，见 [浏览与定位](inspection.md)。Search 续页绑定原 Turn/profile 或 SDK 查询视图，不重新调用模型。

## 状态与生命周期

`GET /v2/status` 返回 `protocol_version=2`、instance/project identity、ready、active day、Turn 活动状态和 Observation cursor/journal 摘要。`runtime` 与 SDK `Agent.runtime_status()` 使用同一内存投影：generation、activity/activation、active day、active_request_id、active_turn_id、queued_request_ids 和来源状态。状态查询不触发日切或加载文件；工作受理后的确定性准备仍由 Agent 负责。

`runtime.sources` 为来源 owner 投影，包含 source、state、topics 和有界 error_type。监听故障不表示正式 Workspace 操作不可用。进程初始化、reset、start 由 CLI 提供；SDK 的 restart/shutdown 由宿主控制。HTTP 通过独立 `POST /v2/restart` 请求宿主重建当前 Agent generation，不提供项目 reset；配置世代切换使用显式 config/reload。

`POST /v2/restart` 等待旧 generation 收尾并由宿主装配、激活新 generation 后返回 `accepted`、新的 runtime projection 和 cleanup diagnostics。Endpoint server、`instance_id`、Observation journal 与游标空间保持稳定，`generation_id` 改变；旧 commands、services 和 Turn/Job lease 失效，调用者重新读取状态并获取当前 facade。重启期间 generation 暂不可用时，status 仍可访问并返回 `ready=false`。

宿主未挂载重启能力时返回 `409 endpoint.lifecycle_unavailable`。重建的 Runtime 失败返回 `503 agent.restart_failed`，只附带稳定 reason；Endpoint 保持可访问，可读取 status 并显式再次请求 restart。未绑定 generation 或 Agent 尚未完成激活时，业务查询和写入返回 `409 service.unavailable`，健康检查、状态与 Observation replay 仍可使用；即使候选已有 active_day，也不表示 ready。只有 owner 可运行时才报告 `ready=true`。

重叠的 restart 请求加入同一次 SDK 重启，完成后返回当前 runtime；操作已结束后再次请求可以发起新重启。取消一个请求等待者不撤销底层已开始的重启，也不解除成功的新绑定。客户端断开是否取消服务端请求由传输决定，不据此推断 Agent 已停止；客户端可重连后查询状态，不自动重试重启请求。

## 运行态推理强度

`GET /v2/runtime/reasoning-efforts` 读取活动代；响应是 `{generation_id, supported, choices, overrides}`。`choices` 按模型 ID 返回可用档位数组，缺失表示无档位；`overrides` 仅含实际覆盖项。结合活动配置的 `allow_effort_override`、`models`、`reasoning_efforts` 及模型默认值解释。自定义 runner 没有代内控制能力时返回 `supported=false`、两个空对象，不宣称能够调节。

`PATCH /v2/runtime/reasoning-efforts` 是增量原子更新，例如：

```json
{"generation_id":"generation_example","overrides":[{"profile":"frame-phase1","model_id":"deepseek-flash","effort":"low"}]}
```

条目必须属于允许调节的任务链；按完整模型配置校验实际档位。`effort:null` 或回到基准值表示移除该条临时覆盖；字符串 `"none"` 是不同于 null 的具体档位。未列出的条目不变。`DELETE /v2/runtime/reasoning-efforts?generation_id=<id>` 清空所有临时值，附加 `profile=<id>` 仅清该链；仅重置备选时 PATCH 所选条目的 null。两种写入成功均返回完整快照。

所有写请求必带目标世代。活动或等待中的 Turn 不阻塞更新；修改影响后续逻辑 Task，而不改变在途请求、重试、回退或补齐。失败的配置激活保留原覆盖，成功换代或 restart 清空；不写 TOML、不改变 `matches_current`。SDK `Agent.reasoning_effort_overrides()`、`update_reasoning_effort_overrides`（`EffortUpdate` 序列）和 `clear_reasoning_effort_overrides` 使用同一控制入口。

过期写入返回 `409 runtime.generation_mismatch`（`details.active_generation_id`）；不支持写入返回 `409 runtime.effort_control_unavailable`。未绑定运行代沿用 `409 service.unavailable`。非法条目返回 `422 runtime.invalid_reasoning_effort`，`details.reason` 为 `unknown_profile`、`override_not_allowed`、`model_not_in_chain`、`invalid_effort` 或 `duplicate_entry`，附 profile 及相关 model_id；批内没有部分写入。缺少必填字段或空 PATCH 数组走标准请求格式校验。

## 结构化 Turn

User 创建和 `/input` 接受 `attachments`，如 `{"text":"","attachments":["workspace:chart.png","workspace:chart.png"]}`。最多 8 个有序位置，每项为当日上传响应的 `ticket` 或无片段的当前日图片引用。相同值不要合并；文本与附图不能同时为空。排队时可提交带图新请求；向既有 Turn 追加图片须等待其取得活动日。`/reply` 的 `answer` 也接受 `attachments`，如 `{"kind":"choice","option_id":"a","attachments":["workspace:chart.png"]}`；选择或自由文本仍必填。Reflection 创建不接受附图。

新轮、追加和回复命令**顶层**可带 `attachment_day: "YYYY-MM-DD"`，仅适用于带图请求。例：`{"question_id":"q","attachment_day":"2026-12-25","answer":{"kind":"text","text":"见图","attachments":["workspace:chart.png"]}}`。同批图片使用一个实际来源日，省略时取受理时活动日。读图前日期不符返回 `409 turn.attachment_day_mismatch`；保留草稿、重新确认资料，不能只改日期重投。

无效附件或超出整体图片预算返回 `400 turn.invalid_attachments`；重复项逐项计入预算，不会把部分图片当作整组发送。受理时冻结内容，排队跨日时校验暂存并生成执行日引用，不要求客户端重传；来源不可用则返回执行前失败 `attachment_unavailable`。重试保持原 `command_id`、`input_id` 或问题身份及相同请求内容，保留期内不重复提交。正式附件以交互返回的有序定位为准，不拿上传凭据、旧日期或原始工作路径替换。

`POST /v2/requests` 创建独立根请求，已有活动或等待 Turn 时排队；text 中的斜杠命令保持普通文本，不进入终端解析器。

```json
{"kind":"user","text":"analyze the workspace","command_id":"command_123","metadata":{"client_message_id":"msg_123"}}
```

kind 默认 user；home/memory 表示同一 Agent 的独立 Reflection 情景，使用 instructions，memory 还必须指定 target_day。User 不接受 Reflection 字段，Reflection 不接受 text。`POST /v2/reflection` 是限定维护情景的领域入口，复用同一受理实现。

成功返回 202 和 `accepted / command_id / request_id / kind / state`；正式 `turn_id` 仅在取得活动日并分配身份后出现。这是受理事实，不是执行结果；相同 command_id 与内容在活动及结果保留窗口内复用同一请求，内容不同返回 409。容量不足返回 409 agent.queue_full。未提供 command_id 时由服务端生成；需要安全重试的客户端应主动指定。

`GET /v2/requests` 返回 Agent 仍保留的有界句柄目录，包含全部 queued/active 与最多 `completed_limit` 个 finished Turn。每项给出 request_id、可空 turn_id、kind、state、status、generation_id、active_day 和 UTC ISO accepted_at/started_at/finished_at；started_at 表示根执行开始，含准备阶段。queued 或执行前取消的 started_at/active_day 可为空。Reflection 额外给出 reflection.trigger、target_day、instructions_excerpt（最多 240 字符）和 truncated。目录不展开 result、Jobs 或模型正文，不从 Observation 重建已淘汰身份。

`GET /v2/requests/{request_id}` 返回与 SDK TurnSnapshot 相同的投影：上述目录元信息加上 cancel_requested、wait_reason、question、budget_request、result、jobs；reflection 还包含本次完整 instructions。state 为 queued/preparing/running/waiting/finalizing/finished。问题与预算请求可同时存在；reply 不补预算，grant 不冒充回复。完整 schema 见 [Turn 目录](contracts/schemas/turn-list.json) 和 [Turn 快照](contracts/schemas/turn-snapshot.json)。

result 尚未完成时为 null；完成后与 SDK TurnResult.to_json() 一致。User 结果包含正式 output 或 completion、有限 failure、finish_failures 和独立 cleanup；Reflection 结果保留各任务及其目标日期；执行前取消/失败使用 request_failure，不伪造执行事实。结果不包含 Context trace、Runtime transfer 或私有对象。

User output 的 text 是最终回答正文，references 是从正文内部 Markdown 链接提取的目标列表，按出现顺序去重，无引用时为空。该列表不代表所有已读材料或已经验证的证据；外部 Web 链接保留在正文。内部生成失败不会发布正式 output。字段形状不变，展示端继续按普通回答渲染。

句柄保留有界。未知或已淘汰身份返回 404 turn.not_found；Endpoint 不从 Observation 或 Session 重新构造运行结果。reload 后已完成的句柄仍保留原结果；SDK restart 重新装配后，旧服务拒绝操作，旧持有句柄只能读取原结果。

| 操作 | 请求体 | 回执 |
|---|---|---|
| POST /v2/requests/{request_id}/input | text 或 attachments、可选 input_id | Inbox sequence、record_id、accepted |
| POST /v2/requests/{request_id}/reply | question_id、answer | Inbox sequence、record_id、accepted |
| POST /v2/requests/{request_id}/grant | budget_request_id、正整数 count | request_id、budget_request_id、accepted |
| POST /v2/requests/{request_id}/cancel | 无 | request_id、accepted |
| GET /v2/requests/{request_id}/jobs | 无 | request_id、jobs |
| POST /v2/requests/{request_id}/jobs/{job_id}/stop | 无 | owner 的 JobSnapshot |

重复 input/reply 的 accepted=false 表示该记录已受理，不代表执行失败。未知或已淘汰的 request_id 返回 404 turn.not_found；过期等待、已进入取消或已关闭 Inbox 的 Turn 返回 409 turn.command_rejected（与 Agent 未就绪的 409 agent.not_ready 区分）。cancel 的 accepted 仅表示取消意图可受理；最终结果需继续查询，收尾已经完成时不会改写它。

question 为 `question_id, details, question, text, options[{id,label,description}], allow_other, timeout_seconds`。details 为说明，question 为必填核心问题，text 为二者合成的完整正文；空说明时 text 等于 question。专用卡片分别显示说明与核心问题，运行列表等使用 text。最多 8 项，单选；默认允许自行输入，缺少选项时必须允许自由回答。reply 请求为 `{"question_id":"q","answer":{"kind":"choice","option_id":"a","comment":"补充说明"}}` 或 `{"question_id":"q","answer":{"kind":"text","text":"其它意见"}}`。未知选项或不允许的自由回答不受理。用户输入事实只保存回答；模型叙事补全关联问题的完整 text、选项正文、说明和 comment，Session 同时保留结构化 answer。

`core.ask` 只接受结构化 details/question/options/allow_other 及可选 timeout_seconds，旧 text-only 和 Markdown 问题代码块不再作为协议解析。只有正式 ask 创建问题卡片和待答身份；普通 answer 与任意 Markdown 代码块不产生交互卡片。用户等待默认无截止时间；显式 timeout_seconds 限制本次等待，Catalog 中 Action 的执行时限只约束创建问题的行动，不是用户回答期限。append 可唤醒执行，但不冒充该问题的明确 reply；取消仍沿 Turn 生命周期处理。

Job 查询和停止经 Agent 服务进入 Job owner；返回 job_id、kind、state、summary、reason，以及有界 `pending_inputs` 和 `result_refs`。Job ID 使用所属 Turn 的日期、Turn 序号和本轮 Job 序号，例如 `20261011-5-1`；客户端按字符串处理，不解析其中的业务含义。待答项包含 request_id、question 和 option_id/label 选项；`waiting_input` 表示父 Agent 有待处理请求，`core.wait(event_kind="job")` 会在该状态唤醒，并在恢复 Trace 中指出触发的 job_id。普通 Workspace 状态刷新不会单独唤醒 Job wait，显式 event_id/topic/source 监听时仍可唤醒。`result_refs` 只指向 owner 已写入的输出文件，Job 根目录和 logs 目录通过 owner 详情中的 Workspace 引用导航。停止等待受控执行收敛，不等于取消 Turn；Job 在所属 Turn 收尾后被回收，列表为空，不另建历史表。停止与收尾由同一 owner 串行处理；错误只暴露有限分类。跨 Turn 或已回收 Job 返回 404 turn.resource_not_found。Job 应答不提供通用 Gateway 路由；父 Agent 经 `subagent.respond` 回应 ACP 原生请求，需要人判断时复用 ask/reply。

待答项的 `kind` 当前为 `permission`。客户端应使用 `request_id` 和选项身份解释请求，不从问题文本推断权限种类；协议 session/RPC id 不进入此投影。

## Structured input and control

Input and control use structured requests: POST /v2/requests creates User or Reflection Turns; append, reply, grant, and cancel use request subroutes. Endpoint does not parse terminal command words or stop the process. Closing a WebSocket or frontend window does not change backend lifecycle.
