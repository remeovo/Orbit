import { AnimatedBadge } from "../../../components/beui/components/motion/animated-badge";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../../../components/beui/components/motion/dropdown-menu";
import { Card, CardHeader, CardTitle, CardAction, CardDescription, CardContent, CardFooter } from "../../../components/beui/components/motion/card";
import { Button } from "../../../components/beui/components/motion/button/base";
import { useMemo, useState } from "react";
import { MoreHorizontal, Pencil, Plus, RefreshCw, Trash2, Workflow } from "lucide-react";
import type { WorkflowDraft, WorkflowNodeType } from "../lib/workflow-types";
import type { WorkflowDraftValidation } from "@orbit/workflow-core";

function timeLabel(value: number): string {
  if (!value) return "未知";
  return new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(value));
}

function nodeTypeCount(draft: WorkflowDraft, ...types: WorkflowNodeType[]): number {
  return draft.nodes.filter((node) => types.some((type) => node.type === type)).length;
}

export function WorkflowList({
  drafts,
  validations = [],
  validationState = "loading",
  validationMessage = "",
  onRefreshValidation,
  query,
  onEdit,
  onNew,
  onDelete,
  onCompose,
}: {
  drafts: WorkflowDraft[];
  validations?: WorkflowDraftValidation[];
  validationState?: "loading" | "ready" | "error";
  validationMessage?: string;
  onRefreshValidation?: () => void;
  query: string;
  onEdit: (draft: WorkflowDraft) => void;
  onNew: () => void;
  onDelete: (id: string) => void;
  onCompose?: () => void;
}) {
  const [filter, setFilter] = useState<string>("all");

  const keyword = query.trim().toLowerCase();
  const filtered = useMemo(() => {
    return drafts.filter((draft) => {
      const haystack = `${draft.name} ${draft.summary}`.toLowerCase();
      if (keyword && !haystack.includes(keyword)) return false;
      if (filter === "ai" && nodeTypeCount(draft, "llm", "agent") === 0) return false;
      if (filter === "condition" && nodeTypeCount(draft, "condition") === 0) return false;
      if (filter === "empty" && draft.nodes.length === 0) return false;
      return true;
    });
  }, [drafts, keyword, filter]);

  const filterItems = [
    { key: "all", label: "全部", count: drafts.length },
    { key: "ai", label: "含 AI 节点", count: drafts.filter((d) => nodeTypeCount(d, "llm", "agent") > 0).length },
    { key: "condition", label: "含条件分支", count: drafts.filter((d) => nodeTypeCount(d, "condition") > 0).length },
    { key: "empty", label: "空白草稿", count: drafts.filter((d) => d.nodes.length === 0).length },
  ];

  return (
    <>
      <div className="section-head">
        <h1 className="h2">Workflow <span className="heading-count">{drafts.length}</span></h1>
        <p className="sub">编排流程、测试节点，管理发布版本。</p>
      </div>

      <div className="hub">
        <div className="hub-toolbar">
          <div className="hub-filter-group">
            <span className="hub-filter-label">筛选</span>
            <div className="hub-filter-pills">
              {filterItems.map((item) => (
                <Button variant="ghost" size="sm"
                  key={item.key}
                  aria-pressed={filter === item.key}
                  type="button"
                  className={`hub-pill ${filter === item.key ? "on" : ""}`}
                  onClick={() => setFilter(item.key)}
                >
                  {item.label}
                  <span className="c">{item.count}</span>
                </Button>
              ))}
            </div>
          </div>
          <div style={{ flex: 1 }} />
          {onRefreshValidation ? <Button type="button" className="btn btn-ghost btn-sm" aria-label="刷新流程校验" onClick={onRefreshValidation} disabled={validationState === "loading"} variant="outline" size="sm"><RefreshCw aria-hidden="true" />刷新校验</Button> : null}
          {onCompose ? <Button type="button" className="btn btn-ghost btn-sm" onClick={onCompose} title="多轮讨论需求、复用或补齐角色，生成可编辑流程草稿" variant="outline" size="sm">用 AI 设计 Workflow</Button> : null}
          <Button type="button" className="btn btn-primary btn-sm" variant="primary" size="sm" onClick={onNew}>
            <Plus aria-hidden="true" /> 新建 Workflow
          </Button>
        </div>

        {validationState === "error" ? <div className="workflow-list-status" role="alert">流程校验失败：{validationMessage || "请重试。"}</div> : null}
        <div className="orbit-resource-grid">
          {filtered.length === 0 ? (
            <div className="skill-empty">
              没有匹配的流程{keyword ? `（关键词“${query}”）` : ""}
            </div>
          ) : (
            filtered.map((draft) => {
              const aiCount = nodeTypeCount(draft, "llm", "agent");
              const branchCount = nodeTypeCount(draft, "condition");
              const validation = validationState === "ready" ? validations.find((item) => item.workflowId === draft.id && item.revision === draft.revision)?.result : undefined;
              const label = validationState === "error" ? "校验失败" : validationState === "loading" ? "校验中" : !validation ? "待校验" : validation.ok ? "校验通过" : "待完善";
              const statusTitle = validation ? validation.ok ? "发布前校验通过，模型和工具的实际可用性请通过试跑确认。" : validation.errors.join("；") : validationMessage || "正在读取当前草稿的服务端校验。";
              return (
                <Card size="compact" key={draft.id} className="orbit-resource-card">
                  <CardHeader>
                    <CardTitle as="h2">
                      <Button variant="ghost" size="sm" className="orbit-resource-title" onClick={() => onEdit(draft)}>
                        <Workflow size={17} aria-hidden="true" />{draft.name}
                      </Button>
                    </CardTitle>
                    <CardDescription>
                      {draft.nodes.length} 个节点 · {draft.edges.length} 条连线
                      {aiCount > 0 ? ` · ${aiCount} 个 AI 节点` : ""}
                      {branchCount > 0 ? ` · ${branchCount} 个条件分支` : ""}
                    </CardDescription>
                    <CardAction>
                      <DropdownMenu>
                        <DropdownMenuTrigger>
                          <Button variant="ghost" size="icon" aria-label={`${draft.name} 操作`}><MoreHorizontal size={17} /></Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onSelect={() => onEdit(draft)}><Pencil size={15} aria-hidden="true" />打开画布</DropdownMenuItem>
                          <DropdownMenuItem tone="destructive" onSelect={() => onDelete(draft.id)}><Trash2 size={15} aria-hidden="true" />删除</DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </CardAction>
                  </CardHeader>
                  {draft.summary ? <CardContent className="orbit-resource-description">{draft.summary}</CardContent> : null}
                  <CardFooter className="orbit-resource-footer">
                    <AnimatedBadge size="sm" status={validation?.ok ? "success" : validationState === "loading" ? "loading" : "neutral"} title={statusTitle}>{label}</AnimatedBadge>
                    <time dateTime={draft.updatedAt ? new Date(draft.updatedAt).toISOString() : undefined}>{timeLabel(draft.updatedAt)}</time>
                  </CardFooter>
                </Card>
              );
            })
          )}
        </div>
      </div>
    </>
  );
}
