import type { AgentBuilderMessage, BuilderDesignMemory, BuilderMemoryFact } from "@orbit/runtime-contracts";

/** 摘要模型只能选择服务端提供的原文片段 ID，不能把转述包装成可核对引文。 */
export function summarySources(previous: BuilderDesignMemory | undefined, messages: AgentBuilderMessage[]) {
  const constraints = new Map<string, BuilderMemoryFact>(), questions = new Map<string, BuilderMemoryFact>();
  const add = (table: Map<string, BuilderMemoryFact>, prefix: string, fact: BuilderMemoryFact) => {
    const id = `${prefix}${table.size}`; table.set(id, fact); return { id, text: fact.text };
  };
  const prior = previous ? { summary: previous.summary,
    confirmedConstraints: previous.confirmedConstraints.map(fact => add(constraints, "c", fact)),
    openQuestions: previous.openQuestions.map(fact => add(questions, "q", fact)) } : undefined;
  const sources = messages.map(message => {
    const passages = [];
    for (let start = 0; start < message.content.length; start += 160) {
      const text = message.content.slice(start, start + 160);
      if (text) passages.push(add(message.role === "user" ? constraints : questions, message.role === "user" ? "c" : "q", { text, sourceMessageId: message.id }));
    }
    return { id: message.id, role: message.role, passages };
  });
  const resolve = (ids: unknown, table: Map<string, BuilderMemoryFact>) => {
    if (!Array.isArray(ids) || ids.length > 8 || new Set(ids).size !== ids.length) throw new Error("摘要来源选择无效。");
    return ids.map(id => { if (typeof id !== "string" || !table.has(id)) throw new Error("摘要选择了不存在的原文片段。"); return table.get(id)!; });
  };
  return { input: { previous: prior, messages: sources }, resolveConstraints: (ids: unknown) => resolve(ids, constraints), resolveQuestions: (ids: unknown) => resolve(ids, questions) };
}
