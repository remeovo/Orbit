import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { BrowserIdentitySession } from "@orbit/runtime-contracts";
import { TenantSaasWorkspace } from "./TenantSaasWorkspace";
import { TenantAgentsPage } from "./TenantAgentsPage";
const session: BrowserIdentitySession = { issuer: "https://id.example", user: { subject: "alice" }, tenantId: "alpha", organizations: [], roles: [], permissions: ["agent.read", "agent.publish", "skill.read", "skill.publish"] };
describe("SaaS 管理入口", () => {
  it("只有部署启用且当前角色可读时装配组织空间，创建操作限管理员", () => {
    const config = { mode: "saas", workflowAccess: "disabled", organizationSpaceAccess: "restricted" } as const;
    const render = (permissions: string[]) => renderToStaticMarkup(<TenantSaasWorkspace config={config} session={{ ...session, permissions }} onSessionInvalid={() => {}} />);
    expect(render([])).not.toContain("组织空间列表");
    expect(render(["space.read"])).toContain("组织空间列表");
    expect(render(["space.read"])).not.toContain("创建空间");
    expect(render(["space.read", "space.manage"])).toContain("创建空间");
  });

  it("组织空间可以配置固定 Agent，技能目录由自己的开关控制", () => {
    const config = { mode: "saas", workflowAccess: "restricted", organizationSpaceAccess: "restricted", organizationSpaceRunAccess: "restricted" } as const;
    const owner = { ...session, permissions: [...session.permissions, "space.read", "space.manage", "agent.edit", "model.read"] };
    const render = (chatAccess?: "restricted") => renderToStaticMarkup(<TenantSaasWorkspace config={{ ...config, chatAccess }} session={owner} onSessionInvalid={() => {}} />);
    expect(render()).toContain("空间对话");
    expect(render()).not.toContain("Agent 配置");
    expect(render("restricted")).toContain("Agent 配置");
    expect(render("restricted")).not.toContain("技能管理");
    const editor = renderToStaticMarkup(<TenantAgentsPage session={owner} onSessionInvalid={() => {}} skillsEnabled={false} />);
    expect(editor).toContain("模型连接");
    expect(editor).not.toContain("草稿技能绑定");
  });

  it("技能开关关闭时不装配入口，发布者不装配可编辑模型目录", () => {
    const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher);
    try {
      const disabled = renderToStaticMarkup(<TenantSaasWorkspace config={{ mode: "saas", workflowAccess: "disabled" }} session={session} onSessionInvalid={() => {}} />);
      expect(disabled).not.toContain("技能管理");
      const enabled = renderToStaticMarkup(<TenantSaasWorkspace config={{ mode: "saas", workflowAccess: "restricted", skillAccess: "restricted" }} session={session} onSessionInvalid={() => {}} />);
      expect(enabled).toContain("技能管理"); expect(enabled).toContain("Agent 配置");
      const publisher = renderToStaticMarkup(<TenantAgentsPage session={session} onSessionInvalid={() => {}} />);
      expect(publisher).not.toContain("模型连接"); expect(publisher).not.toContain("新建 Agent");
      expect(fetcher).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
  });
});
