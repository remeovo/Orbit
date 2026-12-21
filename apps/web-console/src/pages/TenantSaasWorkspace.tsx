import { Button } from "../components/beui/components/motion/button/base";
import { useState } from "react";
import type { BrowserIdentityConfiguration, BrowserIdentitySession } from "@orbit/runtime-contracts";
import { OrganizationAgentSpacesPage } from "../features/agent-spaces/OrganizationAgentSpacesPage";
import { TenantWorkflowPage } from "./TenantWorkflowPage";
import { TenantSkillsPage } from "./TenantSkillsPage";
import { TenantAgentsPage } from "./TenantAgentsPage";

/** 仅按部署公开的能力装配 SaaS 页面，组织切换由身份门禁卸载整个容器。 */
export function TenantSaasWorkspace({ config, session, onSessionInvalid }: { config: BrowserIdentityConfiguration; session: BrowserIdentitySession; onSessionInvalid: () => void }) {
  const workflow = config.workflowAccess === "restricted";
  const skills = config.skillAccess === "restricted";
  const spaces = config.organizationSpaceAccess === "restricted" && session.permissions.includes("space.read");
  const [page, setPage] = useState<"workflow" | "skills" | "agents" | "spaces">(workflow || !spaces ? "workflow" : "spaces");
  const props = { session, onSessionInvalid };
  return <>
    {skills || (workflow && spaces) ? <nav className="tenant-navigation" aria-label="组织工作台">
      {workflow ? <Button variant="ghost" size="sm" aria-current={page === "workflow" ? "page" : undefined} onClick={() => setPage("workflow")}>Workflow</Button> : null}
      {spaces ? <Button variant="ghost" size="sm" aria-current={page === "spaces" ? "page" : undefined} onClick={() => setPage("spaces")}>组织空间</Button> : null}
      {skills ? <>
        <Button variant="ghost" size="sm" aria-current={page === "skills" ? "page" : undefined} onClick={() => setPage("skills")}>技能管理</Button>
        <Button variant="ghost" size="sm" aria-current={page === "agents" ? "page" : undefined} onClick={() => setPage("agents")}>Agent 配置</Button>
      </> : null}
    </nav> : null}
    {spaces && (page === "spaces" || !workflow && !skills) ? <OrganizationAgentSpacesPage {...props} />
      : skills && page === "skills" ? <TenantSkillsPage {...props} />
      : skills && page === "agents" ? <TenantAgentsPage {...props} />
      : workflow ? <TenantWorkflowPage {...props} />
      : <main className="tenant-entry"><h1>工作流尚未开放</h1><p>当前可登录并选择组织，工作流服务等待部署验收。</p></main>}
  </>;
}
