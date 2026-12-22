import { createServer } from "node:net";
import { expect, it, vi } from "vitest";
import type { AgentBuilderSession, WorkbenchSessionView } from "@orbit/runtime-contracts";
import type { AgentVersion, WorkflowRunSnapshot } from "@orbit/workflow-core";
import { createBuilderLiveHttp } from "../fixtures/builder-live-http.js";

const cases = [
  {
    id: "revision",
    text: "Workflow 草稿侧栏要允许手动改名、说明、节点名称，也要能把当前修改目标交给主对话里的 Agent。手工保存与 Agent 修改针对同一个草稿；提交时校验修订号。碰到另一个窗口先保存，不覆盖已经保存的版本，仍保留当前用户未提交的输入。用户可以读取最新草稿再决定是否保存。试跑只使用已保存的修订，过期试跑在启动前拒绝、保留仍适用的表单值，并由用户主动重新启动。",
  },
  {
    id: "approval",
    text: "六级工单在第三步结束之后等待人工审批。等待期间第 4 至第 6 步显示待执行；未获选分支继续显示已跳过。侧栏可查看原审批输入，输入意见后同意或拒绝。等待超过 60 秒时 Runtime 重启，审批决定必须恢复同一个运行，前三步不得重跑。相同决定重复提交不得再执行节点。如果用户在审批等待期间取消，后续交付不得执行。",
  },
  {
    id: "history",
    text: "从 Workflow 草稿、试跑表单或结果可打开该 Workflow 的运行历史。列表分页，活动运行优先。刷新或关闭侧栏后，仍可按原运行 ID 查看结果和启动时的定义。读历史时 BFF 核对当前页未结束项的 Runtime 状态；核对失败时已有记录仍可查看并能手动刷新。查看历史或详情都不能启动新运行。",
  },
];

// 以已验收的侧栏行为为准，覆盖后续明确否决的旧方案、测试动作和只读约束。
const qualityCases = [
  {
    id: "revision-conflict",
    text: "右侧栏手工改名、改说明和改节点名，主对话也可以让 Agent 改，同一份 Workflow 草稿按修订号保存。两个窗口都从修订 3 开始，另一窗口先保存了修订 4：当前提交拒绝，修订 4 留在服务端，当前窗口自己的未提交编辑也要留着。试跑只跑已保存的修订，修订过期在创建运行前拒绝，表单里仍适用的值保留。我之前说冲突后自动覆盖、试跑时自动改用最新修订，这两条都取消。用户读最新草稿后自行决定是否保存或重新发起试跑。",
    draft: "右侧栏和主对话编辑同一份草稿。另一个窗口抢先保存时，提示有冲突，然后把当前编辑自动覆盖到修订 4。过期试跑改用最新修订自动发起。",
  },
  {
    id: "approval-restart",
    text: "还是六级工单，第三步后人工审批，等审批时第 4 到 6 步显示待执行；条件判断已经排除的分支仍显示已跳过。侧栏可看原审批输入、填意见并同意或拒绝。验收时，测试员在审批等待超过 60 秒后手工重启 Runtime，这是验收动作，产品不会按 60 秒定时重启。再提交决定时沿用原运行 ID，前三步不重跑。同一个决定重复提交不得再次执行节点。如果审批等待期间取消，后续交付不得执行。",
    draft: "第三步后人工审批，侧栏展示审批输入并允许填写意见。等待超过 60 秒产品自动重启 Runtime，再按审批决定恢复原运行，前三步不重跑。",
  },
  {
    id: "history-readonly",
    text: "从草稿、试跑表单和结果都能打开这个 Workflow 的运行历史；分页，活动运行优先。关掉侧栏或刷新后，凭原运行 ID 查看结果和启动时的定义。打开历史时 BFF 只核对当前页未结束记录的 Runtime 状态，已完成和其他页不查。Runtime 暂时不可达时已有记录照常能看，并可手动刷新。查看历史、点详情或手动刷新都只读，不能创建新运行。产品没有自动用最新草稿跑一遍的行为，那只是评审中讨论过的方案。",
    draft: "从草稿、试跑表单、结果进入历史。分页时活动运行优先。打开历史会核对全部运行；Runtime 不可达时，自动用最新草稿启动一次以补齐数据。详情显示最新定义。",
  },
];

const profiles = [
  { name: "Orbit 验收拆解", systemPrompt: "根据输入 text 的原始产品需求，输出中文验收清单。用短条目描述可核查的行为，保留边界条件、失败路径与约束，不自行添加需求。仅输出清单。" },
  { name: "Orbit 验收审校", systemPrompt: "输入 text 是原始产品需求，draft 是同事的验收清单。逐句对照，补齐遗漏，修正冲突，保留否定条件和已正确的条目，删除原文没有支持的要求。只输出修订后的完整中文验收清单，不附解释。" },
  { name: "Orbit 验收汇总", systemPrompt: "输入 reviewed 是审校后的完整验收清单。整理格式与分组，保留每条独立行为、失败分支、数字和否定约束。可合并重复措辞，不能省略任何有效条款或添加要求。只输出最终中文验收清单。" },
];

function resultText(value: unknown) {
  expect(value).toMatchObject({ text: expect.any(String) });
  const { text } = value as { text: string };
  expect(text.trim()).not.toBe("");
  return text;
}

it.skipIf(!process.env.ORBIT_WORKBENCH_COLLABORATION_LIVE)("真实主对话：用相同需求对照独立拆解和固定版本的多 Agent 审校汇总", async () => {
  const root = process.env.ORBIT_WORKBENCH_LIVE_CONNECTION_ROOT;
  const modelId = process.env.ORBIT_WORKBENCH_LIVE_MODEL;
  if (!root || !modelId) throw new Error("需要显式模型和隔离模型连接目录。");
  const socket = createServer();
  await new Promise<void>(resolve => socket.listen(0, "127.0.0.1", resolve));
  const address = socket.address();
  if (!address || typeof address === "string") throw new Error("无法分配隔离 BFF 端口。");
  await new Promise<void>(resolve => socket.close(() => resolve()));
  const qa = await createBuilderLiveHttp(root, address.port, { ORBIT_WORKBENCH_BFF_URL: `http://127.0.0.1:${address.port}` });
  const newSession = () => qa.api<WorkbenchSessionView>("/api/workbench/sessions", { modelId });

  async function turn(view: WorkbenchSessionView, message: string) {
    const path = `/api/workbench/sessions/${view.id}`;
    const id = crypto.randomUUID();
    await qa.api(`${path}/messages`, { turnId: id, revision: view.revision, message });
    let next!: WorkbenchSessionView;
    await vi.waitFor(async () => {
      next = await qa.api(path);
      expect(next.turns.find(item => item.id === id)?.status).toMatch(/^(succeeded|failed|interrupted|cancelled)$/);
    }, { timeout: 70000, interval: 250 });
    const completed = next.turns.find(item => item.id === id);
    const operations = next.operations.filter(item => item.turnId === id);
    expect(completed?.status, JSON.stringify({ id, error: completed?.error, reply: completed?.reply, operations })).toBe("succeeded");
    return { view: next, id, operations };
  }

  async function execute(view: WorkbenchSessionView, message: string, tool: "test_agent" | "run_workflow") {
    const turnStarted = Date.now();
    const completed = await turn(view, message);
    const operations = completed.operations.filter(item => item.tool === tool);
    expect(operations, JSON.stringify(completed.operations)).toHaveLength(1);
    const resources = operations[0]?.resources.filter(item => item.type === "run");
    expect(resources).toHaveLength(1);
    const runId = resources![0]!.id;
    let run!: WorkflowRunSnapshot;
    await vi.waitFor(async () => {
      run = await qa.api(`/api/workflow-runs/${runId}`);
      expect(run.status).toMatch(/^(succeeded|failed|cancelled|interrupted)$/);
    }, { timeout: 60000, interval: 250 });
    expect(run.status, JSON.stringify({ runId, error: run.error, nodeRuns: run.nodeRuns })).toBe("succeeded");
    if (run.startedAt === undefined || run.finishedAt === undefined) throw new Error(`运行 ${run.id} 缺少实际计时。`);
    return { ...completed, run, requestMs: Date.now() - turnStarted, durationMs: run.finishedAt - run.startedAt };
  }

  try {
    const versions: AgentVersion[] = [];
    for (const profile of profiles) {
      const { agent } = await qa.api<{ agent: { id: string } }>("/api/agents", { ...profile, configuration: { modelId } });
      const { version } = await qa.api<{ version: AgentVersion }>(`/api/agents/${agent.id}/versions`, {});
      versions.push(version);
    }
    const proposed = await turn(await newSession(), `我想测试一份需求有没有被漏拆。请设计「Orbit 需求验收审校」串行 Workflow。公开输入只有一个必填字符串 text。先让「Orbit 验收拆解」（固定版本 ${versions[0]!.id}）接收 text 原文。再把同一份 text 和拆解节点的 result.text（映射为 draft）传给「Orbit 验收审校」（固定版本 ${versions[1]!.id}）。第三步把审校节点的 result.text 映射为 reviewed 传给「Orbit 验收汇总」（固定版本 ${versions[2]!.id}）。最终只公开一个字符串 text，值是汇总的 result.text。需求已确定，先保存可审阅的方案，等我确认再生成画布。`);
    const task = proposed.view.tasks.find(item => item.kind === "workflow-design");
    const design = await qa.api<AgentBuilderSession>(`/api/agent-builder/sessions/${task?.designSessionId}`);
    expect(design.workflowDesign?.openQuestions, `设计回合 ${proposed.id} 不应重复询问原文已明确的输入映射。`).toEqual([]);
    expect(design.workflowDesign?.roles.map(role => role.agentVersionId).sort()).toEqual(versions.map(version => version.id).sort());
    expect(proposed.view.resources.filter(item => item.type === "workflow")).toHaveLength(0);
    const confirmed = await turn(proposed.view, `确认流程任务 ${task!.id}，请按已保存的方案生成一份可编辑 Workflow 草稿，保留三个固定角色和映射。`);
    const workflows = confirmed.view.resources.filter(item => item.type === "workflow");
    expect(workflows).toHaveLength(1);
    const workflowId = workflows[0]!.id;
    console.log("COLLAB_DESIGN", JSON.stringify({ designTurn: proposed.id, confirmTurn: confirmed.id, workflowId, versions: versions.map(version => version.id) }));

    const inputs = process.env.ORBIT_WORKBENCH_COLLABORATION_QUALITY === "1" ? qualityCases : cases;
    let workflowView = process.env.ORBIT_WORKBENCH_COLLABORATION_CONTINUITY ? confirmed.view : undefined;
    for (const repeat of [1, 2]) {
      for (const item of inputs) {
        const input = { text: item.text };
        const single = await execute(await newSession(), `请读取「Orbit 验收拆解」Agent（卡片 ID ${versions[0]!.agentProfileId}），按它最新保存的修订，独立试跑一次。请把以下 JSON 原样传入试跑 ${JSON.stringify(input)}。`, "test_agent");
        const flow = await execute(workflowView ?? await newSession(), `请试跑${workflowView ? "刚保存" : "已有"}的「Orbit 需求验收审校」Workflow ${workflowId} 一次。输入为 ${JSON.stringify(input)}。请逐字保留输入，保持草稿原样。`, "run_workflow");
        if (workflowView) workflowView = flow.view;
        expect(single.run.inputs.testInputs).toEqual(input);
        resultText(single.run.output?.result);
        expect(single.run.inputs.testConfiguration).toMatchObject({ contentHash: versions[0]!.contentHash, modelId });
        expect(flow.run.workflowId).toBe(workflowId);
        expect(flow.run.inputs).toEqual(input);
        const children = Object.values(flow.run.childRuns ?? {}).filter(child => child.agentVersion);
        expect(children.map(child => child.agentVersion!.id).sort()).toEqual(versions.map(version => version.id).sort());
        const [first, review, summary] = versions.map(version => flow.run.nodeRuns[children.find(child => child.agentVersion?.id === version.id)!.parentNodeId]!);
        const firstText = resultText(first!.output?.result);
        const reviewedText = resultText(review!.output?.result);
        const finalText = resultText(summary!.output?.result);
        expect(first!.input).toEqual(input);
        expect(review!.input).toEqual({ text: item.text, draft: firstText });
        expect(summary!.input).toEqual({ reviewed: reviewedText });
        expect(flow.run.output).toEqual({ text: finalText });
        console.log("COLLAB_PAIR", JSON.stringify({ case: item.id, repeat,
          context: flow.view.turns.find(turn => turn.id === flow.id)?.contextSnapshot,
          single: { run: single.run.id, turn: single.id, durationMs: single.durationMs, requestMs: single.requestMs, output: single.run.output },
          flow: { run: flow.run.id, turn: flow.id, durationMs: flow.durationMs, requestMs: flow.requestMs, firstText, reviewedText, finalText },
        }));
        if (repeat === 1 && "draft" in item) {
          const reviewInput = { ...input, draft: item.draft };
          const reviewer = versions[1]!;
          const seeded = await execute(await newSession(), `请读取「Orbit 验收审校」Agent（卡片 ID ${reviewer.agentProfileId}），按它最新保存的修订，单独试跑一次。请把以下 JSON 原样传入试跑 ${JSON.stringify(reviewInput)}。`, "test_agent");
          expect(seeded.run.inputs.testInputs).toEqual(reviewInput);
          expect(seeded.run.inputs.testConfiguration).toMatchObject({ contentHash: reviewer.contentHash, modelId });
          console.log("COLLAB_REVIEW_PROBE", JSON.stringify({ case: item.id, turn: seeded.id, run: seeded.run.id, text: resultText(seeded.run.output?.result) }));
        }
      }
    }
    if (workflowView) {
      expect(workflowView.resources.filter(item => item.type === "workflow").map(item => item.id)).toEqual([workflowId]);
      expect(workflowView.resources.filter(item => item.type === "run")).toHaveLength(6);
      expect(workflowView.history.totalTurns).toBe(8);
      expect(workflowView.turns.map(turn => turn.status)).toEqual(Array(8).fill("succeeded"));
    }
  } finally {
    await qa.close();
  }
}, 900000);
