import { Tabs, TabsList, TabsTrigger } from "../../../components/beui/components/motion/tabs";
import { Button } from "../../../components/beui/components/motion/button/base";
import { PromptEditor } from "../../../components/PromptEditor";
import { UnsavedChangesDialog } from "../../../components/feedback/UnsavedChangesDialog";
import { ErrorNotice } from "../../../components/feedback/ErrorNotice";
import { useState, type ReactNode } from "react";
import { ArrowLeft, Check, RefreshCw, Trash2 } from "lucide-react";
import {
  stableSerialize,
  type WorkflowRunSnapshot,
} from "@orbit/workflow-core";
import {
  defaultAgentProfileInput,
  type AgentProfile,
  type AgentProfileInput,
  type AgentSkillPreflightResult,
  type SkillRegistryItem,
} from "../../../api/index";
import { AgentIdentityFields } from "./AgentIdentityFields";
import { agentDraftFromProfile } from "../lib/agent-profile";
import { AgentConfigurationFields } from "./AgentConfigurationFields";
import { AgentWorkbench } from "./AgentWorkbench";
import { AgentSkillFields } from "./AgentSkillFields";

/** Agent 配置页的业务操作由领域 hook 提供。 */
export type AgentEditorProps = {
  onBuild?: () => void;
  backLabel?: string;
  builderDialog?: ReactNode;
  draft: AgentProfileInput;
  activeAgent: AgentProfile | null;
  isNewDraft: boolean;
  error: string | null;
  saving: boolean;
  installedSkills: SkillRegistryItem[];
  skillPreflight: AgentSkillPreflightResult | null;
  skillPreflightLoading: boolean;
  onDraftChange: (draft: AgentProfileInput) => void;
  onResolveAgentSkills: () => void;
  onSaveAgent: () => Promise<AgentProfile | null> | void;
  onDiscardDraft: () => void;
  onDeleteAgent: (agent: AgentProfile) => void;
  onRefresh: () => void;
  onBack: () => void;
  onTestStatus: (status: WorkflowRunSnapshot["status"]) => void;
};

/** 单个 Agent 的身份、运行配置及测试工作区。 */
export function AgentEditor(props: AgentEditorProps) {
  const {
    draft,
    activeAgent,
    isNewDraft,
    error,
    saving,
    installedSkills,
    skillPreflight,
    skillPreflightLoading,
    onDraftChange,
    onResolveAgentSkills,
    onSaveAgent,
    onDiscardDraft,
    onDeleteAgent,
    onRefresh,
    onBack,
    onTestStatus,
  } = props;
  const [leaving, setLeaving] = useState(false);
  const [tab, setTab] = useState<"config" | "test" | "versions">("config");
  const [configValid, setConfigValid] = useState(true);
  const [formRevision, setFormRevision] = useState(0);
  const baseline = activeAgent ? agentDraftFromProfile(activeAgent) : defaultAgentProfileInput;
  const dirty = !configValid || stableSerialize(draft) !== stableSerialize(baseline);

  return (
    <>
      {props.builderDialog}
      {leaving ? <UnsavedChangesDialog busy={saving} onCancel={() => setLeaving(false)} onDiscard={() => { onDiscardDraft();setLeaving(false);onBack(); }} onSave={() => { void (async () => { const saved = await onSaveAgent();if (saved) { setLeaving(false);onBack(); } else setLeaving(false); })(); }} /> : null}
      <div className="ag-detail-head">
        <Button
          type="button"
          className="btn btn-ghost btn-sm" variant="outline" size="sm"
          onClick={() => dirty ? setLeaving(true) : onBack()}
          disabled={saving}
        >
          <ArrowLeft aria-hidden="true" /> {props.backLabel ?? "返回列表"}
        </Button>
        <span className="agent-editor-title">{draft.name || "新 Agent"}</span>
        <span className="pill">
          {isNewDraft ? "新建草稿" : dirty ? "有未保存修改" : "草稿已保存"}
        </span>
        {props.onBuild && !isNewDraft ? <Button variant="ghost" size="sm" type="button" className="btn btn-ghost btn-sm" disabled={dirty || saving || isNewDraft} onClick={props.onBuild} title={dirty ? "请先保存卡片修改" : "通过对话调整这个 Agent"}>用 AI 调整</Button> : null}
      </div>
      {error ? <ErrorNotice message={error} onRetry={onRefresh} /> : null}
      <Tabs value={tab} onValueChange={setTab} variant="underline">
        <TabsList className="agent-editor-tablist" aria-label="Agent 工作区">
          {([
            { id: "config", label: "配置" },
            { id: "test", label: "试跑" },
            { id: "versions", label: "版本" },
          ] as const).map(({ id, label }) => (
            <TabsTrigger key={id} value={id} id={`agent-tab-${id}`} aria-controls={`agent-panel-${id}`}>
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <div className="agent-editor-layout">
        <div
          className="agent-editor-config"
          role="tabpanel"
          id="agent-panel-config"
          aria-labelledby="agent-tab-config"
          hidden={tab !== "config"}
        >
          <AgentIdentityFields
            draft={draft}
            agentId={activeAgent?.id}
            isNewDraft={isNewDraft}
            onDraftChange={onDraftChange}
          />
          <section
            className="agent-config-card"
            aria-labelledby="agent-responsibility-heading"
          >
            <header className="agent-config-heading">
              <h2 id="agent-responsibility-heading">职责</h2>
              <p>定义 Agent 的任务、处理方式和回答要求。</p>
            </header>
            <div className="field">
              <label htmlFor="agent-system-prompt">
                系统提示 <span className="agent-required">必填</span>
              </label>
              <PromptEditor id="agent-system-prompt" value={draft.systemPrompt} maxLength={1600} placeholder="说明 Agent 的职责、处理方式和需要遵守的要求" onChange={value => onDraftChange({ ...draft, systemPrompt: value })} />
            </div>
          </section>
          <AgentConfigurationFields
            key={`${activeAgent?.id ?? "new"}-${formRevision}`}
            draft={draft}
            onChange={onDraftChange}
            onValidityChange={setConfigValid}
          >
            <AgentSkillFields
              draft={draft}
              installedSkills={installedSkills}
              skillPreflight={skillPreflight}
              skillPreflightLoading={skillPreflightLoading}
              saving={saving}
              onDraftChange={onDraftChange}
              onResolveAgentSkills={onResolveAgentSkills}
            />
          </AgentConfigurationFields>
          <div className="ag-actions agent-save-actions">
            <Button
              type="button"
              className="btn btn-primary" variant="primary" size="md"
              disabled={
                saving ||
                !configValid ||
                !draft.name.trim() ||
                !draft.systemPrompt.trim()
              }
              onClick={onSaveAgent}
            >
              <Check aria-hidden="true" />
              {saving ? "保存中…" : isNewDraft ? "创建 Agent" : "保存配置"}
            </Button>
            <Button
              type="button"
              className="btn btn-ghost" variant="outline" size="md"
              disabled={saving}
              onClick={() => {
                onDiscardDraft();
                setConfigValid(true);
                setFormRevision((value) => value + 1);
              }}
            >
              重置草稿
            </Button>
            {activeAgent ? (
              <>
                <Button
                  type="button"
                  className="btn btn-ghost" variant="outline" size="md"
                  disabled={saving}
                  onClick={() => onDeleteAgent(activeAgent)}
                >
                  <Trash2 aria-hidden="true" />
                  删除
                </Button>
                <Button
                  type="button"
                  className="btn btn-ghost" variant="outline" size="md"
                  disabled={saving}
                  onClick={onRefresh}
                >
                  <RefreshCw aria-hidden="true" />
                  刷新
                </Button>
              </>
            ) : null}
          </div>
        </div>
        <div className="agent-editor-validation" hidden={tab === "config"}>
          {activeAgent ? (
            <AgentWorkbench
              key={activeAgent.id}
              agentId={activeAgent.id}
              view={tab === "versions" ? "versions" : "test"}
              dirty={dirty}
              disabled={
                saving ||
                !configValid ||
                !draft.name.trim() ||
                !draft.systemPrompt.trim()
              }
              onTestStatus={onTestStatus}
            />
          ) : (
            (["test", "versions"] as const).map((view) => (
              <div
                key={view}
                role="tabpanel"
                id={`agent-panel-${view}`}
                aria-labelledby={`agent-tab-${view}`}
                hidden={tab !== view}
                className="agent-config-card agent-test-empty"
              >
                <b>先创建 Agent</b>
                <p>保存名称和职责后，即可独立试跑并发布版本。</p>
                <Button
                  type="button"
                  className="btn btn-ghost" variant="outline" size="md"
                  onClick={() => setTab("config")}
                >
                  返回配置
                </Button>
              </div>
            ))
          )}
        </div>
      </div>
    </>
  );
}
