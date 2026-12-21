import { invalidateSpaceWorkflowData } from "./space-workflow-invalidation.js";
import { Inject, Injectable } from "@nestjs/common";
import type { SpaceWorkflowBinding, SpaceWorkflowVersionPage } from "@orbit/runtime-contracts";
import { OrganizationOperationsService } from "../identity/organization-operations.service.js";
import { WorkflowDatabase } from "../storage/workflow-database.js";
import { AgentSpaceAccess, AgentSpaceError } from "./agent-space-access.js";
import { spaceText } from "./agent-space-input.js";

const fields = `v.workflow_id as workflowId, v.id as versionId, v.version,
  coalesce(nullif(trim(json_extract(v.content_json,'$.metadata.name')), ''), '工作流 v' || v.version) as name`;
const pageSize = 30;

/** 管理组织空间与不可变 Workflow 版本之间的资源授权。 */
@Injectable()
export class OrganizationSpaceWorkflows {
  constructor(@Inject(WorkflowDatabase) private readonly storage: WorkflowDatabase,
    @Inject(AgentSpaceAccess) private readonly access: AgentSpaceAccess,
    @Inject(OrganizationOperationsService) private readonly operations: OrganizationOperationsService) {}

  list(spaceId: string): SpaceWorkflowBinding[] {
    const { actor } = this.access.require(spaceId, "read", true);
    this.operations.require("workflow.read");
    return this.storage.database.prepare(`select ${fields} from agent_space_workflows b join workflow_versions v
      on v.issuer=b.issuer and v.tenant_id=b.tenant_id and v.id=b.version_id
      where b.issuer=? and b.tenant_id=? and b.space_id=? order by name,v.version desc,v.id`)
      .all(actor.issuer, actor.tenantId, spaceId) as SpaceWorkflowBinding[];
  }

  /** 启动时同时校验空间运行角色、组织执行权限和当前绑定。 */
  requireRunnable(spaceId: string, versionId: string): SpaceWorkflowBinding {
    const { actor } = this.access.require(spaceId, "run", true);
    this.operations.require("workflow.run");
    const binding = this.storage.database.prepare(`select ${fields} from agent_space_workflows b join workflow_versions v
      on v.issuer=b.issuer and v.tenant_id=b.tenant_id and v.id=b.version_id
      where b.issuer=? and b.tenant_id=? and b.space_id=? and b.version_id=?`)
      .get(actor.issuer, actor.tenantId, spaceId, versionId) as SpaceWorkflowBinding | undefined;
    if (!binding) throw new AgentSpaceError(404, "SPACE_WORKFLOW_NOT_FOUND", "此 Workflow 发布版本尚未加入当前空间。");
    return binding;
  }

  available(spaceId: string, cursor: unknown): SpaceWorkflowVersionPage {
    const { actor } = this.access.require(spaceId, "manage", true);
    this.operations.require("workflow.read");
    const db = this.storage.database;
    const { issuer, tenantId } = actor;
    const anchor = cursor === undefined ? undefined : db.prepare("select id,created_at from workflow_versions where issuer=? and tenant_id=? and id=?")
      .get(issuer, tenantId, spaceText(cursor, 64)) as { id: string; created_at: number } | undefined;
    if (cursor !== undefined && !anchor) throw new AgentSpaceError(400, "SPACE_WORKFLOW_CURSOR_INVALID", "版本目录游标无效，请刷新。");
    const items = db.prepare(`select ${fields} from workflow_versions v where v.issuer=@issuer and v.tenant_id=@tenantId
      ${anchor ? "and (v.created_at,v.id)<(@before,@anchorId)" : ""}
      and not exists (select 1 from agent_space_workflows b where b.issuer=v.issuer and b.tenant_id=v.tenant_id
        and b.space_id=@spaceId and b.version_id=v.id)
      order by v.created_at desc,v.id desc limit ${pageSize + 1}`)
      .all({ issuer, tenantId, spaceId, before: anchor?.created_at, anchorId: anchor?.id }) as SpaceWorkflowBinding[];
    return items.length > pageSize ? { items: items.slice(0, pageSize), nextCursor: items[pageSize - 1].versionId } : { items };
  }

  bind(spaceId: string, input: Record<string, unknown>) {
    const { actor } = this.access.require(spaceId, "manage", true);
    this.operations.require("workflow.read");
    const versionId = spaceText(input.versionId, 64);
    const db = this.storage.database;
    const { issuer, tenantId } = actor;
    const binding = db.prepare(`select ${fields} from workflow_versions v where v.issuer=? and v.tenant_id=? and v.id=?`)
      .get(issuer, tenantId, versionId) as SpaceWorkflowBinding | undefined;
    if (!binding) throw new AgentSpaceError(404, "SPACE_WORKFLOW_NOT_FOUND", "此 Workflow 发布版本不属于当前组织或不存在。");
    return this.operations.mutate({ type: "agent-space", id: spaceId }, "space.workflow.bind", () => {
      const params = { issuer, tenantId, spaceId, versionId };
      const whereSpace = "issuer=@issuer and tenant_id=@tenantId and space_id=@spaceId";
      const result = db.prepare(`insert into agent_space_workflows(issuer,tenant_id,space_id,version_id)
        select @issuer,@tenantId,@spaceId,@versionId where (select count(*) from agent_space_workflows where ${whereSpace}) < 20
        on conflict(issuer,tenant_id,space_id,version_id) do nothing`).run(params);
      if (!result.changes && !db.prepare(`select 1 from agent_space_workflows where ${whereSpace} and version_id=@versionId`).get(params)) {
        throw new AgentSpaceError(429, "SPACE_WORKFLOW_LIMIT", "空间已加入 20 个 Workflow 发布版本。");
      }
      return binding;
    }, "space.manage");
  }

  unbind(spaceId: string, id: string) {
    const { actor } = this.access.require(spaceId, "manage", true);
    const versionId = spaceText(id, 64);
    return this.operations.mutate({ type: "agent-space", id: spaceId }, "space.workflow.unbind", () => {
      this.storage.database.prepare("delete from agent_space_workflows where issuer=? and tenant_id=? and space_id=? and version_id=?")
        .run(actor.issuer, actor.tenantId, spaceId, versionId);
      invalidateSpaceWorkflowData(this.storage.database, actor.issuer, spaceId);
      return { versionId };
    }, "space.manage");
  }
}
