import { Table } from "../../../components/beui/components/motion/table";
import { WorkspaceSelect } from "../../../components/controls/WorkspaceSelect";
import { Button } from "../../../components/beui/components/motion/button/base";
import { CollectionViewToggle } from "../../../components/layout/CollectionViewToggle";
import { AgentCollectionCard } from "./AgentCollectionCard";
import { useAgentListStatus } from "../hooks/use-agent-list-status";
import type { WorkflowRunStatus } from "@orbit/workflow-core";
import { ErrorNotice } from "../../../components/feedback/ErrorNotice";
import { useState } from "react";
import { Bot, ChevronRight, RefreshCw, Layers3, Plus } from "lucide-react";
import type { AgentProfile } from "../../../api/index";
import { selectAgentRows, type AgentListFilter, type AgentListSort } from "../lib/agent-list";

const testLabels: Record<WorkflowRunStatus, string> = { queued: "测试排队中", running: "测试运行中", waiting: "测试等待中", succeeded: "最近运行成功", failed: "最近试跑失败", cancelled: "最近试跑已取消" };

const dateFormat = new Intl.DateTimeFormat("zh-CN", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

export type AgentListProps = {
  active: boolean;
  agents: AgentProfile[];
  query: string;
  error: string | null;
  onRefresh: () => Promise<void>;
  onClearQuery: () => void;
  onOpen: (agent: AgentProfile) => void;
  onCreate: () => void;
};

/** Agent 资源目录，在卡片与列表之间切换并保留搜索和筛选。 */
export function AgentList({ active, agents, query, error, onRefresh, onClearQuery, onOpen, onCreate }: AgentListProps) {
  const [filter, setFilter] = useState<AgentListFilter>("all");
  const [sort, setSort] = useState<AgentListSort>("updated");
  const [view, setView] = useState<"grid" | "list">("grid");
  const statuses = useAgentListStatus(agents.map(agent => `${agent.id}`).sort());
  const rows = selectAgentRows(agents, query, filter, sort);
  const boundCount = agents.filter((agent) => agent.skills.length > 0).length;
  const filters: { id: AgentListFilter; label: string; count: number }[] = [
    { id: "all", label: "全部", count: agents.length },
    { id: "bound", label: "已绑定技能", count: boundCount },
    { id: "unbound", label: "未绑定技能", count: agents.length - boundCount },
  ];

  const lifecycle = (agent: AgentProfile) => statuses[agent.id]?.versions ? `已发布 ${statuses[agent.id].versions} 个版本` : "可编辑草稿";
  const testLabel = (agent: AgentProfile) => {
    const status = statuses[agent.id];
    if (status?.error) return status.error;
    if (!status?.latest) return status ? "暂无试跑记录" : "读取运行状态…";
    const label = testLabels[status.latest.run.status];
    return (agent.updatedAt ?? 0) > status.latest.run.createdAt ? `${label} · 配置已更新，建议重试` : label;
  };

  return (
    <section className={`view-pad ${active ? "" : "view-hide"}`} data-view="agent">
      <div className="section-head collection-page-heading">
        <div><h1 className="h2">Agent <span className="heading-count">{agents.length}</span></h1></div>
      </div>
      {error ? <ErrorNotice message={error} onRetry={onRefresh} /> : null}
      <div className="collection-toolbar">
        <div className="collection-filters" aria-label="按技能绑定筛选">
          {filters.map((item) => <Button variant="ghost" size="sm" type="button" key={item.id} aria-pressed={filter === item.id} className={filter === item.id ? "on" : ""} onClick={() => setFilter(item.id)}>{item.id === "all" ? <Bot aria-hidden="true" /> : <Layers3 aria-hidden="true" />}{item.label}<span>{item.count}</span></Button>)}
        </div>
        <div className="collection-tools"><label className="collection-sort"><span className="sr-only">Agent 排序</span><WorkspaceSelect aria-label="Agent 排序" value={sort} onValueChange={(value) => setSort(value as AgentListSort)}><option value="updated">最近更新</option><option value="name">名称排序</option></WorkspaceSelect></label>
        <Button variant="ghost" size="icon" type="button" className="tool-btn" aria-label="刷新 Agent 列表" onClick={onRefresh}><RefreshCw aria-hidden="true" /></Button><CollectionViewToggle value={view} onChange={setView} />
          <Button type="button" className="btn btn-primary btn-sm whitespace-nowrap" variant="primary" size="sm" onClick={onCreate}>
            <Plus aria-hidden="true" /> 新建 Agent
          </Button>
        </div>
      </div>
      <div className="collection-layout">
        <div className="collection-main">
          {view === "grid" ? <div className="agent-gallery">{rows.map(agent => <AgentCollectionCard key={agent.id} agent={agent} lifecycle={lifecycle(agent)} testLabel={testLabel(agent)} onOpen={onOpen} />)}</div> : <div className="agent-table-wrap">
            <Table
              className="compact-agent-table"
              data={rows}
              getRowId={agent => agent.id}
              onRowClick={onOpen}
              height={Math.min(440, 48 + rows.length * 60)}
              rowHeight={60}
              emptyState={<span />}
              columns={[
                { key: "name", header: "名称", cell: agent => (
                  <Button variant="ghost" size="sm" className="agent-row-name" onClick={event => { event.stopPropagation(); onOpen(agent); }}>
                    <span className="row-icon"><Bot aria-hidden="true" /></span><span><strong>{agent.name}</strong><small>{agent.scenario || agent.description || "未填写说明"}</small></span>
                  </Button>
                ) },
                { key: "state", header: "状态", cell: agent => (
                  <><span className="row-state">{lifecycle(agent)}</span><small className="agent-row-test-state">{testLabel(agent)}</small>{statuses[agent.id]?.latest ? <small className="agent-row-test-state">{dateFormat.format(statuses[agent.id].latest!.run.createdAt)}</small> : null}</>
                ) },
                { key: "skills", header: "技能", cell: agent => agent.skills.length + " 项技能" },
                { key: "updated", header: "最近更新", cell: agent => (
                  <time dateTime={agent.updatedAt ? new Date(agent.updatedAt).toISOString() : undefined}>{agent.updatedAt ? dateFormat.format(agent.updatedAt) : "—"}</time>
                ) },
                { key: "action", header: <span className="sr-only">操作</span>, width: "62px", cell: agent => (
                  <Button variant="ghost" size="icon" className="tool-btn" aria-label={"查看 " + agent.name} onClick={event => { event.stopPropagation(); onOpen(agent); }}><ChevronRight aria-hidden="true" /></Button>
                ) },
              ]}
            />
          </div>}
          {rows.length === 0 ? (
            <div className="collection-empty">
              <Bot aria-hidden="true" />
              <strong>{agents.length ? "没有匹配的 Agent" : "还没有 Agent"}</strong>
              <p>{agents.length ? "调整搜索词或技能筛选后重试。" : "点击「新建 Agent」开始配置。"}</p>
              {agents.length ? <Button variant="outline" size="sm" onClick={() => { setFilter("all"); onClearQuery(); }}>清除搜索与筛选</Button> : null}
            </div>
          ) : null}
        </div>

      </div>
    </section>
  );
}
