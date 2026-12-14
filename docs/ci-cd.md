# CI / CD 流水线

## 工作流一览

| 工作流                 | 文件                                     | 触发                       | 职责                                                               |
| ---------------------- | ---------------------------------------- | -------------------------- | ------------------------------------------------------------------ |
| **CI**                 | `.github/workflows/ci.yml`               | push / PR → `main`         | 扫描 → 构建 → 测试 → 发布制品清单                                  |
| **CD**                 | `.github/workflows/cd.yml`               | 仅手动 `workflow_dispatch` | Compose 部署：校验 manifest → 部署 → 验收 →（失败）回滚            |
| **CD (K8s)**           | `.github/workflows/cd-k8s.yml`           | 仅手动 `workflow_dispatch` | K8s 应用部署：只发布 API / worker，不管理 Postgres，不跑 migration |
| **DB Migration (K8s)** | `.github/workflows/db-migration-k8s.yml` | 仅手动 `workflow_dispatch` | K8s 数据库迁移：复用 manifest 镜像，显式运行 Alembic Job           |

CI 与 CD 通过 **`deploy-manifest.json` 制品 + `sha256` 指纹** 关联，而不是仅靠「上一次 CI 成功」的逻辑约定。

## 当前发布现状

当前采用 **主干开发 + CI/CD 分离**：

```text
本地 main 或短特性分支开发
  → push 到 main 或 PR merge 到 main
  → main CI 自动运行：质量检查、构建验证、测试、生成不可变镜像与 deploy-manifest
  → 微信小程序人工上传体验版/提审
  → 确认客户端与服务端版本节奏一致后
  → 手动触发 CD，填写发布 tag（如 v0.1.1）：按 tag 指向 commit 的 manifest 部署生产
```

`main` 不再自动部署生产。原因是 ai-todo 同时包含微信小程序客户端和 FastAPI 服务端：服务端可以由 CD 自动更新，但小程序必须人工上传体验版/提交审核。为避免两端版本不同步，生产 CD 保持手动触发。

Git tag 在 CD 中只作为 **`release_tag` 输入参数 / 版本锚点**：workflow 会解析 tag → commit → 该 commit 的成功 CI → `deploy-manifest`。不要把 tag push 作为 CD 触发器，否则 tag 创建可能早于 CI `publish-manifest` 完成，导致 CD 找不到可部署 manifest；也可能绕过 staging / 小程序体验版 / 人工晋升节奏。

`main` 已开启分支保护（GitHub Settings → Branches）：5 个门禁 job 为**必需状态检查**——`0-scan · Secret scan (gitleaks)`、`1-scan · Node typecheck, lint & format`、`1-scan · Miniapp typecheck`、`1-scan · API ruff`、`3-test · API pytest`；`strict=false`（不要求分支与 `main` 同步），不要求 PR 审批，不允许 force push / 删除分支。当前**管理员可绕过**（`enforce_admins=false`），所以一人开发阶段仍可直推 `main`；非 admin 只能走 PR 且 CI 全绿才能合并。要强制 PR 流程时，在保护规则里打开 "Do not allow bypassing the above settings"。CD 仍需手动确认后执行。

`gh pr merge <PR_NUMBER> --squash` 的作用是让 GitHub 在远端把 PR 合并进 `main`。合并后远端 `main` 产生新 commit，从而触发 main CI。本地开发者随后执行：

```bash
git switch main
git pull origin main
```

开发者日常需要关注：

- PR 上 CI 是否全绿；不绿不要 merge。
- main 上 CI 是否成功并生成了 `deploy-manifest`。
- 是否已经上传/验收匹配的小程序体验版。
- 手动 CD 是否完成部署。
- 部署后验证 `/v1/health`、`/v1/health/db` 和 `.deploy/current.json`。
- 涉及数据库 migration 时，必须遵守 [database-migrations.md](./database-migrations.md)。K8s 环境下 migration 通过 `DB Migration (K8s)` 显式执行，不随 `CD (K8s)` 自动运行。

## CI 阶段（细粒度 Job）

```text
Phase 1 · scan (并行)
  scan-node      → pnpm typecheck / lint / format:check / deploy-manifest 工具自检
  scan-miniapp   → typecheck + 目录结构
  scan-api       → ruff / Alembic migration guardrail

Phase 2 · build (并行，依赖对应 scan)
  build-node     → pnpm build (packages + cli)
  build-miniapp  → 上传 artifact: miniapp-dist
  build-api-image → 构建并 push GHCR 镜像 (main)；PR 仅验证 build

Phase 3 · test
  test-api       → setup Node/pnpm + pytest（含 CLI 集成测试）

Phase 4 · publish (仅 main push)
  publish-manifest → deploy-manifest.json + fingerprint
```

### 制品（Artifacts）

| 名称                 | 产出 Job               | 用途                                                              |
| -------------------- | ---------------------- | ----------------------------------------------------------------- |
| `miniapp-dist`       | `build-miniapp`        | 小程序构建产物，由 `actions/upload-artifact` 产出 artifact digest |
| `deploy-manifest`    | `publish-manifest`     | CD 唯一部署依据（含镜像 digest 指纹）                             |
| `api-image-metadata` | `build-api-image` (PR) | PR 内记录镜像 digest，不 push                                     |

### deploy-manifest 示例

```json
{
  "schemaVersion": 1,
  "gitSha": "abc123...",
  "artifacts": {
    "api": {
      "image": "ghcr.io/xiaolinstar/ai-todo-api@sha256:...",
      "digest": "sha256:..."
    },
    "miniapp": {
      "artifactName": "miniapp-dist",
      "contentSha256": "..."
    }
  },
  "fingerprint": "sha256:..."
}
```

CD 部署前会执行 `scripts/ci/verify_deploy_manifest.py` 校验指纹未被篡改（仅依赖 Python 标准库，VPS / Actions 均可直接调用，无需 pnpm）。

`scripts/` 目录存放**可独立运行的检查与 CI/CD 工具**，刻意不经过 `package.json` 的 pnpm scripts 包装，以便在云原生环境（GitHub Actions、VPS、容器）中直接 `node scripts/...` 或 `python3 scripts/...` 调用，降低对 monorepo 工具链的依赖：

| 脚本                                                | 用途                         | 运行方式                                     |
| --------------------------------------------------- | ---------------------------- | -------------------------------------------- |
| `scripts/ci/smoke-deploy-manifest.mjs`              | CI manifest 工具自检         | `node`                                       |
| `scripts/ci/write-deploy-manifest.mjs`              | CI 发布 deploy-manifest      | `node`（需 CI 环境变量）                     |
| `scripts/ci/write-api-image-metadata.mjs`           | PR 镜像构建元数据            | `node`                                       |
| `scripts/ci/verify_deploy_manifest.py`              | 校验 manifest 指纹           | `python3`（stdlib，VPS/CD 首选）             |
| `scripts/ci/verify-deploy-manifest.mjs`             | 同上（Node 本地对照）        | `node`                                       |
| `scripts/cd/check-deploy-config.mjs`                | CD 部署密钥配置检查          | `node`                                       |
| `scripts/cd/export-manifest-fields.mjs`             | CD manifest 字段导出         | `node`                                       |
| `scripts/cd/resolve-ci-run.mjs`                     | CD 解析 tag / CI run         | `node`                                       |
| `scripts/cd/post-deploy-verify.py`                  | CD 公网拨测 / 黑盒验收       | `python3`                                    |
| `scripts/cd/write-release-report.mjs`               | CD 发布报告                  | `node`                                       |
| `apps/miniapp/scripts/build-wechat-miniprogram.mjs` | 小程序 TS/SCSS 编译检查      | `pnpm --filter @ai-todo/miniapp build:check` |
| `apps/miniapp/scripts/check-wechat-miniprogram.mjs` | 小程序目录/JSON/图标静态检查 | `pnpm check:wechat`                          |
| `apps/miniapp/scripts/clean-wechat-miniprogram.mjs` | 清理本地生成物               | `pnpm clean:wechat`                          |

`apps/api/scripts/` 为 API 容器与运维脚本（Alembic 守卫、数据库 URL、密码轮换等），由 Docker entrypoint 或 `python3 apps/api/scripts/...` 直接调用。

`cd.yml` 需 `permissions.actions: read`，以便手动 CD 根据发布 tag 解析目标 commit，自动查找该 commit 的成功 CI，并下载该 CI 上传的 `deploy-manifest` 制品。

### CD 触发策略

| 工作流 | 触发                                                         |
| ------ | ------------------------------------------------------------ |
| CI     | `push` / PR → `main`（自动）                                 |
| CD     | **仅** `workflow_dispatch`（手动）；**不会**随 push 自动部署 |

日常发布（**推荐**）：先 Run `CD` → `environment=staging` → 填 **`release_tag`** → 验收与浸泡后，再 Run `CD (K8s)` → GitHub Environment `production-k8s`（同一 tag）。晋升门槛见 [staging-production-promotion.md](./releases/staging-production-promotion.md)。

`ci_run_id` 仅用于回滚或救急，见 [v0.2.3-cd-workflow-redesign.md](./releases/v0.2.3-cd-workflow-redesign.md)。

禁止未经设计评审为 CD / CD (K8s) 增加 `push.tags`、`workflow_run` 等自动部署触发。若未来需要自动化发布，必须先重新设计与小程序审核、staging 晋升、DB migration 和 manifest race 的关系。

### CD Job 流程（分支式 DAG）

```text
1 Resolve → 2 Classify → 3 Deploy → 4 Verify
                            ├─ 5a Outcome published     （Verify 通过）
                            ├─ 5c Outcome deploy failed （Deploy 失败）
                            └─ 5b Rollback → 6b Verify after rollback → 7b Outcome not adopted
8 Release report（always，汇合）
```

| 显示名                    | 说明                                                                                |
| ------------------------- | ----------------------------------------------------------------------------------- |
| `1 · Resolve manifest`    | tag / `ci_run_id` → manifest                                                        |
| `2 · Classify release`    | 比较当前线上 `gitSha` 与本次 manifest，识别 app-only / schema-change / infra-change |
| `3 · Deploy`              | SSH；VPS L0 health；写 `previous-success.json`                                      |
| `4 · Verify (public API)` | `CD_PUBLIC_API_URL` 拨测 / 黑盒                                                     |
| `5a · Outcome published`  | 成功分支终点                                                                        |
| `5b–7b`                   | 失败时回滚 + 复验 +「未采纳」                                                       |
| `8 · Release report`      | artifact + Summary                                                                  |

拓扑说明：[releases/v0.2.3-cd-workflow-redesign.md](./releases/v0.2.3-cd-workflow-redesign.md)。实现细节：[releases/v0.2.3-cd-pipeline-plan.md](./releases/v0.2.3-cd-pipeline-plan.md)。

**Workflow 结论**：仅当 `post-deploy-verify` 通过时 CD 为绿；已回滚到旧版时 CD 仍为 **失败**（`outcome: rolled_back`），便于发现「本次发布未采纳」。

### Staging 与 Production

| 项                  | 现状                                                                                                           |
| ------------------- | -------------------------------------------------------------------------------------------------------------- |
| workflow 输入       | Compose CD 可选 `environment: staging`；K8s CD 固定 GitHub Environment `production-k8s`                        |
| GitHub Environments | 已配置 **`staging`** 与 **`production-k8s`**，各自独立 `DEPLOY_*`、`CD_PUBLIC_API_URL` / `CD_LOCAL_HEALTH_URL` |
| 小程序映射          | 体验版 / 预览 / 真机调试 → staging API；正式版 → production API                                                |
| 晋升策略            | **staging Compose 先发布、达标后再 production K8s**（当前人工 checklist；自动化门禁待实现）                    |

策略全文：[staging-production-promotion.md](./releases/staging-production-promotion.md)。环境模板：[env/README.md](./env/README.md)。

`resolve-manifest` 在选 staging 时若 Environment 未配置会打出 warning。

### L2 清单（GitHub Environments）

**现状：仓库级没有任何 Secrets / Variables。** 部署配置全部在三个 GitHub Environment 里，键名相同、值按部署面不同：

| GitHub Environment | 用途                                                  | 当前配置                                                                                       |
| ------------------ | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `staging`          | Compose CD（`CD` workflow，`environment=staging`）    | Variables `DEPLOY_*`、`CD_PUBLIC_API_URL`、`DEPLOY_BACKEND`、`K8S_*`；Secret `DEPLOY_PASSWORD` |
| `production-k8s`   | 当前生产发布入口（`CD (K8s)` / `DB Migration (K8s)`） | 同上 + `CD_LOCAL_HEALTH_URL`；Secret `DEPLOY_PASSWORD`                                         |
| `production`       | 旧 Compose 生产 / 回退参考，不作为当前发布入口        | 同 staging；Secrets `DEPLOY_PASSWORD`、`CD_SMOKE_PAT`                                          |

**不要**把 `DEPLOY_*` 放回仓库级 Secrets / Variables：ai-todo 属于 dev-standards 的 `application` 类，L2 作用域是 GitHub Environment（ADR-0009）。真源与同步流程见 [env/github-environments.md](./env/github-environments.md)，L0 模板见 `docs/env/github/<environment>/{variables,secrets}.env.example`。

#### A. GitHub Environment（Actions 用，不在 VPS 上配置）

| 键                                                      | 类型              | 必填   | 说明                                                 |
| ------------------------------------------------------- | ----------------- | ------ | ---------------------------------------------------- |
| `DEPLOY_HOST`                                           | Variable          | 是     | VPS IP 或 SSH 主机名                                 |
| `DEPLOY_USER`                                           | Variable          | 是     | SSH 用户名                                           |
| `DEPLOY_PORT`                                           | Variable          | 否     | 默认 22                                              |
| `DEPLOY_PATH`                                           | Variable          | 否     | 默认 `$HOME/AgentProjects/ai-todo`                   |
| `DEPLOY_PASSWORD`                                       | Secret            | 二选一 | SSH 登录密码（当前默认）                             |
| `DEPLOY_SSH_KEY`                                        | Secret            | 二选一 | SSH 私钥全文；同时存在时优先密钥                     |
| `DEPLOY_BACKEND`                                        | Variable          | 是     | `compose` / `k8s`                                    |
| `CD_PUBLIC_API_URL`                                     | Variable          | 是     | 公网 API 基址，如 `https://xingxiaolin.cn`           |
| `CD_LOCAL_HEALTH_URL`                                   | Variable          | 否     | 切流前的本机探活（K8s NodePort 等）；Compose 留空    |
| `K8S_OVERLAY` / `K8S_NAMESPACE` / `K8S_REGISTRY_MIRROR` | Variable          | k8s 时 | `DEPLOY_BACKEND=k8s` 时读取                          |
| `GHCR_DEPLOY_USER` / `GHCR_DEPLOY_TOKEN`                | Variable / Secret | 否     | 私有 GHCR 才需要；未配置时用 `github.token`          |
| `CD_SMOKE_PAT`                                          | Secret            | 否     | 需登录态的 post-deploy 黑盒（`/v1/me`、`/v1/today`） |

workflow 对 `DEPLOY_HOST` / `DEPLOY_USER` / `DEPLOY_PORT` / `DEPLOY_PATH` / `CD_PUBLIC_API_URL` 写的是 `vars.X || secrets.X`，历史遗留的 Secret 仍可读，但**新配置一律用 Variable**。同名键在 Environment 与仓库级各有一份时 Environment 覆盖仓库级——不要在两处重复定义。

`CD_PUBLIC_API_URL` / `CD_SMOKE_PAT` **不要**写入 VPS 的 `.env.production`。

#### B. VPS 生产机 → `apps/api/.env.production`（API 容器运行时）

| 变量                                      | 必填 | 说明                              |
| ----------------------------------------- | ---- | --------------------------------- |
| `POSTGRES_PASSWORD`                       | 是   | 数据库密码                        |
| `AI_TODO_ALLOW_DEV_AUTH`                  | 是   | 必须为 `false`                    |
| `AI_TODO_WECHAT_APP_ID`                   | 是   | 小程序 AppID                      |
| `AI_TODO_WECHAT_APP_SECRET`               | 是   | 小程序 AppSecret                  |
| `AI_TODO_PUBLISH_PORT`                    | 否   | 默认 `8082`（网关反代目标）       |
| `AI_TODO_RELEASE_TAG` / `AI_TODO_GIT_SHA` | 否   | CD 部署时由脚本注入，一般不用手改 |

微信模板 ID、镜像站等见 `apps/api/.env.production.example`。

#### C. xiaolin-gateway（证书 / 域名，与 ai-todo 仓库 Secrets 无关）

证书文件在网关服务器 `app/ai-todo/cert/`，不在 GitHub Secrets 里。

脚本：`scripts/cd/post-deploy-verify.py`、`scripts/cd/write-release-report.mjs`。

`scan-node` 也会运行 `scripts/ci/smoke-deploy-manifest.mjs`，用临时 manifest 覆盖 `write-deploy-manifest.mjs` + `verify-deploy-manifest.mjs`，确保 CI/CD 脚本本身在 PR 阶段就能被发现问题。

CD 在部署前运行 `classify-release`：读取目标环境公网 `/v1/health` 的当前 `gitSha`，与本次 manifest `gitSha` 做 diff。若发现 Alembic migration 变更，Actions Summary 与 release report 会提示生产备份，以及“应用回滚不会自动回滚 PostgreSQL schema/data”的边界。

## CD 与多环境

| 环境           | GitHub Environment | 触发方式                                      | L2（Environment 内）                                                         |
| -------------- | ------------------ | --------------------------------------------- | ---------------------------------------------------------------------------- |
| **staging**    | `staging`          | `CD` workflow，选择 staging                   | Variables `DEPLOY_*`、`CD_PUBLIC_API_URL`、`K8S_*`；Secret `DEPLOY_PASSWORD` |
| **production** | `production-k8s`   | `CD (K8s)` workflow                           | 同上 + `CD_LOCAL_HEALTH_URL`                                                 |
| production old | `production`       | Compose 旧生产 / 回退参考，不作为当前发布入口 | 同 staging；Secrets `DEPLOY_PASSWORD`、`CD_SMOKE_PAT`                        |

API 运行时环境文件按 `.env` → `.env.local/.env.staging/.env.production` 顺序加载，环境专属文件覆盖公共默认值。模板与 `gh secret set --env ...` 示例见 [env/README.md](./env/README.md)。

## 外部存活探活

定期公网存活检查由 xiaolin-gateway 的 `uptime.yml` 负责（`GET /healthz`）。本仓库的 CD `post-deploy-verify` 仍在每次部署后验收 `/v1/health` 与 `/v1/health/db`。详见 [ops-observability.md](./ops-observability.md)。

**手动触发 CD**（workflow_dispatch）时若缺少部署配置，`scripts/cd/check-deploy-config.mjs` 会 **失败并提示**，避免误以为已部署。

启用 Compose `CD` 前，在**目标 GitHub Environment**（`staging` / `production`；不是仓库级）配置：

| 键                  | 类型     | 说明                                                                                            |
| ------------------- | -------- | ----------------------------------------------------------------------------------------------- |
| `DEPLOY_HOST`       | Variable | VPS IP 或域名                                                                                   |
| `DEPLOY_USER`       | Variable | SSH 用户名（如 `ubuntu`）                                                                       |
| `DEPLOY_PORT`       | Variable | 可选，默认 22                                                                                   |
| `DEPLOY_PATH`       | Variable | 可选：服务器上仓库路径，默认 `$HOME/AgentProjects/ai-todo`                                      |
| `DEPLOY_PASSWORD`   | Secret   | SSH **登录密码**（当前默认）                                                                    |
| `DEPLOY_SSH_KEY`    | Secret   | 可选：**SSH 私钥全文**（`-----BEGIN ... PRIVATE KEY-----`），**不是**登录密码；二选一，优先密钥 |
| `GHCR_DEPLOY_TOKEN` | Secret   | 可选：自定义拉取 GHCR 镜像的 PAT；未配置时 CD 使用本次 workflow 的短期 `github.token`           |

设置方式（GitHub Settings → Environments，或 CLI）：

```bash
gh variable set DEPLOY_HOST --env staging --body <vps-ip>
gh secret set DEPLOY_PASSWORD --env staging
```

本地 IaC 同步（`~/.config/xiaolinstar/ai-todo/github/<environment>/`）见 [env/github-environments.md](./env/github-environments.md)。

若曾把服务器密码误填进 `DEPLOY_SSH_KEY`，请 **删除该 Secret**，改用 `DEPLOY_PASSWORD` 存密码，或按下方生成专用部署密钥。

**备选：部署专用 SSH 密钥**（在本地执行一次）：

```bash
ssh-keygen -t ed25519 -C "github-actions-ai-todo" -f ~/.ssh/ai_todo_deploy -N ""
cat ~/.ssh/ai_todo_deploy.pub   # 追加到服务器 ~/.ssh/authorized_keys
# GitHub Environment Secret DEPLOY_SSH_KEY ← 粘贴 ~/.ssh/ai_todo_deploy 私钥全文
```

Compose `CD` 手动参数：

- `environment`：当前日常只使用 `staging`；`production` 是旧 Compose 生产/回退入口，不作为当前生产发布路径。
- `ci_run_id`：可选。仅在回滚或明确指定某次 CI 时填写；该 CI 必须产出 `deploy-manifest`。
- `release_tag`：日常发布必填，例如 `v0.1.1`。这是运行参数，不是触发事件；CD 会解析 tag 指向的 commit，并查找该 commit 对应的成功 CI。
- `deploy_mode`：VPS 部署策略（见下表）

Staging 日常发布时通常只需要：

1. 在 GitHub Actions 打开 `CD` workflow。
2. 点击 `Run workflow`，`Use workflow from` 选择 `main`（只表示使用最新 CD 工作流定义，不表示部署 main 最新 commit）。
3. `environment=staging`，`release_tag=v0.1.1`，`ci_run_id` 留空，`deploy_mode=auto`。
4. CD 会解析 `v0.1.1` 指向的 commit，自动查找该 commit 对应的最新成功 `CI` push run，下载 `deploy-manifest` 并部署到 staging Compose。

Production 日常发布使用 `CD (K8s)` workflow，填写同一 `release_tag` 或 `ci_run_id`，由 `production-k8s` Environment 提供部署变量。

只有在手动回滚时，才填写要恢复版本对应的旧 `ci_run_id`。

### VPS 部署策略（`deploy_mode`）

| 模式             | 行为                                                                             | 适用场景                     |
| ---------------- | -------------------------------------------------------------------------------- | ---------------------------- |
| **auto**（默认） | 先 `docker pull` manifest 中的 digest 镜像；仅 pull 失败时 **自动 server-build** | 手动生产 CD、国内 VPS        |
| **pull**         | 仅 pull，不兜底 build                                                            | 网络稳定、需严格 digest 部署 |
| **server-build** | 跳过 pull，在 VPS `docker compose build`（仍校验 manifest 指纹与 `gitSha`）      | GHCR 长期不可达时的明确选择  |

环境变量（CD SSH 脚本或服务器手动部署均可覆盖）：

| 变量                                   | 默认                               | 说明                                                                |
| -------------------------------------- | ---------------------------------- | ------------------------------------------------------------------- |
| `AI_TODO_DEPLOY_MODE`                  | `pull`                             | `pull` / `server-build`                                             |
| `AI_TODO_DEPLOY_FALLBACK_SERVER_BUILD` | `true`（auto 时）                  | pull 失败后是否 server-build；compose 启动/health 失败不会 fallback |
| `AI_TODO_HEALTH_WAIT_SECONDS`          | `90`（CD）/ `120`（脚本默认）      | 启动后等待 health/db 的最长时间                                     |
| `AI_TODO_PULL_RETRIES`                 | `2`（CD）                          | `docker pull` 重试次数                                              |
| `AI_TODO_PULL_TIMEOUT_SECONDS`         | `180`（CD）                        | 单次 pull 最长秒数（`timeout` 命令）                                |
| `AI_TODO_PULL_SKIP_CANONICAL_FALLBACK` | `false`（CD）                      | 镜像站失败后是否跳过官方 `ghcr.io` 回退                             |
| `AI_TODO_PULL_REGISTRY_MIRROR`         | `ghcr.nju.edu.cn`（CD + 脚本默认） | public GHCR 的 NJU 加速；`none` 禁用                                |

CD workflow SSH **`command_timeout` 为 10m**：镜像站 pull 失败后默认再尝试官方 `ghcr.io`；若也失败，`auto` 模式才进入 **server-build** 兜底。需要极快失败时可设置 `AI_TODO_PULL_SKIP_CANONICAL_FALLBACK=true`。

server-build fallback 只用于镜像拉取失败。若镜像已拉取成功，但 `docker compose up`、容器启动或 health/db 失败，CD 会直接进入应用回滚，不会再在 VPS 上构建一次。

**无需为 CD 单独改 `.env.production`**：workflow 会通过 SSH 注入 `AI_TODO_PULL_REGISTRY_MIRROR=ghcr.nju.edu.cn` 等变量。仅在 **服务器手动** 执行 `remote-deploy.sh` / `deploy-from-manifest.sh` 且不走 CD 时，才建议在 `.env.production` 写上镜像站（或不写，使用脚本默认 `ghcr.nju.edu.cn`）。

CD SSH 仅做 `git pull` 后执行 `apps/api/deploy/cd-bootstrap.sh`（bash 脚本，含 `case` 与 NJU 镜像默认值）。勿在 workflow 内联 `case … esac`：VPS 默认 **zsh** 或 YAML 缩进会导致 `parse error near ';'`。

`.deploy/current.json` 会记录 `deployMode`：`pull`、`server-build` 或 `server-build-fallback`，回滚时按上一模式的策略恢复。

### 镜像拉取与 server-build 误判

经 NJU 等镜像站拉取并 `docker tag` 到 `ghcr.io/...@sha256:…` 后，`RepoDigests` 可能**不含** `ghcr.io` 前缀，旧逻辑会判定 digest 校验失败并误触发 **server-build-fallback**。现改为：

- 按 `sha256:<hex>` 匹配任意 `RepoDigests` 条目；
- 若 `RepoDigests` 为空但 ref 为 digest-pinned，则信任本地镜像；
- 本地已有目标 digest 时**跳过 pull**，避免重复拉取后仍 fallback。
- NJU 拉取成功后 **不能** `docker tag` 两个 `@sha256:` 互指；compose 改用 **镜像站同名 digest**（`ghcr.nju.edu.cn/...`），与 manifest digest 一致。

### 部署脚本与 Python 版本

VPS 上 `deploy-from-manifest.sh` 等通过 **`/usr/bin/python3`** 写 `.deploy/*.json`。若系统为 **Python 3.10**，须使用 `timezone.utc`（已修复）；**不要**依赖 3.11 的 `datetime.UTC`。API **容器内**仍为 Python 3.11（见 Dockerfile）。

配置如何进入 API 容器（与 CD 环境变量区别）见 [deploy.md](./deploy.md#配置如何进入-api-容器)。

**已遇到问题汇总（现象 / 原因 / 修复 / 预防）**：[deploy-troubleshooting.md](./deploy-troubleshooting.md)。

### VPS 磁盘：API 镜像保留与清理

| 机制                               | 说明                                                          |
| ---------------------------------- | ------------------------------------------------------------- |
| `.deploy/image-retention.json`     | 每次部署成功记录最近 N 个 `api` digest（默认 **3**）          |
| `deploy/prune-container-images.sh` | 删除不在保留列表中的 `ai-todo-api` 镜像（跳过正在运行的容器） |
| `docker image prune -f`            | 清理 dangling 层                                              |

环境变量：`AI_TODO_IMAGE_RETENTION`（默认 3）。**不**清理 `postgres:16-alpine` 等其它镜像。

### server-build 时的 apt 加速

VPS `docker compose build` 通过 `APT_MIRROR`（`docker-compose.prod.yml` 默认 `mirrors.tencent.com`）替换 Debian 源；CI 构建镜像不传该参数，仍用官方源。

## 私有 GitHub 仓库 + 公开 GHCR 包

**可以。** 代码仓库可见性与容器包可见性是分开的：

| 资源                                  | 推荐设置    | 说明                                                                                              |
| ------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------- |
| GitHub 仓库 `ai-todo`                 | **Private** | 源码与 Actions 日志仍受仓库权限保护                                                               |
| GHCR 包 `ghcr.io/<owner>/ai-todo-api` | **Public**  | VPS 可匿名或弱认证拉取；可选用 [NJU GHCR 镜像](https://doc.nju.edu.cn/books/e1654/page/ghcr) 加速 |

将容器包改为 Public 的步骤（需包 Owner 权限）：

1. 打开 `https://github.com/users/<owner>/packages/container/ai-todo-api/settings`
2. **Change visibility** → **Public**
3. （可选）手动部署时在 VPS `.env.production` 设置 `AI_TODO_PULL_REGISTRY_MIRROR=ghcr.nju.edu.cn`；**CD 已自动注入，不必改**

注意：

- CI 仍用 `GITHUB_TOKEN` **push** 镜像（需 `packages: write`），与 VPS **pull** 权限无关。
- 公开包意味着他人可 `docker pull` 该镜像（通常可接受运行时镜像；**Secrets 仍在 `.env.production`，不在镜像内**）。
- 若保持 GHCR **Private**，VPS 仍需 `GHCR_DEPLOY_TOKEN`（`read:packages` PAT）或 CD 传入的 token；**无法**使用 NJU 等公共缓存站。

## VPS 前置条件（CD 路径）

1. 仓库 clone 路径与 `DEPLOY_PATH` 一致
2. `.env.production` 已配置
3. **GHCR 拉取**（`deploy_mode` 为 `pull` / `auto` 时）
   - 公开包：可不配置 `GHCR_DEPLOY_TOKEN`（建议仍配置以应对 rate limit）
   - 私有包：`GHCR_DEPLOY_TOKEN`（`read:packages` PAT）+ 可选 `GHCR_DEPLOY_USER`
4. Docker Compose ≥ 2.20（支持 `image` + `--no-build` 部署）

### 国内 VPS：GHCR 拉取（可选镜像加速）

默认 **直连 `ghcr.io`**。manifest 与 `.deploy/current.json` 始终记录 canonical 地址 `ghcr.io/...@sha256:...`。

| 配置                                           | 说明                                                        |
| ---------------------------------------------- | ----------------------------------------------------------- |
| （默认，留空）                                 | 私有 GHCR：`docker login ghcr.io` 后按 manifest digest pull |
| `AI_TODO_PULL_REGISTRY_MIRROR=ghcr.nju.edu.cn` | 仅适用于 **public** GHCR 包                                 |

参考：[NJU GHCR 镜像说明](https://doc.nju.edu.cn/books/e1654/page/ghcr)

部署入口：`apps/api/deploy/remote-deploy.sh`

- CD 进入 `DEPLOY_PATH` 后会先 `git pull --ff-only origin main`，确保服务器部署脚本与 GitHub `main` 一致；若服务器目录有分叉或无法快进，会失败并停止部署。
- 设置 `AI_TODO_DEPLOY_MANIFEST` → `deploy-from-manifest.sh`（默认 pull；失败可 fallback server-build）
- 未设置 manifest → 本地应急 `docker compose up -d --build`

manifest 部署路径会在远端执行这些硬性检查：

- `python3` 与 `docker compose` 可用
- `.env.production` 存在
- `AI_TODO_ALLOW_DEV_AUTH=false`
- `AI_TODO_WECHAT_APP_ID` / `AI_TODO_WECHAT_APP_SECRET` 已填写
- `/v1/health` 可访问
- `/v1/health/db` 返回 `status: ok`、`identitiesTable: true`、`usersHasUsername: true`

部署成功后，服务器仓库目录会写入 `.deploy/current.json`，记录当前 `gitSha`、API 镜像 digest、manifest fingerprint、CI run id 和部署时间，便于排查线上实际版本。

### 回滚路径

Compose manifest 部署会在替换 API 后**轮询** `/v1/health` 与 `/v1/health/db`。K8s `CD (K8s)` 只发布 API / worker，并验证健康检查；Alembic migration 已拆到 `DB Migration (K8s)`。若新版本启动或健康检查失败，脚本会读取部署前的 `.deploy/current.json`，自动执行应用层回滚：

1. `git reset --hard <previous gitSha>`
2. 按上一版 `deployMode` 恢复：`pull` → 重新 pull digest；`server-build*` → `compose build`
3. 重新执行 health/db 检查
4. 成功后把 `.deploy/current.json` 写成 `status: rolled_back`

这个回滚恢复的是**应用代码 + 容器镜像**，不会回滚 PostgreSQL volume / PVC 内已经执行过的数据库迁移。因此数据库变更必须遵守向前兼容迁移：先 expand，再 deploy/backfill，最后 contract。破坏性 schema 变更不能和应用发布绑在一次不可回滚的部署里。

数据库迁移规范见 [database-migrations.md](./database-migrations.md)。CI 的 `scan-api` 会运行 `apps/api/scripts/check_alembic_migrations.py`，阻止基线之后新增 migration 直接包含删表、删列、改非空、改类型等高风险操作。
生产 PostgreSQL volume 的备份、恢复和迁移操作见 [ops-postgresql-data.md](./ops-postgresql-data.md)。

手动回滚方式：触发 `CD` workflow，并传入要恢复的旧 `ci_run_id`。CD 会下载该次 CI 的 `deploy-manifest`，校验 fingerprint 后按旧镜像 digest 部署。只有在 GitHub Actions 不可用时，才使用服务器上的本地应急部署。

## Node.js 24（Actions 运行时，零弃用告警）

**要求：** CI/CD/Monitor 工作流完成时，Annotations 中不得出现 `Node.js 20 is deprecated` 类告警。仅设置 `FORCE_JAVASCRIPT_ACTIONS_TO_NODE24=true` **不够**——仍会告警；须使用声明 `using: node24` 的 action 版本。

工作流顶层统一：

```yaml
env:
  FORCE_JAVASCRIPT_ACTIONS_TO_NODE24: true
  NODE_VERSION: "24"
```

当前 pin（均 node24 runtime，2026-06 复核）：

| Action                       | 版本                  |
| ---------------------------- | --------------------- |
| `actions/checkout`           | `@v6`                 |
| `gitleaks/gitleaks-action`   | `@v3`（v2 仍 node20） |
| `actions/setup-node`         | `@v5`                 |
| `actions/setup-python`       | `@v6`                 |
| `actions/upload-artifact`    | `@v6`                 |
| `actions/download-artifact`  | `@v7`                 |
| `pnpm/action-setup`          | `@v5`                 |
| `docker/setup-buildx-action` | `@v4`（v3 仍 node20） |
| `docker/login-action`        | `@v4`                 |
| `docker/build-push-action`   | `@v7`                 |

排查：若仍出现 node20 告警，在 job 摘要搜索 `The following actions`，逐项升到 node24 版本；`appleboy/*` 为 composite（shell），通常不触发此类告警。

## 为何不用 `.github/actions/`？

此前 `setup-node-pnpm` composite action 仅为复用 `pnpm install`。流水线拆细后各 job 步骤不同，**内联 `pnpm/action-setup` + `setup-node` 更清晰**，已删除该 composite action。

若未来多个工作流需要完全相同步骤，可再提取为 [reusable workflow](https://docs.github.com/en/actions/sharing-automations/reusing-workflows)（比 composite 更适合跨工作流共享）。

## 本地对照命令

```bash
# 等同 CI scan + build + test
pnpm typecheck && pnpm lint && pnpm format:check && pnpm typecheck:wechat && pnpm check:wechat
cd apps/api && python3 -m ruff check src tests && python3 -m pytest -q
cd apps/api && python3 scripts/check_alembic_migrations.py
pnpm --filter "./packages/*" --filter "@xiaolinstar/ai-todo-cli" -r build
pnpm build:wechat:check

# manifest 工具自检
node scripts/ci/smoke-deploy-manifest.mjs
```
