import { useEffect, useState } from "react";
import type { OrganizationSkillDirectoryFilters, OrganizationSkillVersion } from "@orbit/runtime-contracts";
import { Button } from "../../components/beui/components/motion/button/base";
import { WorkspaceInput } from "../../components/controls/WorkspaceInput";
import { WorkspaceSelect } from "../../components/controls/WorkspaceSelect";
import { skillStateLabels } from "./TenantSkillDetail";

/** 按技能 ID 组织分页结果，搜索和状态筛选覆盖整个目录。 */
export function TenantSkillDirectory({ items, selected, filters, loading, hasMore, disabled, onFilter, onSelect, onReload }: {
  items: OrganizationSkillVersion[]; selected: string; filters: OrganizationSkillDirectoryFilters;
  loading: boolean; hasMore: boolean; disabled: boolean;
  onFilter: (filters: OrganizationSkillDirectoryFilters) => void; onSelect: (reference: string) => void; onReload: (append?: boolean) => void;
}) {
  const [search, setSearch] = useState(filters.query ?? "");
  useEffect(() => setSearch(filters.query ?? ""), [filters.query]);
  const groups = new Map<string, OrganizationSkillVersion[]>();
  for (const item of [...items].sort((left, right) => right.createdAt - left.createdAt || left.reference.localeCompare(right.reference))) {
    const versions = groups.get(item.skillId);
    if (versions) versions.push(item);
    else groups.set(item.skillId, [item]);
  }
  return <>
    <form className="grid gap-2" role="search" onSubmit={event => { event.preventDefault(); onFilter({ ...filters, query: search.trim() }); }}>
      <label>搜索技能<WorkspaceInput value={search} maxLength={80} placeholder="名称、ID 或版本" onChange={event => setSearch(event.target.value)} /></label>
      <Button type="submit" variant="outline" size="sm" disabled={disabled}>搜索</Button>
    </form>
    <label>版本状态<WorkspaceSelect aria-label="版本状态" value={filters.status ?? ""} disabled={disabled} onValueChange={value => onFilter({ ...filters, status: value as OrganizationSkillDirectoryFilters["status"] })}>
      <option value="">全部状态</option><option value="draft">未发布</option><option value="published">已发布可用</option>
      <option value="disabled">已停用</option><option value="withdrawn">已撤回</option><option value="reclaimed">正文已回收</option>
    </WorkspaceSelect></label>
    <Button variant="ghost" size="sm" disabled={loading || disabled} onClick={() => onReload()}>刷新技能列表</Button>
    {loading ? <p role="status">正在读取技能…</p> : !items.length ? <p>{filters.query || filters.status ? "没有符合条件的技能版本。" : "此目录暂无技能。"}</p> : null}
    {[...groups].map(([id, versions]) => <section className="grid gap-1" key={id} aria-label={`技能 ${id}`}>
      <h2 className="text-sm font-semibold">{versions[0].name}</h2><p className="tenant-caption break-all">{id}</p>
      {versions.map(item => <Button variant="ghost" size="sm" key={item.reference} aria-pressed={item.reference === selected} onClick={() => onSelect(item.reference)}><strong>{item.name}</strong><span className="tenant-skill-row">{item.version} · {skillStateLabels[item.state]} · {item.published ? "已发布" : "未发布"}</span></Button>)}
    </section>)}
    {hasMore ? <Button variant="ghost" size="sm" disabled={loading || disabled} onClick={() => onReload(true)}>加载更多技能</Button> : null}
  </>;
}
