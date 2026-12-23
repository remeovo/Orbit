import { Button } from "../components/beui/components/motion/button/base";
import { useEffect, useState } from "react";
import type { BrowserIdentityConfiguration, BrowserIdentitySession, OrganizationSkillVersion } from "@orbit/runtime-contracts";
import { OrganizationAgentSpacesPage } from "../features/agent-spaces/OrganizationAgentSpacesPage";
import { PersonalWorkbenchView } from "../features/workbench/PersonalWorkbenchView";
import { TenantWorkflowPage } from "./TenantWorkflowPage";
import { TenantSkillsPage } from "./TenantSkillsPage";
import { TenantAgentsPage } from "./TenantAgentsPage";
import { TenantApprovalsPage } from "../features/tenant-approvals/TenantApprovalsPage";

/** 仅按部署公开的能力装配 SaaS 页面，组织切换由身份门禁卸载整个容器。 */
export function TenantSaasWorkspace({ config, session, onSessionInvalid }: { config: BrowserIdentityConfiguration; session: BrowserIdentitySession; onSessionInvalid: () => void }) {
  const workflow = config.workflowAccess === "restricted";
  const skills = config.skillAccess === "restricted";
  const spaces = config.organizationSpaceAccess === "restricted" && session.permissions.includes("space.read");
  const csv = spaces && config.organizationSpaceRunAccess === "restricted";
  const spaceRuns = spaces && (csv || workflow);
  const agents = skills || (csv && config.chatAccess === "restricted" && session.permissions.includes("agent.read"));
  const approvals = workflow && session.permissions.includes("workflow.approve") && session.permissions.includes("workflow.read");
  const [skillToBind, setSkillToBind] = useState<OrganizationSkillVersion>();
  const [initialSpace, setInitialSpace] = useState<string>();
  const activePageKey = `orbit:organization-page:${JSON.stringify([session.issuer, session.tenantId, session.user.subject])}`;
  const [page, setPage] = useState<"workflow" | "skills" | "agents" | "spaces" | "conversations" | "approvals">(() => {
    if (spaceRuns && typeof sessionStorage !== "undefined" && sessionStorage.getItem(activePageKey) === "conversations") return "conversations";
    return workflow || !spaces ? "workflow" : "spaces";
  });
  useEffect(() => {
    if (spaceRuns) sessionStorage.setItem(activePageKey, page);
    if (page !== "agents") setSkillToBind(undefined);
  }, [activePageKey, page, spaceRuns]);
  const props = { session, onSessionInvalid };
  return <>
    {skills || spaceRuns || approvals || (workflow && spaces) ? <nav className="tenant-navigation" aria-label="组织工作台">
      {workflow ? <Button variant="ghost" size="sm" aria-current={page === "workflow" ? "page" : undefined} onClick={() => setPage("workflow")}>Workflow</Button> : null}
      {approvals ? <Button variant="ghost" size="sm" aria-current={page === "approvals" ? "page" : undefined} onClick={() => setPage("approvals")}>待我审批</Button> : null}
      {spaces ? <Button variant="ghost" size="sm" aria-current={page === "spaces" ? "page" : undefined} onClick={() => setPage("spaces")}>组织空间</Button> : null}
      {spaceRuns ? <Button variant="ghost" size="sm" aria-current={page === "conversations" ? "page" : undefined} onClick={() => {
        if (page !== "conversations") { setInitialSpace(undefined); setPage("conversations"); }
      }}>空间对话</Button> : null}
      {skills ? <Button variant={page === "skills" ? "secondary" : "ghost"} size="sm" aria-current={page === "skills" ? "page" : undefined} onClick={() => setPage("skills")}>技能管理</Button> : null}
      {agents ? <Button variant="ghost" size="sm" aria-current={page === "agents" ? "page" : undefined} onClick={() => setPage("agents")}>Agent 配置</Button> : null}
    </nav> : null}
    {spaceRuns && page === "conversations" ? <PersonalWorkbenchView {...props} initialSpace={initialSpace} csvEnabled={csv} workflowEnabled={workflow} />
      : spaces && (page === "spaces" || !workflow && !skills) ? <OrganizationAgentSpacesPage {...props} workflowEnabled={workflow} filesEnabled={spaceRuns} onChat={spaceRuns ? id => {
        setInitialSpace(id); setPage("conversations");
      } : undefined} />
      : skills && page === "skills" ? <TenantSkillsPage {...props} onUse={skill => { setSkillToBind(skill); setPage("agents"); }} />
      : agents && page === "agents" ? <TenantAgentsPage {...props} skillsEnabled={skills} skillToBind={skillToBind} onBindingDone={() => setSkillToBind(undefined)} />
      : approvals && page === "approvals" ? <TenantApprovalsPage {...props} />
      : workflow ? <TenantWorkflowPage {...props} />
      : <main className="tenant-entry"><h1>工作流尚未开放</h1><p>当前可登录并选择组织，工作流服务等待部署验收。</p></main>}
  </>;
}
