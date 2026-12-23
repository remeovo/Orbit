import { useEffect, useState } from "react";
import { measureOrganizationAgentContext, type BrowserIdentitySession } from "@orbit/runtime-contracts";
import { skillApi } from "./skills-api";
import type { useTenantTask } from "./use-tenant-task";

/** 已绑定技能可能来自两个目录或尚未加载的分页，按固定引用单独读取计量。 */
export function useSkillBindingBudget({ session, run, bindings, instructions, enabled, refresh }: {
  session: BrowserIdentitySession;
  run: ReturnType<typeof useTenantTask>["run"];
  bindings: readonly string[];
  instructions: string;
  enabled: boolean;
  refresh: number;
}) {
  const [result, setResult] = useState<{ bindings: readonly string[]; refresh: number; sizes?: number[] }>();
  useEffect(() => {
    if (!enabled || !bindings.length) return;
    let current = true;
    void run(async signal => {
      let sizes: number[] | undefined;
      try {
        const api = skillApi(session, signal);
        const versions = await Promise.all(bindings.map(reference => api.get(reference)));
        const knownSizes = versions.map(version => version.contextBytes).filter(bytes => bytes !== undefined);
        if (knownSizes.length === bindings.length) sizes = knownSizes;
      } catch (error) {
        if (current) throw error;
      } finally {
        if (current && !signal.aborted) setResult({ bindings, refresh, sizes });
      }
    });
    return () => { current = false; };
  }, [bindings, enabled, refresh, run, session]);
  if (!enabled) return {};
  if (!bindings.length) return { budget: measureOrganizationAgentContext(instructions, []) };
  if (result?.bindings !== bindings || result.refresh !== refresh) return { loading: true };
  return { budget: result.sizes ? measureOrganizationAgentContext(instructions, result.sizes) : undefined };
}
