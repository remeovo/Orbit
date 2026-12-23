import { afterEach, describe, expect, it, vi } from "vitest";
import { checkSystemConnections } from "./system-diagnostics";

const healthy = () => Response.json({ ok: true });
const ready = () => Response.json({ ok: true, ready: true });
afterEach(() => vi.unstubAllGlobals());

describe("系统连接诊断", () => {
  it("分别检查 BFF 和 Runtime，并明确区分 Runtime 的 503", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(healthy()).mockResolvedValueOnce(ready())
      .mockResolvedValueOnce(healthy()).mockResolvedValueOnce(Response.json({ ok: false, ready: false }, { status: 503 }));
    vi.stubGlobal("fetch", fetcher);
    const { signal } = new AbortController();
    await expect(checkSystemConnections(signal)).resolves.toEqual({ bff: "ready", runtime: "ready" });
    await expect(checkSystemConnections(signal)).resolves.toEqual({ bff: "ready", runtime: "unavailable" });
    expect(fetcher.mock.calls.map(([path, options]) => [path, options.cache])).toEqual([
      ["/api/healthz", "no-store"], ["/api/readyz", "no-store"], ["/api/healthz", "no-store"], ["/api/readyz", "no-store"],
    ]);
  });
  it("BFF 不可达时，Runtime 显示未知并跳过后续探测", async () => {
    const fetcher = vi.fn().mockRejectedValueOnce(new TypeError("Failed to fetch"));
    vi.stubGlobal("fetch", fetcher);
    await expect(checkSystemConnections(new AbortController().signal)).resolves.toEqual({ bff: "unavailable", runtime: "unknown" });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("离开页面时取消请求，取消结果不当作连接失败", async () => {
    const controller = new AbortController();
    const fetcher = vi.fn((_path, options: RequestInit) => new Promise((_resolve, reject) => {
      options.signal?.addEventListener("abort", () => reject(options.signal?.reason), { once: true });
    }));
    vi.stubGlobal("fetch", fetcher);
    const checking = checkSystemConnections(controller.signal);
    controller.abort();
    await expect(checking).rejects.toMatchObject({ name: "AbortError" });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
