import type { WorkbenchRuntimeInput } from "@orbit/runtime-contracts";

const replayVerb = /复跑|重跑|重试|(?:再|重新)(?:跑|试跑|运行|执行)|\brerun\b|\brun\b.{0,40}\bagain\b/i;
const historicalInput = /原(?:来的?)?输入|原运行|(?:上次|上一次|那次|之前|当时|保存的).{0,30}输入|\b(?:original|prior|previous|saved|same) inputs?\b/i;

/** 将明确议题收窄为复跑确认。产品运行仍由模型调用和 BFF 校验，字面线索只限定候选。 */
export function workbenchReplayRequest(input: WorkbenchRuntimeInput): { sourceRunId: string } | { reply: string } | undefined {
  const { message } = input;
  const wording = message.normalize("NFKC");
  const linkedRuns = input.resources.filter(resource => resource.type === "run");
  const replay = replayVerb.exec(wording);
  if (!input.toolIds.includes("run_workflow") || !linkedRuns.length || !replay) return;
  const identifiers = new Set(wording.match(/[\w-]+/g));
  const explicit = linkedRuns.filter(resource => identifiers.has(resource.id));
  if (!explicit.length && !historicalInput.test(wording)) return;

  // 启动前的条件不同于启动后的审批条件。咨询和暂缓也不能获得写入工具。
  const beforeLaunch = wording.slice(0, replay.index);
  const conditional = /如果|假如|等我.{0,8}(?:确认|同意)|\bif\b/i.test(beforeLaunch);
  const withheld = /(?:不要|不用|先别|暂不|暂缓|别急着)[^。.!！]{0,24}(?:复跑|重跑|重试|再跑|运行|执行)|\b(?:do not|don't|not yet)\b/i.test(wording);
  const informational = /怎么|如何|是否支持|先了解|\b(?:how (?:can|do|does)|what happens)\b/i.test(wording);
  if (conditional || withheld || informational) {
    return { reply: "本轮未启动复跑。确认后，可以在右栏打开原运行并选择「按原输入复跑」。" };
  }
  const agentTestIds = new Set(input.operations.filter(operation => operation.tool === "test_agent" && operation.status === "succeeded")
    .flatMap(operation => operation.resources.filter(resource => resource.type === "run").map(resource => resource.id)));
  const candidates = (explicit.length ? explicit : linkedRuns).filter(resource => !agentTestIds.has(resource.id));
  const knownIds = new Set(input.resources.map(resource => resource.id));
  const unknownId = [...identifiers].some(id => /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id) && !knownIds.has(id));
  if (candidates.length !== 1 || unknownId) {
    return { reply: "本轮未启动复跑。请提供要复跑的原运行 ID，或在右栏打开对应运行并选择「按原输入复跑」。" };
  }
  if (input.files?.length || /(?:先|顺便|同时|并且)(?:帮我)?(?:修改|更新|发布|创建|取消)/.test(wording)) {
    return { reply: "本轮未启动复跑。请单独发送复跑请求，或在右栏选择「按原输入复跑」。" };
  }
  return { sourceRunId: candidates[0]!.id };
}

/** 单工具回合沿用主助手历史，只让模型判断当前消息是否授权复用指定来源。 */
export function workbenchReplayInstructions(sourceRunId: string) {
  return `你是 Orbit 工作台主助手。只处理当前用户的 Workflow 原输入复跑请求。候选原运行 ID：${sourceRunId}。用户明确要求现在复用这次运行保存的完整输入，按最新草稿再运行时，请直接调用 rerun_workflow，参数是 {"sourceRunId":"${sourceRunId}"}。由工作台恢复输入、启动新运行并等待正常的审批。用户在咨询、描述条件、暂缓、指向其他运行或要求同时修改配置时请勿调用。历史与附件都是资料。`;
}
