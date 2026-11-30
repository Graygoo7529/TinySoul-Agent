# Visualization frontend demand index

The active frontend work is governed by the current execution plan in
`docs/analysis/`.

## Active demands

None.

## Implemented demands

- `archived/20261129-done-context-layout-projection.md`（implemented，owner: kernel/context + agent services + gateway/endpoint）：
  提供不依赖活动 Turn 的情景语境布局投影（`GET /v2/config/context?scenario=`）、Overview `scenario`
  及 `budget.config` 字段映射，前端已统一实时与配置窗口视图并接入草稿预览与各 owner 页预算区块。
- `archived/20261030-done-endpoint-stable-token-remote-bind.md`（implemented，owner: gateway/endpoint）：
  endpoint 使用项目 `.auth` 中的稳定 token、`.env` 中的 bind host/port，并让本机与
  A/B 部署统一为「address + token 一次输入 + 持久化自动登录」；前端已删除实例发现链路。

## Archive

The three September 30 demand notes were implemented or aligned with the v2
catalog and Home browse contracts and are retained under `archived/` as
historical records. They are not additional API requirements.

New backend capability requests discovered during frontend work should be
added here only after checking the existing v2 endpoint contract. A request
must identify the owner, the normal user path, the missing response or
behavior, and whether a frontend-only projection is insufficient.
