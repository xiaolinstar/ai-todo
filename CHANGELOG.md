# Changelog

本文件不再维护发布记录。release-please 已停用并移除（`e52a49e` 改为手动触发，`addf6ee` 删除 workflow），真源在 [docs/releases/](docs/releases/)：

| 内容             | 位置                                                             |
| ---------------- | ---------------------------------------------------------------- |
| 版本模型         | [docs/releases/versioning.md](docs/releases/versioning.md)       |
| 每批发布说明     | `docs/releases/vX.Y.Z.md`                                        |
| 组件版本兼容矩阵 | [docs/releases/compatibility.md](docs/releases/compatibility.md) |
| 发布 / 回滚操作  | [docs/release-runbook.md](docs/release-runbook.md)               |

发布时按 [versioning.md](docs/releases/versioning.md) §发布流程 更新上述文件即可，不需要改本文件。

## 历史条目

### [api-error-codes-migration] - 2026-06-27

Tag：`api-error-codes-migration-complete`。详见 [docs/releases/api-error-codes-migration.md](docs/releases/api-error-codes-migration.md)。

- **API 错误码（ADR-0005）**：19 个 legacy wire 码迁移为 `AUTH_*` / `VAL_*` / `BIZ_*` / `SYS_*` 前缀
- **关联 ID**：所有 JSON 响应体含 `requestId` 与 `traceId`（与 `X-Request-ID` 同值）
- **客户端**：CLI / 小程序 / `@ai-todo/shared` 通过 matcher 兼容旧码 alias
