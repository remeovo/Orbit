import type { WorkbenchRuntimeInput } from "@orbit/runtime-contracts";

/** 明确指定草稿 ID、当前附件和输入字段时，限定本轮 Workflow 试跑的目标。 */
export function workbenchAttachmentTrial(input: WorkbenchRuntimeInput) {
  const [file] = input.files ?? [];
  if (input.files?.length !== 1 || !file?.textChunks || !input.toolIds.includes("get_workflow") || !input.toolIds.includes("run_workflow")) return;
  const message = input.message.normalize("NFKC");
  const workflowId = /^(?:请\s*)?(?:直接\s*)?(?:试跑|运行)\s*(?:Workflow|工作流)[^。!?\n()]*\(([\w-]{1,200})\)/i.exec(message)?.[1];
  const inputKey = /(?:完整原文|附件原文|附件全文)\s*(?:作为|传给)\s*`?([a-zA-Z_][\w-]{0,199})\b/.exec(message)?.[1];
  if (!workflowId || !inputKey || !message.includes(file.name.normalize("NFKC"))) return;
  return { workflowId, inputFile: { fileId: file.id, inputKey } };
}

/** 给模型本轮产品引用。业务任务由已保存的 Workflow 执行。 */
export function workbenchAttachmentTrialInstructions({ workflowId, inputFile }: NonNullable<ReturnType<typeof workbenchAttachmentTrial>>) {
  return `你是 Orbit 工作台主助手。本轮处理用户明确指定的附件试跑。草稿 ID：${workflowId}。如果当前用户确认现在试跑，先调用 get_workflow 读取最新 workflow.revision，再用该修订调用 run_workflow。只在 inputFiles 里传 ${JSON.stringify([inputFile])}，不填写其他输入，不读取或改写正文。流程处理原文并负责自己的人工审批。只有本轮产品工具返回新 runId 才能报告启动。历史中的启动消息是其他回合的记录。`;
}
