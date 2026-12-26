import type { BuilderRunProgress } from "@orbit/runtime-contracts";
import { randomBytes } from "node:crypto";
import { matchesAgentServiceToken } from "@orbit/service-auth";
import { WorkbenchError } from "./workbench.errors.js";

/** 内部执行身份。childUsage.reservedTokens 用于主回合累计配额，Workflow 设计用量记录在任务 progress。 */
export type WorkbenchGrant = { sessionId: string; turnId: string; controller: AbortController; calls: number; mainProgress?: BuilderRunProgress; childUsage: { calls: number; reservedTokens: number; toolCalls: number }; activeDesign: boolean };
/** 临时授权绑定原请求，停止/结束即失效；服务令牌不能单独获得业务权限。 */
export class WorkbenchGrants {
  private readonly grants = new Map<string, WorkbenchGrant>();
  constructor(private readonly serviceToken?: string) {}
  open(sessionId: string, turnId: string) {
    if (this.grants.size >= 4) throw new WorkbenchError("WORKBENCH_BUSY", "主助手并发回合已达到上限。", 429);
    const token = randomBytes(48).toString("base64url");
    const grant: WorkbenchGrant = { sessionId, turnId, controller: new AbortController(), calls: 0, childUsage: { calls: 0, reservedTokens: 0, toolCalls: 0 }, activeDesign: false };
    this.grants.set(token, grant); return { token, grant };
  }
  require(token: string | undefined, authorization?: string) {
    if (this.serviceToken && !matchesAgentServiceToken(authorization, this.serviceToken)) throw new WorkbenchError("WORKBENCH_FORBIDDEN", "内部服务身份无效。", 403);
    const grant = token && this.grants.get(token);
    if (!grant || grant.controller.signal.aborted) throw new WorkbenchError("WORKBENCH_FORBIDDEN", "本轮工具授权不存在或已失效。", 403);
    return grant;
  }
  progress(token: string, progress: BuilderRunProgress) { const grant = this.grants.get(token); if (grant) grant.mainProgress = progress; }
  close(token: string) { const grant = this.grants.get(token); grant?.controller.abort(); this.grants.delete(token); }
  abort(sessionId: string, turnId: string) {
    for (const grant of this.grants.values()) if (grant.sessionId === sessionId && grant.turnId === turnId) grant.controller.abort();
  }
}
