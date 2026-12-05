import { useState } from "react";
import type { BrowserIdentitySession } from "@orbit/runtime-contracts";
import { TenantAgentsPage } from "./TenantAgentsPage";
import { AgentSpacesPage } from "../features/agent-spaces/AgentSpacesPage";
import { PersonalModels } from "../features/personal-models/PersonalModels";

const pages = ["Agent 空间", "Agent 配置", "模型连接"] as const;

/** 登录后个人账号的独立工作区。 */
export function PersonalWorkspace(props: { session: BrowserIdentitySession; onSessionInvalid: () => void }) {
  const [page, setPage] = useState<typeof pages[number]>("Agent 空间");
  return <>
    <nav className="tenant-navigation" aria-label="个人工作台">
      {pages.map(value => <button key={value} aria-current={page === value ? "page" : undefined} onClick={() => setPage(value)}>{value}</button>)}
    </nav>
    {page === "Agent 空间" ? <AgentSpacesPage {...props} /> : page === "Agent 配置" ? <TenantAgentsPage {...props} /> : <PersonalModels {...props} />}
  </>;
}
