import type { WorkflowRunSnapshot } from "@orbit/workflow-core";
import { useCanvasResizeFit } from "../use-canvas-resize-fit";
import { projectRunCanvas } from "../../runs/canvas-state";
import { useEffect, useMemo, useRef } from "react";
import {
  Background,
  BackgroundVariant,
  ConnectionMode,
  MiniMap,
  ReactFlow,
  SelectionMode,
  useNodesInitialized,
  useReactFlow,
  useUpdateNodeInternals,
  type Edge,
  type Node,
} from "@xyflow/react";
import type { ThemeMode } from "../../../settings/lib/theme";
import type { useWorkflowEditor } from "../use-workflow-editor";
import type { WorkflowFlowData, WorkflowFlowEdgeData } from "../workflow-flow-adapter";
import { routeWorkflowEdges } from "../workflow-canvas-routing";
import { getWorkflowPortLayouts } from "../workflow-port-layout";
import type { CanvasPortSpec } from "../../../../lib/canvas/canvas-routing";
import { WorkflowConnectionLine, WorkflowEdge } from "../../components/WorkflowEdge";
import { WorkflowNodeView } from "../../components/WorkflowNodeView";
import { WorkflowAlignmentOverlay } from "./WorkflowAlignmentOverlay";

const nodeTypes = { workflow: WorkflowNodeView };
const edgeTypes = { workflow: WorkflowEdge };

/** 正式画布交互层，几何路由缓存独立于选择、运行状态和节点文案更新。 */
export function WorkflowCanvasViewport({
  editor,
  panMode,
  theme,
  onInspect,
  readOnly = false,
  run,
}: {
  editor: ReturnType<typeof useWorkflowEditor>;
  panMode: boolean;
  theme: ThemeMode;
  onInspect: () => void;
  readOnly?: boolean;
  run?: WorkflowRunSnapshot | null;
}) {
  const lastCheck = useRef<{ valid: boolean; reason?: string } | null>(null);
  const initialized = useNodesInitialized();
  const container = useCanvasResizeFit(initialized);
  const didFit = useRef(false);
  const flow = useReactFlow();
  useEffect(() => {
    if (!initialized || didFit.current) return;
    // 画布布局及真实节点尺寸就绪后再定位，避免旧草稿初次打开时落在可见区域外。
    const frame = requestAnimationFrame(() => {
      didFit.current = true;
      void flow.fitView({ padding: 0.25, maxZoom: 0.9 });
    });
    return () => cancelAnimationFrame(frame);
  }, [initialized, flow]);
  const geometryKey = JSON.stringify([
    editor.nodes.map((n) => [
      n.id,
      n.position,
      n.measured,
      n.data.node.ports.inputs.map((p) => p.id),
      n.data.node.ports.outputs.map((p) => p.id),
    ]),
    editor.edges.map((e) => [
      e.id,
      e.source,
      e.target,
      e.sourceHandle,
      e.targetHandle,
    ]),
  ]);
  // 文案、选中状态、Trace 更新都不需要重新搜索路径。
  const previousPorts = useRef<ReadonlyMap<string, CanvasPortSpec[]>>(
    new Map(),
  );
  const geometry = useMemo(() => {
    const ports = getWorkflowPortLayouts(
      editor.nodes,
      editor.edges,
      previousPorts.current,
    );
    previousPorts.current = ports;
    return {
      ports,
      routes: new Map(
        routeWorkflowEdges(editor.nodes, editor.edges, ports).map((e) => [
          e.id,
          e.data!.route,
        ]),
      ),
    };
  }, [geometryKey]);
  const updateNodeInternals = useUpdateNodeInternals();
  const portMeasurementKey = JSON.stringify(
    editor.nodes.map(({ id, measured }) => [id, measured, geometry.ports.get(id)]),
  );
  useEffect(() => {
    // 受控节点接收实测尺寸后，也要刷新端口边界，否则布局相同的连线可能一直不渲染。
    updateNodeInternals([...geometry.ports.keys()]);
  }, [portMeasurementKey, updateNodeInternals]);
  const projected = run ? projectRunCanvas(editor.nodes, editor.edges, run) : editor;
  const nodes = projected.nodes.map((node) => ({
    ...node,
    data: { ...node.data, portLayout: geometry.ports.get(node.id) },
  }));
  const edges = projected.edges.map((e) => ({
    ...e,
    label:
      e.label ??
      (() => {
        const source = editor.nodes.find((node) => node.id === e.source)?.data
          .node;
        return source && source.ports.outputs.length > 1
          ? source.ports.outputs.find((port) => port.id === e.sourceHandle)
              ?.name
          : undefined;
      })(),
    data: { ...e.data!, route: geometry.routes.get(e.id) },
  }));
  return (
    <div
      ref={container}
      className={`workflow-canvas ${panMode ? "is-pan-mode" : ""}`}
      onDragOver={readOnly ? undefined : editor.onDragOver}
      onDrop={readOnly ? undefined : editor.onDrop}
    >
      <ReactFlow<Node<WorkflowFlowData>, Edge<WorkflowFlowEdgeData>>
        onNodeClick={() => {
          if (!panMode) onInspect();
        }}
        onEdgeClick={() => {
          if (!panMode) onInspect();
        }}
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={editor.onNodesChange}
        onEdgesChange={readOnly ? undefined : editor.onEdgesChange}
        onConnect={readOnly ? undefined : editor.onConnect}
        onReconnect={readOnly ? undefined : editor.onReconnect}
        isValidConnection={(connection) => {
          const result = editor.checkConnection(connection);
          lastCheck.current = result;
          return result.valid;
        }}
        onConnectStart={() => {
          lastCheck.current = null;
          editor.setConnectionHint(null);
        }}
        onConnectEnd={() => {
          const result = lastCheck.current;
          if (result && !result.valid)
            editor.setConnectionHint(result.reason ?? "端口不兼容。");
        }}
        connectionMode={ConnectionMode.Loose}
        connectionRadius={26}
        reconnectRadius={12}
        connectionLineComponent={WorkflowConnectionLine}
        onSelectionChange={({ nodes, edges }) => {
          editor.setSelectedNodeIds(new Set(nodes.map((node) => node.id)));
          editor.setSelectedEdgeIds(new Set(edges.map((edge) => edge.id)));
        }}
        onPaneClick={() => {
          if (!panMode) {
            editor.setSelectedNodeIds(new Set());
            editor.setSelectedEdgeIds(new Set());
          }
        }}
        onNodeDragStart={readOnly ? undefined : editor.onNodeDragStart}
        onNodeDragStop={readOnly ? undefined : editor.onNodeDragStop}
        onNodeDoubleClick={(_, node) => {
          const n = node.data.node;
          if (
            n.kind === "builtin" &&
            (n.type === "iteration" || n.type === "loop")
          )
            editor.enterContainer(n.id);
        }}
        multiSelectionKeyCode="Shift"
        selectionOnDrag={!panMode}
        selectionMode={SelectionMode.Partial}
        panOnDrag={panMode ? true : [1, 2]}
        panOnScroll
        zoomOnScroll={false}
        zoomOnPinch
        nodesDraggable={!readOnly && !panMode}
        nodesConnectable={!readOnly && !panMode}
        elementsSelectable={!panMode}
        deleteKeyCode={null}
        minZoom={0.2}
        maxZoom={2}
        fitView
        fitViewOptions={{ padding: 0.25, maxZoom: 0.9 }}
        defaultEdgeOptions={{ type: "workflow" }}
        colorMode={theme}
        proOptions={{ hideAttribution: true }}
        onlyRenderVisibleElements
      >
        <Background
          variant={BackgroundVariant.Dots}
          gap={20}
          size={1}
          color="var(--canvas-grid)"
        />
        <MiniMap
          style={{ width: 110, height: 72 }}
          pannable
          zoomable
          nodeColor="var(--text-muted)"
          maskColor="var(--canvas-minimap-mask)"
        />
      </ReactFlow>
      <WorkflowAlignmentOverlay guides={editor.alignLines} />
      {editor.connectionHint && (
        <div className="workflow-connection-hint" role="status">
          {editor.connectionHint}
        </div>
      )}
    </div>
  );
}
