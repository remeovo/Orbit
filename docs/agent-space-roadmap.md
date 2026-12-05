# Agent 空间开发路线

首版交付个人拥有、可协作的独立空间。没有加入组织的用户也能登录。一个空间可以加入多个自己创建并发布的 Agent，每次运行选择一个 Agent。用户自行配置模型，运行使用 Agent 发布时绑定的模型修订。

| 顺序 | 交付 | 验收 |
| --- | --- | --- |
| 1 | 个人登录、模型连接与 Agent 发布 | 无组织的 OIDC 账号能登录，自行保存模型 API Key 并发布 Agent |
| 2 | 空间和成员角色 | Owner 按同一 IdP 的账号 ID 分配 Viewer、Editor 和 Runner。Viewer 可查看和下载，Editor 可上传，Runner 可运行。Owner 管理成员和 Agent 版本 |
| 3 | CSV 到报表 | 用户选一份本期 CSV 和可选的上期 CSV。Agent 根据任务和列名生成参数，固定 Python 完成汇总或环比 |
| 4 | 产物复用、删除与恢复 | 产物可下载或用于下一次任务。Owner 确认 Agent 的删除申请后，文件进入回收站 |
| 5 | 隔离与部署验收 | 复验跨空间访问、撤权、重复提交、进程中断、备份还原和容器回收 |

组织空间和 Workflow 属于后续版本。届时按组织成员资格和创建权限提供归属选择。

~~~mermaid
flowchart LR
  U[选择 Agent 和文件] --> B[BFF 校验权限并登记运行]
  B --> S[临时容器检查 CSV]
  S --> M[用户模型根据列名生成处理参数]
  M --> P[固定 Python 在临时容器计算]
  P --> R[BFF 保存产物和运行结果]
~~~

个人和组织租户分别命名。空间文件、成员和运行都由空间 ID 约束。协作者执行时使用 Owner 已加入空间的发布版本及其模型额度，运行记录保留实际发起人。应用将结果提交与成功状态写在同一 SQLite 事务里。同一请求 ID 重试返回原运行，进程重启后中断的运行标为失败。单个 CSV 上限 128 KiB，每空间最多 100 份文件（含回收站）。

## 分步验收记录

**第 1 步已通过隔离环境验收。** 使用真实 Keycloak 和 OpenBao，从无组织账号登录开始，通过 BFF 保存个人 API Key、创建 Agent 并发布版本。验证另一账号无法读取和引用该模型，以及 OpenBao 写入凭据无法读取密钥，独立读取凭据可以按固定版本读取。模型供应商调用在运行阶段验收。

复验命令为 `pnpm exec node scripts/run-openbao-smoke.mjs --personal`。第一阶段提交为 `2a1413d`。

**第 2 步已通过空间权限验收，待用户确认。** BFF smoke 使用独立的登录会话验证空间默认私有、两个空间分别授权、Owner 只能绑定自己的已发布 Agent，以及 Viewer、Editor 和 Runner 的读取、上传、运行权限。用同一会话复验降权和撤权立即生效。Chrome 验证成员降权后刷新会更新页面权限，移除后刷新会清除详情和空间列表项。

复验使用 `pnpm --filter agent-bff test test/smoke/agent-space-members.test.ts`。设置 `ORBIT_BROWSER_EXECUTABLE` 可一并运行 Chrome 场景，先执行 `pnpm build` 生成页面构建产物。Runner 测试使用受控 Agent 响应检查运行入口的授权，实际 CSV 执行属于第 3 步。

**第 3、4 步已通过隔离环境验收。** 使用真实 Keycloak、OpenBao、Agent Service 和 Docker 容器，供应商响应由本地 HTTPS 协议测试服务提供。验证自配模型调用、汇总、历史产物复用和环比，坏 CSV 保留原件且不生成产物，删除须由 Owner 批准且可从回收站恢复。两期大额报表的环比结果为 10.00%，分组仍可正确匹配。Chrome 单独验证了页面上传、运行和下载。

构建 CSV 镜像后，将镜像 ID 设置为 `ORBIT_AGENT_SPACE_TEST_IMAGE_ID`，运行 `pnpm exec node scripts/run-openbao-smoke.mjs --space-run`。

**第 5 步的本机验证已通过，目标环境验收待完成。** 在模型请求挂起时重启 BFF，验证上游连接及时关闭，原运行标记为中断且没有产物，重新发起可成功生成报表。已生成报表、恢复的文件和运行记录仍可读取，未授权账号仍被拒绝。SQLite 拒绝缺少空间表的备份。Docker 回收测试确认只清理当前部署的残留容器。本机使用 runc 和本地模型协议测试服务。

## 隔离环境启动

1. BFF 设置 `BFF_SAAS_PERSONAL_ACCESS=restricted`。IdP 需支持无组织用户完成 OIDC 登录。现有组织用户可通过归属选择进入个人工作台。
2. 模型沿用现有 OpenBao 配置和模型出口。BFF 额外设置 `OPENBAO_PERSONAL_MODEL_TOKEN_FILE`，仅授予个人数据路径的创建权限。Agent 执行 Token 需要读取这个路径。路径格式为 `personal/<sha256(JSON.stringify([issuer, tenantId]))>/models/<随机凭据名称>`。更新模型连接时重新输入 API Key，已有发布版本继续引用原模型修订。
3. 执行 `docker build -t orbit-agent-space-csv:dev ops/agent-space`，从 `docker image inspect` 取得镜像 ID。Agent 设置 `ORBIT_AGENT_SPACE_IMAGE_ID` 和 `ORBIT_AGENT_SPACE_OCI_RUNTIME=runsc`。本地开发可用 `runc` 验证固定程序。
4. Agent 继续启用 `AGENT_SAAS_MODEL_ACCESS=restricted`、`MODEL_CONTROL_BASE_URL` 和现有的 OpenBao 执行凭据。容器由单机 Agent 管理，启动时回收残留容器。
5. 在同一维护窗口备份产品 SQLite 和 OpenBao。恢复后验证原账号仍可下载产物、用原发布版本发起运行，且其他空间仍无法访问文件。

对外开放前，在目标 Linux 主机验证 runsc、网络关闭、资源限制和异常退出回收，并用目标 IdP、OpenBao 和真实模型连接完成一次浏览器闭环。
