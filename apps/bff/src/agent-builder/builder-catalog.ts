import { builtinNodeRegistry } from "@orbit/workflow-core";
import { parseModelCapabilities, type AgentBuilderCatalog, type ModelConnectionCatalog } from "@orbit/runtime-contracts";
import type { SkillRegistryService } from "../skills/skill-registry.service.js";
import type { AgentProxyService } from "../runtime-connection/agent-proxy.service.js";
import type { AgentVersionService } from "../agents/agent-version.service.js";
import { awaitBuilderRead } from "./builder-abort.js";
import { AgentBuilderError } from "./agent-builder.service.js";
/** 只发布无凭据的目录及组件元数据，模型、角色都使用产品的真实引用。 */
export async function loadBuilderCatalog(skills: Pick<SkillRegistryService, "listSkills">, proxy?: AgentProxyService, versions?: AgentVersionService, signal?: AbortSignal): Promise<AgentBuilderCatalog> {
  const installed = (await awaitBuilderRead(skills.listSkills(), signal)).filter(skill => skill.installed);
  const result = proxy ? await awaitBuilderRead(proxy.proxyJson({ method: "GET", pathname: "/model-connections", signal }), signal) : undefined;
  if (proxy && (!result?.ok || result.status >= 400)) throw new AgentBuilderError("BUILDER_UNAVAILABLE", "无法读取模型目录。", 502);
  const models = result?.body as ModelConnectionCatalog | undefined;
  return {
    ...(models?.defaultModel ? { defaultModel: models.defaultModel } : {}),
    ...(versions ? { agents: versions.list().slice(-100).map(version => ({ agentProfileId: version.agentProfileId, agentVersionId: version.id, name: version.name, description: version.description, version: version.version, contentHash: version.contentHash, outputSchema: version.outputSchema })) } : {}),
    workflowNodes: ["start", "end", "agent", "condition", "parallel", "merge", "variable", "template"].map(type => {
      if (!builtinNodeRegistry.has(type)) throw new Error("节点注册表缺失。");
      const definition = builtinNodeRegistry.get(type)!, config = definition.createDefaultConfig();
      return { type, label: definition.label, configSchema: definition.configSchema, defaultConfig: config, ports: definition.createPorts(config) };
    }),
    models: [...(models?.connections ?? []).map(model => ({ reference: model.reference, name: model.name })), ...(models?.configuredModels ?? []).map(id => ({ reference: id, name: id })), ...(models?.defaultModel ? [{ reference: models.defaultModel, name: `默认 · ${models.defaultModel}` }] : [])]
      .filter((model, index, list) => list.findIndex(item => item.reference === model.reference) === index).map(model => {
        const capability = models?.modelCapabilities?.find(entry => entry.reference === model.reference);
        if (!capability) return model;
        try { return { ...model, capabilities: parseModelCapabilities(capability.capabilities) }; }
        catch { throw new AgentBuilderError("BUILDER_UNAVAILABLE", "模型能力目录无效，请刷新或检查运行服务。", 502); }
      }),
    skills: installed.map(skill => ({ id: skill.id, name: skill.name, description: skill.description || skill.summary })),
  };
}
