import { createHash } from "node:crypto";
import { createClient } from "@libsql/client";
import { createServer } from "node:http";

export const contractArchiveReceipt = "ARCHIVE-EXTERNAL-30";

/** 独立归档服务先提交账本，再模拟写回执丢失、传输报错或查询不一致。 */
export async function startContractArchiveService() {
  const remote = createClient({ url: ":memory:" });
  await remote.execute("CREATE TABLE archives (operation_id TEXT PRIMARY KEY, input_hash TEXT NOT NULL, receipt TEXT NOT NULL)");
  const writeKeys: string[] = [], lookupKeys: string[] = [];
  const faults: { write: "lost" | "error" | "committed"; lookup: "missing" | "error" | "mismatch" | "committed" } = {
    write: "lost", lookup: "committed",
  };
  const archive = createServer(async (request, response) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      const args = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const key = String(args.operationId ?? "missing-orbit-key");
      if (request.url === "/write") {
        const inputHash = createHash("sha256").update(JSON.stringify({ content: args.content })).digest("hex");
        if (key === "missing-orbit-key" || inputHash !== args.inputHash) { response.writeHead(400).end(); return; }
        await remote.execute("INSERT OR IGNORE INTO archives VALUES (?, ?, ?)", [key, inputHash, contractArchiveReceipt]);
        writeKeys.push(key);
        if (faults.write === "lost") return;
        if (faults.write === "error") { response.writeHead(410).end(); return; }
      } else if (request.url === "/lookup") {
        lookupKeys.push(key);
        if (faults.lookup === "error") { response.writeHead(502).end(); return; }
      } else { response.writeHead(404).end(); return; }
      const { rows: [row] } = await remote.execute("SELECT * FROM archives WHERE operation_id = ?", [key]);
      const missing = !row || (request.url === "/lookup" && faults.lookup === "missing");
      response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(missing
        ? { state: "not_found", operationId: key }
        : { state: "committed", operationId: key, inputHash: request.url === "/lookup" && faults.lookup === "mismatch" ? "wrong-hash" : row.input_hash,
          receipt: row.receipt }));
    } catch (error) {
      response.writeHead(500).end(error instanceof Error ? error.message : String(error));
    }
  });
  await new Promise<void>(resolve => archive.listen(0, "127.0.0.1", resolve));
  const address = archive.address();
  if (!address || typeof address === "string") throw new Error("归档测试端口不可用。");
  return { url: `http://127.0.0.1:${address.port}`, faults, writeKeys, lookupKeys,
    async count() { return (await remote.execute("SELECT count(*) AS count FROM archives")).rows[0]?.count; },
    async close() {
      archive.closeAllConnections();
      await new Promise<void>(resolve => archive.close(() => resolve()));
      remote.close();
    },
  };
}
