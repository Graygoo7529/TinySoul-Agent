# 前端连接与生命周期

前端只连接已经运行的 Endpoint。浏览器和 Tauri 都填写同一组 client-reachable address + token：本地通常是 `127.0.0.1:1430`，远程则是主机可达 IP 和固定端口。前端不读取后端项目路径或本机租约文件。

首次连接成功后，客户端保存 `{address, token}`，并在后续启动时自动连接。顶部的 **Log out** 会关闭事件流、清空当前连接和本地目标，返回统一登录表单；它不会停止后端 Agent，也不会修改后端 `.env` 或 `.auth`。

## 生命周期

`src/app/connection.ts` 是唯一连接协调入口：它读取 v2 health/status，建立带 token 的 Observation WebSocket，维护 connection epoch，并在重连、generation 变化或 replay gap 后通过 owner reads 刷新页面投影。切换目标或显式断开连接时，同步清空本地未应用的配置草稿、配置快照绑定及内存推理强度覆盖；每次刷新 `RuntimeStatus` 时同步更新已加载配置视图的 `activity` 可重载状态，并在 `turn.completed` 事件与后端租约释放发生竞态时做有界收敛重查；当检测到 `generation_id` 变化时，即时用新世代的 `status.runtime.llm` 同步 `useRuntimeEffortStore` 并重新拉取已装载的配置快照。WebSocket 事件只作为失效和活动提示，不在前端重建 Session、Turn 或 Context 事实。

连接断开不会停止后端 Agent，也不会取消 Turn。前端显示连接状态并按有界退避重新连接；恢复后重新读取 status、当前 Turn、当天 Session 目录和必要的 Context。

## v2 入口

- `/v2/health`、`/v2/status`：连接握手和运行状态。
- `/v2/events`、`/v2/events/ws`：有限回放和 Observation 流。
- `/v2/turns/*`：当前 Turn 的状态、交互和 Context 投影。
- `/v2/session/*`、`/v2/days`：Session 地图、当天连续会话和历史日。
- `/v2/config/*`、`/v2/workspace/*`、`/v2/home/*`、`/v2/memory/*`：各 owner 的页面服务。

协议类型和错误映射集中在 `src/api/v2/`。页面不得读取 `runtime/`、`home/` 或 `memory/` 文件，也不得维护第二套连接或执行状态机。

Observation 订阅 `mode=model` 以取得真实思考摘要，活动缓冲只保留展示所需部分；完整 MessageStack 由模型详情定向读取。事件归属共用 scope 解析，不能依赖不存在的顶层 `turn_id`。读取窗口的上界取已知 status 与 WebSocket cursor 的较大值。
