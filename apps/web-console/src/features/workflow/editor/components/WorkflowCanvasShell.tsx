import { Button } from "../../../../components/beui/components/motion/button/base";
import { useReactFlow } from "@xyflow/react";
import { useEffect, useRef, useState } from "react";
import type { WorkflowNode } from "@orbit/workflow-core";
import { useWorkflowEditor } from "../use-workflow-editor";
import { useWorkflowReferences } from "../use-workflow-references";
import { useWorkflowAgentReferences } from "../use-workflow-agent-references";
import { WorkflowContainerScopeBar } from "./WorkflowContainerScopeBar";
import { WorkflowInspector } from "./WorkflowInspector";
import { WorkflowPalette } from "./WorkflowPalette";
import { WorkflowToolbar } from "./WorkflowToolbar";
import { WorkflowRunPanel } from "../../runs/components/WorkflowRunPanel";
import { WorkflowRunCanvas } from "../../runs/components/WorkflowRunCanvas";
import { useWorkflowRun } from "../../runs/use-workflow-run";

import type { WorkflowCanvasProps } from "../workflow-editor-types";
import { WorkflowCanvasViewport } from "./WorkflowCanvasViewport";
import { WorkflowCanvasDock } from "./WorkflowCanvasDock";
import { WorkflowFloatingRail } from "./WorkflowFloatingRail";
import { WorkflowLayersPanel } from "./WorkflowLayersPanel";

/** Workflow 编辑器外壳，负责组合画布、工具栏、节点库和检查器。 */
export function WorkflowCanvasShell({
  initial,
  active = true,
  onSave,
  onAutoSave,
  onRecoveryChange,
  onBack,
  onOpenLifecycle,
  requestedRunId,
  onConsumeRun,
  theme,
  onThemeToggle,
  saveState,
  saveMessage,
}: WorkflowCanvasProps) {
  const [fullscreen, setFullscreen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const editor = useWorkflowEditor(initial, previewOpen);
  const workflowReferences = useWorkflowReferences(
    editor.selectedNode?.data.node.kind === "builtin" &&
      editor.selectedNode.data.node.type === "subworkflow",
  );
  const agentReferences = useWorkflowAgentReferences(
    editor.selectedNode?.data.node.kind === "builtin" &&
      editor.selectedNode.data.node.type === "agent",
  );
  const run = useWorkflowRun({
    active,
    draft: editor.currentDraft,
    onEvent: () => {},
    onReset: editor.clearRunState,
  });
  useEffect(() => { setPreviewOpen(run.open); }, [run.open]);
  useEffect(() => {
    if (!requestedRunId) return;
    onConsumeRun?.();
    void run.selectHistory(requestedRunId);
  }, [requestedRunId]);
  const [runSelectedNode, setRunSelectedNode] = useState<WorkflowNode | null>(null);
  const [interactionMode, setInteractionMode] = useState<"select" | "pan">(
    "select",
  );
  const [leftPanel, setLeftPanel] = useState<"layers" | "palette" | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [draftNodeToInspect, setDraftNodeToInspect] = useState<string>();
  const [spaceHeld, setSpaceHeld] = useState(false);
  const flow = useReactFlow();
  const panMode = interactionMode === "pan" || spaceHeld;
  const togglePalette = () =>
    setLeftPanel((current) => (current === "palette" ? null : "palette"));
  const currentDraftRef = useRef(editor.currentDraft);
  const autoSaveRef = useRef(onAutoSave);
  const recoveryChangeRef = useRef(onRecoveryChange);
  currentDraftRef.current = editor.currentDraft;
  autoSaveRef.current = onAutoSave;
  recoveryChangeRef.current = onRecoveryChange;

  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (run.open) return;
      const target = event.target as HTMLElement | null;
      if (event.key === "Escape") {
        setLeftPanel(null);
        setInspectorOpen(false);
        return;
      }
      if (target?.closest("input, textarea, select, [contenteditable='true']"))
        return;
      if (event.code === "Space") {
        event.preventDefault();
        setSpaceHeld(true);
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.shiftKey && event.code === "Digit1") {
        event.preventDefault();
        void flow.fitView({ padding: 0.2, duration: 200 });
      }
      if (event.key.toLowerCase() === "h") setInteractionMode("pan");
      else if (event.key.toLowerCase() === "v") setInteractionMode("select");
    };
    const release = (event: KeyboardEvent) => {
      if (event.code === "Space") setSpaceHeld(false);
    };
    const blur = () => setSpaceHeld(false);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", release);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", release);
      window.removeEventListener("blur", blur);
    };
  }, [active, flow, run.open]);

  useEffect(() => {
    if (run.open || !draftNodeToInspect || editor.scopePath.length) return;
    editor.focusNode(draftNodeToInspect);
    setDraftNodeToInspect(undefined);
  }, [run.open, draftNodeToInspect, editor.scopePath.length, editor.focusNode]);

  useEffect(() => {
    if (editor.dirtyRevision === 0) return;
    const draft = currentDraftRef.current();
    recoveryChangeRef.current?.(draft);
    const timer = window.setTimeout(() => {
      void autoSaveRef.current?.(draft);
    }, 900);
    return () => window.clearTimeout(timer);
  }, [editor.dirtyRevision]);

  return (
    <div className={`workflow-wrap workflow-free-canvas${run.open ? " is-run-preview" : ""}${fullscreen ? " is-fullscreen" : ""}${inspectorOpen ? " has-inspector" : ""}`}>
      {run.open ? <header className="workflow-run-preview-heading"><strong>只读运行预览</strong><span>{run.mode === "production" ? `发布版本 · ${run.versionId}` : "本次执行快照"}</span><Button variant="ghost" size="sm" type="button" onClick={run.close}>返回编辑草稿</Button></header> : <WorkflowToolbar
        fullscreen={fullscreen}
        onToggleFullscreen={() => setFullscreen(value => !value)}
        name={editor.name}
        summary={editor.summary}
        theme={theme}
        onThemeToggle={onThemeToggle}
        saveState={saveState}
        saveMessage={saveMessage}
        debugMessage={editor.debugState.message}
        onNameChange={editor.setName}
        onSummaryChange={editor.setSummary}
        onBack={onBack}
        onValidate={() => {
          editor.runValidation();
          setInspectorOpen(true);
        }}
        onSave={() => void onSave(editor.currentDraft())}
        onOpenLifecycle={onOpenLifecycle}
        onExportJson={() => {
          editor.openJsonExport();
          setInspectorOpen(true);
        }}
        onImportText={(text) => {
          editor.setJsonText(text);
          editor.setJsonError(null);
          editor.setShowJsonPanel(true);
          setInspectorOpen(true);
        }}
        onImportError={(error) => {
          editor.setJsonError(error);
          editor.setShowJsonPanel(true);
          setInspectorOpen(true);
        }}
        onLayout={editor.autoLayout}
        onTogglePin={editor.toggleSelectedPinned}
        canTestNode={Boolean(editor.selectedNode)}
        onTestNode={() => void run.prepare("node-test")}
        onRunDraft={() => void run.prepare("draft")}
        onRunProduction={() => void run.prepare("production")}
      />}
      <div className="workflow-editor-body">
        {!run.open && <><WorkflowFloatingRail
          leftPanel={leftPanel}
          inspectorOpen={inspectorOpen}
          runOpen={run.open}
          onLayers={() =>
            setLeftPanel((current) => (current === "layers" ? null : "layers"))
          }
          onPalette={togglePalette}
          onInspector={() => setInspectorOpen((open) => !open)}
          onRun={() => (run.open ? run.close() : run.show())}
        />
        <WorkflowPalette
          open={leftPanel === "palette"}
          onAdd={(type) => {
            const position = flow.screenToFlowPosition({
              x: window.innerWidth / 2 - 100,
              y: window.innerHeight / 2 - 50,
            });
            // 点击新增选择附近空位；拖入画布仍尊重用户指定的位置。
            while (
              editor.nodes.some(
                (node) =>
                  position.x <
                    node.position.x + (node.measured?.width ?? 216) + 24 &&
                  position.x + 240 > node.position.x &&
                  position.y <
                    node.position.y + (node.measured?.height ?? 100) + 24 &&
                  position.y + 124 > node.position.y,
              )
            )
              position.y += 140;
            editor.addNodeOfType(type, position);
            if (window.innerWidth < 760) setLeftPanel(null);
          }}
          onClose={() => setLeftPanel(null)}
        />
        {leftPanel === "layers" && (
          <WorkflowLayersPanel
            nodes={editor.nodes}
            selectedIds={editor.selectedNodeIds}
            onSelect={(id) => { editor.focusNode(id); setInspectorOpen(true); }}
            onClose={() => setLeftPanel(null)}
          />
        )}
        </>}
        <div className="workflow-workspace">
          <div className="workflow-workspace-body">
            {run.open ? run.definition ? <WorkflowRunCanvas key={`${run.run?.id ?? "prepare"}:${run.versionId}:${run.mode}`} definition={run.definition} run={run.run} theme={theme} onSelect={setRunSelectedNode} /> : <div className="workflow-run-definition-empty" role="status">{run.phase === "preparing" ? "正在读取运行定义…" : "没有可展示的运行定义。可返回编辑草稿，或在控制台选择发布版本。"}</div> : <>

            <div className="workflow-main">
              <WorkflowContainerScopeBar
                crumbs={editor.scopeCrumbs}
                onNavigate={editor.navigateToScope}
                onExit={editor.exitContainer}
              />
              <WorkflowCanvasViewport
                editor={editor}
                panMode={panMode}
                theme={theme}
                onInspect={() => setInspectorOpen(true)}
              />
              <WorkflowCanvasDock
                mode={panMode ? "pan" : "select"}
                onModeChange={setInteractionMode}
                onAdd={togglePalette}
                canUndo={editor.canUndo}
                canRedo={editor.canRedo}
                onUndo={editor.undo}
                onRedo={editor.redo}
                onFitSelection={editor.fitSelection}
              />
              <div className="workflow-canvas-help">
                空格平移 · 滚轮移动 · ⌘ / Ctrl 滚轮缩放 · Alt 取消吸附
              </div>
            </div>
            <WorkflowInspector
              open={inspectorOpen}
              showJson={editor.showJsonPanel}
              name={editor.name}
              jsonText={editor.jsonText}
              jsonError={editor.jsonError}
              selectedNodeIds={editor.selectedNodeIds}
              selectedNode={editor.selectedNode}
              selectedEdge={editor.selectedEdge}
              scopeNodes={editor.nodes.map((node) => node.data.node)}
              currentWorkflowId={initial.id}
              scopeDepth={editor.scopePath.length}
              workflowReferences={workflowReferences}
              agentReferences={agentReferences}
              validation={editor.validation}
              availableVariables={editor.availableVariables}
              selectedDiagnostics={editor.selectedDiagnostics}
              onJsonTextChange={(text) => {
                editor.setJsonText(text);
                editor.setJsonError(null);
              }}
              onImportJson={editor.importJson}
              onCloseJson={() => editor.setShowJsonPanel(false)}
              onUpdateNode={editor.updateSelectedNode}
              onUpdateEdgeLabel={editor.updateSelectedEdgeLabel}
              onDelete={editor.deleteSelected}
              onDuplicate={editor.duplicateSelected}
              onClearValidation={editor.clearValidation}
              onValidate={editor.runValidation}
              onFocusNode={editor.focusNode}
              onToggleCollapsed={editor.toggleSelectedCollapsed}
              onEnterContainer={(nodeId) => {
                editor.enterContainer(nodeId);
                setInspectorOpen(false);
              }}
              onClose={() => setInspectorOpen(false)}
            />
          </>}
          </div>
          <WorkflowRunPanel
            open={run.open}
            mode={run.mode}
            phase={run.phase}
            draft={editor.currentDraft()}
            definition={run.definition}
            versionId={run.versionId}
            onSelectVersion={(id) => { void run.selectVersion(id); }}
            selectedNode={run.open ? runSelectedNode ?? (run.mode === "node-test" ? editor.selectedNode?.data.node ?? null : null) : null}
            run={run.run}
            events={run.events}
            versions={run.versions}
            history={run.history}
            onSelectHistory={(id) => { void run.selectHistory(id); }}
            onEditDraftNode={(id) => {
              if (editor.scopePath.length) editor.navigateToScope([]);
              editor.setShowJsonPanel(false);
              setInspectorOpen(true);
              setDraftNodeToInspect(id);
              run.close();
            }}
            message={run.message}
            decisionPending={run.decisionPending}
            onStart={(input) => {
              void run.start(input);
            }}
            onCancel={() => {
              void run.cancel();
            }}
            onResume={(decision) => {
              void run.resume(decision);
            }}
            onClose={run.close}
          />
        </div>
      </div>
      <footer className="workflow-canvas-status">
        <span>
          {run.open ? run.definition?.nodes.length ?? 0 : editor.nodes.length} 个节点 / {run.open ? run.definition?.edges.length ?? 0 : editor.edges.length} 条连线
        </span>
        <span>{run.open ? "运行快照" : editor.scopePath.length ? "容器子流程" : "主流程"}</span>
        <span>{run.open ? "只读 · 可选择节点查看 Trace" : "V 选择 · H 平移"}</span>
      </footer>
    </div>
  );
}
