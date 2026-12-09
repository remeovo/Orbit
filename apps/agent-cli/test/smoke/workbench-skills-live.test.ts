import { createServer } from "node:net";
import { expect, it, vi } from "vitest";
import type { WorkbenchAttachment, WorkbenchSessionView } from "@orbit/runtime-contracts";
import type { WorkflowRunSnapshot } from "@orbit/workflow-core";
import { createBuilderLiveHttp } from "../fixtures/builder-live-http.js";

it.skipIf(!process.env.ORBIT_WORKBENCH_SKILLS_LIVE).each([
  { name: "术语翻译", marker: "技能验证：", instructions: "将输入英文翻成简洁中文，保留 Orbit 和全部数字，不解释不自我介绍。", text: "Orbit shipped 120 items.", number: "120" },
  { name: "行动项提取", marker: "待办验证：", instructions: "只提取输入中明确承诺的行动项和负责人，保留 Orbit 和全部数字，不添加任务，不解释不自我介绍。", text: "小李承诺12月8日提交Orbit文档，其他人仅讨论了配色。", number: "8" },
])("真实主助手 $name：附件→导入→安装→绑定→真实生效→解除卸载", async scenario => {
  const root = process.env.ORBIT_WORKBENCH_LIVE_CONNECTION_ROOT, modelId = process.env.ORBIT_WORKBENCH_LIVE_MODEL;
  if (!root || !modelId) throw new Error("需要显式模型和连接目录。");
  const socket = createServer(); await new Promise<void>(r => socket.listen(0, "127.0.0.1", r)); const address = socket.address(); if (!address || typeof address === "string") throw new Error("port"); const port = address.port; await new Promise<void>(r => socket.close(() => r()));
  const qa = await createBuilderLiveHttp(root, port, { ORBIT_WORKBENCH_BFF_URL: `http://127.0.0.1:${port}` });
  try {
    const skillId = "qa-workbench-terminology", marker = scenario.marker;
    const content = { skillPackageVersion: "1.0", files: [{ path: "SKILL.md", content: `---\nname: ${skillId}\ndescription: 给英文翻译增加固定前缀和术语规则\n---\n# 翻译规则\n${scenario.instructions}每次输出必须以“${marker}”开头。` }, { path: "skill.json", content: JSON.stringify({ id: skillId, name: "术语固定前缀", description: "翻译规则", version: "1.0.0", runtime: "prompt", permissions: [], entry: "SKILL.md" }) }] };
    let view = await qa.api<WorkbenchSessionView>("/api/workbench/sessions", { modelId });
    const attachment = await qa.api<WorkbenchAttachment>(`/api/workbench/sessions/${view.id}/attachments`, { name: "qa-terminology.json", package: content });
    expect(JSON.stringify(attachment)).not.toContain("将输入英文");
    const { agent } = await qa.api<{ agent: { id: string; revision: number } }>("/api/agents", { name: `QA${scenario.name}`, systemPrompt: "根据输入执行已绑定技能的任务，严格遵循技能格式，不自我介绍。", configuration: { modelId } });
    async function turn(message: string) {
      const path = `/api/workbench/sessions/${view.id}`, payload = { turnId: crypto.randomUUID(), revision: view.revision, message };
      await qa.api(path + "/messages", payload);
      await vi.waitFor(async () => { view = await qa.api(path); expect(view.turns.at(-1)?.status).not.toBe("running"); }, { timeout: 70000, interval: 300 });
      if (view.turns.at(-1)?.status !== "succeeded") console.log("SKILL_LIVE_FAILURE", JSON.stringify({ turn: view.turns.at(-1), operations: view.operations.map(({ tool, status, error }) => ({ tool, status, error })) }));
      expect(view.turns.at(-1)?.status).toBe("succeeded"); expect((await qa.api<{ replayed: boolean }>(path + "/messages", payload)).replayed).toBe(true);
    }
    await turn(`请查看本会话JSON附件 ${attachment.id} 的校验摘要，然后将它导入本机Skill Hub。仅导入，不安装、不绑定Agent、不运行，也不向远端发布。`);
    expect(view.operations.some(op => op.tool === "import_skill_attachment" && op.status === "succeeded")).toBe(true);
    const skill = (await qa.api<{ skills: Array<{ id: string; installed: boolean }> }>("/api/skills")).skills.find(item => item.id === skillId)!; expect(skill.installed).toBe(false);
    await turn(`请安装已经本地导入的技能 ${skillId}，精确版本1.0.0，不修改Agent、不试跑。`);
    await turn(`请读取卡片 ${agent.id} 的最新revision，然后绑定已安装技能 ${skillId} 的精确版本1.0.0，保留职责、模型和工具权限，不试跑。`);
    const card = (await qa.api<{ agents: Array<{ id: string; revision: number; skills: Array<{ skillId: string; version: string }> }> }>("/api/agents")).agents.find(item => item.id === agent.id)!;
    expect(card.skills).toMatchObject([{ skillId, version: "1.0.0" }]);
    await turn(`请独立试跑刚绑定技能的卡片 ${agent.id} 最新配置，输入 ${JSON.stringify({ text: scenario.text })}，只启动一次，不修改卡片和技能。`);
    const runId = view.resources.find(item => item.type === "run")?.id; expect(runId).toBeDefined();
    let run!: WorkflowRunSnapshot;
    await vi.waitFor(async () => { run = await qa.api(`/api/workflow-runs/${runId}`); expect(run.status).toBe("succeeded"); }, { timeout: 60000, interval: 300 });
    const output = JSON.stringify(run.output); for (const word of [marker, "Orbit", scenario.number]) expect(output).toContain(word);
    await turn(`请从卡片 ${agent.id} 解除技能 ${skillId} 版本1.0.0，先读最新卡片revision；只解除绑定，不卸载、不修改其他配置。`);
    await turn(`现在请卸载技能 ${skillId} 的精确版本1.0.0，保留本地包。`);
    expect((await qa.api<{ skills: Array<{ id: string; installed: boolean }> }>("/api/skills")).skills.find(item => item.id === skillId)?.installed).toBe(false);
    expect((await qa.api<{ agents: Array<{ id: string; skills: unknown[] }> }>("/api/agents")).agents.find(item => item.id === agent.id)!.skills).toHaveLength(0);
    console.log("WORKBENCH_SKILL_LIVE_RESULT", JSON.stringify({ scenario: scenario.name, modelId, fixedVersion: "1.0.0", output: run.output, lifecycle: ["validated", "imported", "installed", "bound", "tested", "unbound", "uninstalled"], runs: view.resources.filter(item => item.type === "run").length }));
  } finally { await qa.close(); }
}, 600000);
