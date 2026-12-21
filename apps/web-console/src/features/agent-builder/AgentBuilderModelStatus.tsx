import { builderModelBlockedReason, type AgentBuilderCatalog, type AgentBuilderSession } from "@orbit/runtime-contracts";

/** 声明、配置检查与真实回合记录分开展示；不把未知能力或未测试连接标为已验证。 */
export function AgentBuilderModelStatus({ catalog, modelId, session }: { catalog: AgentBuilderCatalog; modelId: string; session?: AgentBuilderSession | null }) {
  if (!modelId) return null;
  const model = catalog.models.find(model => model.reference === modelId);
  const capability = model?.capabilities;
  const blocked = !model ? "当前规划模型不在目录中，请刷新并选择可用修订。" : builderModelBlockedReason(capability);
  const turn = [...(session?.turns ?? [])].reverse().find(turn => turn.modelId === modelId && turn.status !== "running");
  const reply = turn?.status === "succeeded" ? session?.messages.find(message => message.id === `${turn.id}-reply`) : undefined;
  const labels = { succeeded: "最近搭建成功", failed: "最近搭建失败", cancelled: "最近搭建已取消", interrupted: "最近搭建被中断", running: "运行中" };
  return <details className="ab-model-status"><summary>模型能力 · {capability?.tools === "supported" ? "工具：声明支持" : capability?.tools === "unsupported" ? "工具：不支持" : "工具：未知"} · {blocked ? "配置受限" : turn ? labels[turn.status] : "尚未调用验证"}</summary>
    {blocked ? <p role="status">{blocked}</p> : <p>{capability?.configuration === "ready" ? "本地连接检查通过。" : "能力信息未提供。"}可用性仍取决于上游服务、账户余额和当前请求。</p>}
    <p>上下文容量：{capability?.contextWindowTokens !== undefined ? `${capability.contextWindowTokens.toLocaleString()} tokens（配置声明）` : "未知；执行时采用部署预算上限，不代表模型实际容量"}。</p>
    <p>保存连接与读取目录不会调用模型；未知工具能力可试用，但不能视为已支持。</p>
    {turn ? <p>{labels[turn.status]} · {new Date(turn.finishedAt ?? turn.startedAt).toLocaleString()}{turn.error ? ` · ${turn.error.code}` : ""}。这是当前会话的历史结果，不是实时健康检测。</p> : null}
    {reply?.contextSnapshot ? <p>该回合实际上下文预算：{reply.contextSnapshot.contextWindowTokens.toLocaleString()} tokens；估算输入 {reply.contextSnapshot.estimatedInputTokens.toLocaleString()} tokens。</p> : null}
    {turn?.status === "succeeded" ? <p>{turn.operations?.some(operation => operation.status === "succeeded") ? "该回合已实际完成工具调用。" : "该回合没有成功工具调用，工具能力仍未验证。"}</p> : null}
  </details>;
}
