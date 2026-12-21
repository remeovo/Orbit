import { expect, it } from "vitest";
import { workbenchProductEndpoint } from "../../../../src/mastra/workbench/workbench-tools.js";
it("产品回调仅使用部署固定回环出口，拒绝外部域名、凭据和非 HTTP 协议", () => {
  expect(workbenchProductEndpoint({}).href).toBe("http://127.0.0.1:3182/api/workbench/internal/tools");
  expect(workbenchProductEndpoint({ ORBIT_WORKBENCH_BFF_URL: "http://localhost:43182" }).port).toBe("43182");
  for (const url of ["https://evil.example", "http://localhost.evil.example", "file:///etc/passwd", "http://secret@127.0.0.1:3182"]) expect(() => workbenchProductEndpoint({ ORBIT_WORKBENCH_BFF_URL: url })).toThrow();
});
