# Orbit for macOS

桌面版运行现有 Orbit 工作台。macOS 应用包包含 Electron、工作台静态资源、独立 Node 可执行文件，以及 BFF、Agent Runtime、Skill Registry 和内置技能。首版按构建机架构打包，本机产物为 Apple Silicon 版本。

## 构建和验证

在 Mac 上安装 Node.js 22.13 或更高版本、pnpm 10.18.3。项目根目录执行以下命令。

```bash
pnpm install --frozen-lockfile
pnpm build:desktop
pnpm --filter orbit-desktop test
pnpm test:desktop
```

Apple Silicon 产物位于 `apps/desktop/dist/Orbit-darwin-arm64/Orbit.app`。在 Finder 双击打开。首次使用时在「设置 → 模型配置」添加连接。空间内的 CSV 沙箱任务还需要 Docker、已有的 CSV 镜像以及 `ORBIT_AGENT_SPACE_IMAGE_ID` 和 `ORBIT_AGENT_SPACE_OCI_RUNTIME`。通过 Finder 启动时，可将这些可选运行参数放在桌面工作目录的 `.env` 中。应用包使用 ad hoc 签名，适用于本机试用。Apple Developer ID 签名和公证留待分发阶段。

## DMG 安装

```bash
pnpm build:desktop:dmg
pnpm test:desktop:dmg
```

Apple Silicon 镜像生成在 `apps/desktop/dist/Orbit-<版本>-macos-arm64.dmg`。双击打开 DMG，将 `Orbit.app` 拖到同窗口中的 `Applications`，再弹出镜像并从「应用程序」打开 Orbit。更新本机试用版时先按 `⌘Q` 退出 Orbit，再替换旧应用。现有工作区保存在应用包之外。镜像内的应用使用本机试用版的 ad hoc 签名，公开分发需要 Developer ID 签名和公证。

## 窗口布局和退出

点红色关闭按钮或按 `⌘W` 会关闭窗口。本机服务及已提交的后台任务继续运行，点击 Dock 中的 Orbit 图标可重新打开工作台。使用 `⌘Q` 或从 Orbit 菜单选择退出，应用会等待正在进行的工作区备份或恢复，再停止本机服务。

Orbit 在关闭窗口或正常退出时保存普通窗口的位置和大小，重开时恢复。外接显示器断开后，原布局若已完全移出当前屏幕，窗口会回到主屏。屏幕工作区变小时，恢复后的窗口会适配可见范围并保留最小可用尺寸。

## GitHub 验证

[Workbench checks](../../.github/workflows/workbench-checks.yml) 会在工作台相关代码推送或提交拉取请求时，用同一次提交验证 Web 和 macOS。Web 在 Linux 上构建并运行单元测试，桌面端在 Apple Silicon runner 上打包并运行应用 smoke。安装验收以只读方式挂载 DMG，将应用复制到测试专用目录，弹出镜像后验证签名并启动工作台。

## 架构

```mermaid
flowchart LR
    Mac[Finder / Dock] --> Shell[Electron 主进程]
    Shell --> Window[隔离的 Chromium 窗口]
    Shell -->|子进程和 IPC| Node[随包 Node 进程]
    Window -->|同源 HTTP / SSE| BFF[BFF 与静态工作台]
    Node --> BFF
    Node --> Registry[Skill Registry]
    Node --> Runtime[Agent Runtime / Mastra]
    BFF --> Registry
    BFF --> Runtime
```

- `src/main.mjs` 管理单实例、启动握手、故障提示及退出。启动时先显示进度状态，子进程就绪后进入工作台。后台或窗口进程异常退出时，可从系统提示重启应用，并查看服务日志位置。
- `src/window.mjs` 配置独立窗口和隔离会话。渲染器使用普通 Web API。同源请求由主进程附加本次启动的访问凭据。外部 HTTP(S) 链接交给默认浏览器。
- `src/services.mjs` 按 Registry、Runtime、BFF 的顺序装配现有服务。各服务只监听 `127.0.0.1`，Registry 和 Runtime 使用各自的服务凭据。BFF 用同一个端口提供静态资源、产品 API 和 SSE，端口保存在桌面数据目录。退出时主进程断开 IPC，后台关闭监听、释放连接和存储。超时后主进程回收子进程。
- `src/local-http.mjs` 在 BFF 路由之前校验桌面窗口访问。Runtime 只有固定的主助手回调入口，继续使用现有服务身份和回合授权。SaaS 与开发 Web 的入口沿用各自现有配置。
- `scripts/package-mac.mjs` 通过 pnpm 部署生产依赖，用同一个 Node 版本构建和运行 SQLite、LibSQL 原生模块。Electron 只加载窗口宿主代码。

## 本机数据

默认目录是 `~/Library/Application Support/Orbit Workbench/`。`workspace/` 存工作台数据库、对话、技能和模型连接，`services.log` 存最新后台日志，达到 5 MiB 后滚动到 `services.log.1`，保留上一份。旧版较大的日志会在首次轮换时完整归档一次。升级可替换 `.app`。桌面版使用单独的数据目录，首次启动会创建新的工作台数据。需要迁移旧工作台时，先停止源服务，再确认要迁移的配置、数据库和模型凭据文件。

在「设置 → 系统」可以分别检查 BFF、Agent Runtime 与 SSE 状态，也可以查看并打开应用当前使用的数据目录和服务日志。应用以当前配置目录为准。

### 工作区备份

在「设置 → 系统 → 工作区备份」点击「创建备份」，选择工作区以外的保存位置。先保存编辑并结束任务。桌面服务会短暂停止，写完并校验后重新启动。备份是一个可移动的文件夹，包含 `orbit-backup.json` 文件清单和 `workspace/` 副本。清单最大 32 MiB。可通过「校验备份」重新检查文件集合、大小和摘要。

备份覆盖产品数据库、Agent 和 Workflow 版本、聊天记录、本机 Skill 及内嵌技能仓库。模型连接保留配置与引用，API Key 及其密钥文件、`.env`、日志和 Chromium 本地状态不随备份复制。对话和技能正文仍是工作区数据，请将备份保存在可信位置。恢复后配置模型密钥；使用旧模型引用的固定发布版本可能需要重新绑定并发布。

在同一面板点击「恢复工作区」，选择含 `orbit-backup.json` 的备份目录。Orbit 校验备份副本并显示备份信息，确认后才重启本机服务并切换。完成时会重新加载工作台，并显示原工作区的保留路径 `workspace-before-restore-*`。若备份中的服务数据无法启动，Orbit 会切回原工作区。也可以在隔离配置中使用备份：将校验通过的 `workspace/` 复制到空配置目录，再用 `--user-data-dir=/绝对路径` 启动。

桌面 smoke 在临时配置目录打开实际打包的 `.app`。它覆盖首次添加模型、连接测试、模型拒绝与取消后的恢复、主助手工具、Agent 版本发布试跑、Workflow 发布运行和画布导入导出、技能同步下载和安装、后台访问边界、系统诊断、备份、应用内恢复与隔离恢复、单实例、关闭窗口后的后台执行和 Dock 重开、窗口布局恢复、崩溃提示及重开恢复历史。模型响应来自本地协议测试服务。

已有 CSV 容器镜像时，可在同一轮验证实际 Docker 执行和下载的 CSV 结果。

```bash
ORBIT_AGENT_SPACE_IMAGE_ID=$(docker image inspect orbit-agent-space-csv:dev --format '{{.Id}}') \
ORBIT_AGENT_SPACE_OCI_RUNTIME=runc pnpm test:desktop
```
