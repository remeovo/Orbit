import { WorkspaceDisclosure } from "../../../components/controls/WorkspaceDisclosure";
import { Checkbox } from "../../../components/beui/components/motion/checkbox";
import { Input } from "../../../components/beui/components/motion/input";
import { Button } from "../../../components/beui/components/motion/button/base";
import { useEffect, useState } from "react";
import { fetchAgentTools, type AgentToolOption } from "../../../api/index";
import { agentToolGroup, agentToolLabels } from "../lib/agent-tool-groups";

/** 逐项授权 Agent 可调用的真实工具，内部管理工具默认收起。 */
export function AgentToolFields({
  value,
  onChange,
}: {
  value: string[];
  onChange: (ids: string[]) => void;
}) {
  const [tools, setTools] = useState<AgentToolOption[]>([]);
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [query, setQuery] = useState("");
  async function load() {
    try {
      setTools(await fetchAgentTools());
      setError("");
      setLoaded(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "工具目录加载失败。");
    }
  }
  useEffect(() => {
    void load();
  }, []);
  const filtered = tools.filter((tool) =>
    `${agentToolLabels[tool.name] ?? ""} ${tool.name} ${tool.description}`
      .toLowerCase()
      .includes(query.toLowerCase()),
  );
  function group(name: string) {
    const entries = filtered.filter(
      (tool) => agentToolGroup(tool.name) === name,
    );
    if (!entries.length) return null;
    return (
      <fieldset className="agent-tool-group" key={name}>
        <legend>{name}</legend>
        {entries.map((tool) => (
          <Checkbox
            key={tool.name}
            className="agent-tool-option"
            label={agentToolLabels[tool.name] || tool.name}
            description={`${tool.name} · ${tool.description}`}
            checked={value.includes(tool.name)}
            onCheckedChange={checked => onChange(checked ? [...value, tool.name] : value.filter(id => id !== tool.name))}
          />
        ))}
      </fieldset>
    );
  }
  return (
    <WorkspaceDisclosure label={<>工具授权 · 已授权 {value.length} 项</>} className="agent-capabilities">
      <p className="draft-sub">
        控制这个 Agent
        能执行哪些操作。默认只生成回答；勾选后才能读取文件、执行命令等。绑定技能不会自动授权工具。
      </p>
      <div className="field">
        <label htmlFor="agent-tool-search">查找能力</label>
        <Input
          id="agent-tool-search"
          classNames={{ field: "workspace-input-field", input: "" }}
          placeholder="搜索名称或工具 ID"
          value={query}
          onChange={(nextValue) => setQuery(nextValue)}
        />
      </div>
      {error ? (
        <p role="alert" className="agent-field-error">
          {error}{" "}
          <Button
            type="button"
            className="btn btn-ghost btn-sm" variant="outline" size="sm"
            onClick={() => void load()}
          >
            重试
          </Button>
        </p>
      ) : !loaded ? (
        <p role="status">加载工具目录…</p>
      ) : null}
      <div className="agent-tool-list">
        {["文件", "命令", "记忆", "技能与任务"].map(group)}
        <WorkspaceDisclosure label={<>
            高级工具 ·{" "}
            {
              filtered.filter(
                (tool) => agentToolGroup(tool.name) === "高级工具",
              ).length
            }
          </>} className="agent-internal-tools">

          {group("高级工具")}
        </WorkspaceDisclosure>
      </div>
      {loaded
        ? value
            .filter((id) => !tools.some((tool) => tool.name === id))
            .map((id) => (
              <div className="agent-unavailable-tool" key={id}>
                <span>{id} · 当前不可用</span>
                <Button
                  type="button"
                  className="btn btn-ghost btn-sm" variant="outline" size="sm"
                  onClick={() => onChange(value.filter((item) => item !== id))}
                >
                  移除授权
                </Button>
              </div>
            ))
        : null}
    </WorkspaceDisclosure>
  );
}
