import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { OpenBaoModelClient } from "../../src/openbao-model-client.js";
import { runWithServiceTenant } from "../../src/tenant-context.js";

it("uses a create-only personal path for the key and reads only the exact revision", async () => {
  const root = await mkdtemp(join(tmpdir(), "orbit-personal-model-"));
  try {
    const tokenFile = join(root, "token");
    await writeFile(tokenFile, "temporary-fixture-token", { mode: 0o600 });
    const calls: { url: string; init?: RequestInit }[] = [];
    const fetchFixture = vi.fn<typeof fetch>(async (input, init) => {
      calls.push({ url: String(input), init });
      return Response.json({ data: init?.method === "POST" ? { version: 1 } : {
        data: { apiKey: "fixture-key" }, metadata: { version: 1, destroyed: false, deletion_time: "" },
      } });
    });
    const client = new OpenBaoModelClient({ baseURL: "http://127.0.0.1:8200", mount: "orbit-models", tokenFile }, fetchFixture);
    const reference = { name: "generated-name", version: 1 };
    const actor = { issuer: "https://example.com", tenantId: "personal:account-a", subject: "account-a" };
    await runWithServiceTenant(actor, () => client.createPersonalApiKey(reference, "fixture-key"));
    expect(calls[0].url).toMatch(/\/data\/personal\/[a-f0-9]{64}\/models\/generated-name$/);
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ options: { cas: 0 }, data: { apiKey: "fixture-key" } });
    await expect(runWithServiceTenant(actor, () => client.readApiKey(reference))).resolves.toBe("fixture-key");
    expect(calls[1].url).toBe(calls[0].url + "?version=1");
    await expect(runWithServiceTenant({ ...actor, tenantId: "org-a" }, () => client.createPersonalApiKey(reference, "fixture-key"))).rejects.toThrow();
    expect(fetchFixture).toHaveBeenCalledTimes(2);
  } finally { await rm(root, { recursive: true, force: true }); }
});
