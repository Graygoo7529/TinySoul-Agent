# Execution 与 Job

Execution Engine 在世代装配时解析已启用且可用的解释器，向 run/start 的有效工具说明附加可用名称与 command/source_ref 使用提示。静态 interpreter enum 保留全部受支持身份，运行时提示不写回 Catalog 配置。未启用解释器的局部失败使用同一名单提供替代选择，不泄漏可执行文件路径；配置变更通过正常 reload 生效。

Execution 接收 Infra 出站网络设置，先解析模块策略，再解析具体 interpreter 的覆盖。Python、bash、PowerShell 和 cmd 共用完整进程环境构造：保留普通宿主变量，移除继承的代理提示后写入有效值，不把项目 dotenv 整体导出。选择 direct 后不会通过进程继承补回 ALL_PROXY。PowerShell 7 HTTP cmdlet 可读取代理环境变量；Windows PowerShell 5.1 需要命令显式使用 `-Proxy`，或在解释器配置中选择 `pwsh`。此能力不修改系统代理或重写用户脚本。

`plugins/execution` 将显式 script/shell 请求转换为受控进程；`kernel/jobs` 拥有 Job 受理、Turn 隔离、监视、终态通知与有界结果保留；`infra/process` 提供无业务依赖的进程组、标准输入输出和有界停止。Agent 组合根每个运行世代创建一个 JobRegistry，User、Home Reflection 与 Memory Reflection 复用该对象，各自按所属 Turn 访问。

`execution.run` 和 `execution.start` 接受同一组 command/source 请求：command 使用 bash、powershell 或 cmd；脚本 source_ref 还可使用 python。静态 enum 描述受支持的解释器身份，当前 generation 是否启用该解释器由 execution 配置决定，未启用时返回简短的可修正 Action 反馈。run 在当前 Action 等待完成并返回结果；start 返回 Job 身份，后续 Cycle 使用 `core.job.status/stop` 和 execution 的 stdin/collect 操作监督。两条路径使用同一 ProcessJobBackend。普通文件或长期脚本的编辑仍属于 Workspace/Home。Action catalog 位于公共 assets；`execution` 配置解释器与执行上限，`jobs` 配置容量，动作可见性由 catalog 的情景策略解释。

JobBackend 的受理、poll、stop、execution close、describe 和 cleanup 统一为可等待边界；只读取内存的 snapshot 仍是同步投影。短 shell/script 请求仍在 `execution.run` 当前 Action 内等待最终结果，只有 `execution.start` 和外部 ACP delegate 作为 Job 返回身份。异步契约允许收尾期间接收权限请求、取消和外部事件，不把一次性前台命令改造成模型需要自行轮询的后台任务。

解释器适配对象统一持有已解析的可执行文件、有效网络和输出编码，Engine 负责资源读取与 Job 受理。Python/bash 直接启动脚本；PowerShell 使用 UTF-8 BOM 工件及 `-File`，保留命名参数、switch 和退出码，执行策略 Bypass 只作用于该子进程。CMD 使用 OEM 编码、CRLF 工件和原生命令行，将 command 原样交给 `/D /Q /V:OFF /S /C`；结构化脚本 args 可包含空值、空格和引号内的普通元字符，包含双引号、百分号或换行时返回局部反馈，不静默转义成其它值。普通 argv 支持空参数。

每个解释器可配置 output_encoding，run/start 可按调用覆盖。Python/bash 默认 UTF-8，PowerShell/CMD 默认 platform（Windows OEM、其它平台 UTF-8）；选择 pwsh 时可显式配置 UTF-8。编码在配置／请求边界校验并规范化，仅影响 stdout/stderr 解码，不改写子程序行为、源码或 UTF-8 stdin。混用编码的输出需由命令统一或拆分调用，不自动猜测编码或重跑。

默认 cwd 是 Job 独立的 `workspace:jobs/<job_id>`；显式 `cwd_ref` 可选已有 Workspace 目录、当日根 `workspace:` 或 `workspace:app.project.md#root/repo` 的真实主机目录（单根可省片段）。Workspace 在启动时解析，脚本快照、日志仍落在当天 Job 目录。cwd 不是操作系统沙箱，文件写入即时生效；失败、停止或取消不回滚已写文件，也没有 apply/discard 步骤。

Execution 将源码快照编码为所选解释器的工件字节，由 Workspace 原子写入。原始 Home/Workspace 文档保持原样；Job source 工件可能为非 UTF-8，读取该工件时应使用对应源码编码。无法编码的源码在进程启动前成为可修正失败。

活动 Job 可能在 Workspace 扫描期间创建或修改资源。不完整扫描保留 owner 已有索引，后续同步再更新；不据此把已受理的执行改成失败。所有执行停止后的 Turn 收尾仍要求完整同步，真实 Workspace IO 异常也仍进入 owner bridge。

执行假设是受信独立主机。正式 Action 仍服从 owner 与 profile 的能力分工，但 cwd、Action visibility 和 Service grant 不承诺阻止脚本直接访问宿主文件。Workspace 的实际副作用在既有 reconcile 边界反映；其它 owner 的外部变更事件适配属于后续环境集成，不声称当前已有通用 fswatch。不会为此新增逐操作审批或额外隔离框架。

`execution.collect` 读取 stdout/stderr 分页、退出事实与结果文件引用，重复读取相同 cursor 不会再次执行进程。JobSnapshot 的 `result_refs` 只指向 stdout/stderr 等实际输出文件；Job 根目录和 logs 目录属于 Workspace 导航引用。日志保存在 Job 的 Workspace 目录中，随日生命周期归档。`execution.stdin` 只向仍可写的交互管道提交最多 4096 UTF-8 字节，返回实际接收字节数；未接收部分仍由调用者负责。没有输出不能证明进程正在等待输入。

运行中的 Job 同样支持 `core.job.status` 和 `execution.collect`：前者查询现态与执行详情，后者取得当前已经写出的有界输出，均不要求进程结束。`core.wait` 只安排同一 Turn 后续 Cycle 的恢复时机，等待期间 Job 继续执行；带 timeout_seconds 的 Job 等待可以在进程仍运行时因定时到期恢复，Agent 随后检查输出并决定是否继续等待。读取当前输出与收齐最终输出是不同边界，前者不停止进程，也不等待其未来输出。

公共采集器持续排空二进制管道，增量解码并将换行规范化后写入唯一 UTF-8 日志；已解码字符无需等到换行或 EOF 才可读取。cursor 是规范化文本的字符位置，输出大小和上限是日志的 UTF-8 字节数；字节边界截断的不完整字符不产生伪替换字符。子程序自身尚未刷新出的内容不属于已采集输出，空页也不表示 Job 完成。

Job 终态为 succeeded、failed 或 cancelled，超时与输出上限作为失败原因。监视器观察输出大小并停止超限进程，采样之间可能有额外输出；有界 collect 不承诺所有超限字节都能进入模型。进程终止后关闭执行句柄，结果在当前 Turn 内保留，不占活任务额度。结果容量耗尽时拒绝新任务，不悄悄逐出仍承诺可读的结果。

主进程的退出事实决定执行结果，其后代由同一受控执行单元回收。即使主进程自然成功，JobRegistry 也必须等待 ManagedProcess 关闭后代后才能确认执行已关闭、解除回答阻塞或释放条目；自然成功不会因这个必要收尾被改写成取消。平台进程容器属于 infra/process，execution 和 Job 不枚举或另存一份后代状态。

ProcessJobBackend 在发布终态前调用 ManagedProcess.finish：停止剩余后代、收齐管道输出，再检查最终输出上限并生成稳定快照。close 随后释放句柄，Workspace 日志保留。必要采集失败由 Job owner 解释为监督失败；附属清理诊断不改写已提交结果。该收尾不用于运行期间的 status/collect，也不改变 Agent 的等待和唤醒机制。

有界 run 遇到 Action 取消或超时，在退出等待边界前停止并 join 所属 Job。Turn 收尾通过 Agent 的 activity 组合先清理共享 Jobs，再释放能力 owner 的本轮 session/引用，最后让 Workspace reconcile 并同步最终投影，随后才释放日级执行位置。跨午夜的活动 Turn 始终使用其原日 Workspace。日志句柄或临时文件的附属清理失败保留有界诊断；持续无法停止的受控进程由 Jobs bridge 保留必要运行转移，不能伪造成功或移除仍活动的条目。

ACP 与进程 Job 共享同一 Registry、live/retained 容量和 answer guard。待答快照承载有界请求种类、问题、真实选项身份与结果引用。`core.wait(event_kind="job")` 在任意 Job 进入终态或出现待答请求时恢复 Turn；普通 Workspace 状态刷新只更新 Inbox，不单独恢复 Turn，显式 event_id/topic/source 监听时才会打断。等待恢复 note 只标出 `reason=job` 和触发的 `job_id`，详细状态继续由 jobs Working 投影提供；环境事件恢复 note 使用实际匹配事件的 topic/source。用户输入和需要决策的环境事件也能中断等待。Inbox 的 Job 保留位置可靠传递已接受请求与终态，普通输出不强制新增 Cycle。协议 future、session id 和 RPC id 留在 ACP owner 内。

未知 Job、已关闭 stdin、无效参数与启动失败属于可修正的 Action 结果。Job 监督、Workspace/Home IO 或模块不变量失败经各自 owner bridge 转换；模型反馈不包含原始异常文本、绝对路径或 traceback。通用 answer guard 只阻止存在尚未关闭执行的 Job，未 collect 的终态结果本身不阻止回答。

资源读取、工作目录和 Job 请求错误由所属 owner 提供简短反馈，Execution 在既有局部结果中保留该反馈；没有明确反馈时使用通用提示。活动 Job 容量与保留结果容量分别说明等待/停止和结束本轮的修正方向，数值取自实际配置。模型提示与异常诊断分别维护，避免把内部路径或底层异常交给模型解释。
Action 与 SDK 均以 `job_id` 和完整 `cursor` 对象读取规范化字符位置（stdout、stderr 独立）。成功 run/collect 的实际输出只作可折叠展示；Session 保留退出事实、计数、摘要与真实日志引用。非零退出仍是 run 失败，读取该 Job 的输出则可成功。
