import { createServer } from "node:http";
import { once } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { AgentController } from "../../../../src/nest/agent/agent.controller.js";
import { OrbitShutdownService } from "../../../../src/nest/orbit-shutdown.service.js";

describe("Agent chat stream", () => {
  it("客户端断开后解除等待，并让回合继续保存", async () => {
    const shutdown = new OrbitShutdownService();
    const drained = vi.fn();
    const controller = new AgentController({ async chat(_body, callbacks) {
      await callbacks?.onAssistantDelta?.("x".repeat(1024 * 1024));
      drained();
      return { ok: true, assistant: "saved" };
    } }, {} as never, shutdown);
    const server = createServer((_req, res) => {
      // 在写入回调前模拟网络关闭，确保 drain 等待者不会悬挂。
      const write = res.write.bind(res);
      res.write = ((chunk: string) => {
        if (chunk.includes("event: message.delta")) {
          setImmediate(() => res.destroy());
          return false;
        }
        return write(chunk);
      }) as typeof res.write;
      void controller.stream({}, res);
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("missing address");
    try {
      const response = await fetch(`http://127.0.0.1:${address.port}`);
      await expect(response.text()).rejects.toThrow();
      await vi.waitFor(() => expect(drained).toHaveBeenCalledOnce(), { timeout: 500 });
    } finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});
