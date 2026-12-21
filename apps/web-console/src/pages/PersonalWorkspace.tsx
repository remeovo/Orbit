import { PersonalWorkbenchView } from "../features/workbench/PersonalWorkbenchView";
import { useState } from "react";
import type { BrowserIdentitySession } from "@orbit/runtime-contracts";
import { TenantAgentsPage } from "./TenantAgentsPage";
import { AgentSpacesPage } from "../features/agent-spaces/AgentSpacesPage";
import { PersonalModels } from "../features/personal-models/PersonalModels";

const pages = ["Agent 空间", "对话", "Agent 配置", "模型连接"] as const;

/** 登录后个人账号的独立工作区。 */
export function PersonalWorkspace(props: { session: BrowserIdentitySession; onSessionInvalid: () => void }) {
  const key = `orbit:personal-page:${props.session.tenantId}`;
  const [page, selectPage] = useState<typeof pages[number]>(() => pages.find(item => item === sessionStorage.getItem(key)) ?? "Agent 空间");
  const setPage = (value: typeof pages[number]) => { selectPage(value); sessionStorage.setItem(key, value); };
  const [initialSpace, setInitialSpace] = useState<string>();
  return <>
    <nav className="tenant-navigation" aria-label="个人工作台">
      {pages.map(value => <button key={value} aria-current={page === value ? "page" : undefined} onClick={() => { setInitialSpace(undefined); setPage(value); }}>{value}</button>)}
    </nav>
    {page === "Agent 空间" ? <AgentSpacesPage {...props} onChat={id => { setInitialSpace(id); setPage("对话"); }} />
      : page === "对话" ? <PersonalWorkbenchView {...props} initialSpace={initialSpace} /> : page === "Agent 配置" ? <TenantAgentsPage {...props} /> : <PersonalModels {...props} />}
  </>;
}
