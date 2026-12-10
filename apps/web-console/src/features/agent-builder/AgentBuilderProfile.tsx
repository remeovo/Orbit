import type { useAgentBuilder } from "./use-agent-builder";

/** 精简版本提示；历史版本仅作来源记录，升级必须显式确认。 */
export function AgentBuilderProfile({ builder }: { builder: ReturnType<typeof useAgentBuilder> }) {
  const profile = builder.session?.profile ?? builder.availableProfile;
  if (!profile && !builder.profileError) return null;
  return <div className="ab-profile">
    {profile ? <details><summary>{builder.session?.profile ? "会话身份" : "当前可用身份"} {profile.identity.version} · Skill {profile.skill.version}{!builder.session?.profile ? " · 待采用" : ""}</summary>
      <dl><dt>基础身份 · {profile.identity.id}</dt><dd>{profile.identity.contentHash}</dd><dt>配置方法 · {profile.skill.id}</dt><dd>{profile.skill.contentHash}</dd></dl>
      <p>哈希对应实际注入内容；版本变化后需确认才能继续，历史消息保留原执行版本。</p>
      {builder.session?.profileChanges?.map(change => <p key={change.revision}>r{change.revision} · Skill {change.previous?.skill.version ?? "未记录"} → {change.next.skill.version} · {new Date(change.at).toLocaleString()}</p>)}
    </details> : null}
    {builder.profileError ? <p role="alert">{builder.profileError}<button type="button" className="btn btn-ghost btn-sm" disabled={builder.busy || builder.dirty} onClick={() => void builder.reload()}>刷新版本</button></p> : null}
    {builder.needsProfileReview ? <div className="ab-profile-review" role="status"><span>{builder.session?.profile ? "助手身份或 Skill 内容已变化。" : "此会话尚未记录身份与 Skill 版本。"}采用当前版本后可继续，方案、记忆和历史会保留。</span><button type="button" className="btn btn-sm" disabled={!builder.availableProfile || builder.busy || builder.dirty || builder.loading} onClick={() => void builder.acceptProfile()}>采用当前版本{builder.availableProfile ? ` · Skill ${builder.availableProfile.skill.version}` : ""}</button></div> : null}
  </div>;
}
