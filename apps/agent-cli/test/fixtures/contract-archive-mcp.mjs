import { createInterface } from "node:readline";

const send = (id, result) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
const string = { type: "string" };
const host = new AbortController();
process.stdin.once("end", () => host.abort());
const tools = [
  { name: "archive_contract", properties: { content: string, operationId: string, inputHash: string }, required: ["content"] },
  { name: "lookup_contract", properties: { operationId: string }, required: ["operationId"] },
];

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  if (method === "initialize") send(id, { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "contract-archive", version: "1" } });
  if (method === "tools/list") send(id, { tools: tools.map(({ name, properties, required }) => ({ name, description: name,
    inputSchema: { type: "object", properties, required, additionalProperties: false } })) });
  if (method === "tools/call") {
    const operation = params.name === "archive_contract" ? "write" : "lookup";
    try {
      const response = await fetch(`${process.argv[2]}/${operation}`, {
        method: "POST", signal: host.signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify(params.arguments),
      });
      if (response.status === 410) {
        process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32000, message: "archive MCP session expired" } })}\n`);
        continue;
      }
      if (!response.ok) throw new Error(`archive service HTTP ${response.status}`);
      send(id, { content: [], structuredContent: await response.json() });
    } catch {
      if (host.signal.aborted) break;
      send(id, { content: [{ type: "text", text: "archive service did not return a response" }], isError: true });
    }
  }
}
