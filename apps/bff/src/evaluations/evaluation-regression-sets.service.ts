import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { parseEvaluationDataset, type RegressionSetDraft, type RegressionSetEntry, type RegressionSetSummary,
  type RegressionSetVersion, type RegressionSetVersionSummary } from "@orbit/runtime-contracts";
import { stableSerialize } from "@orbit/workflow-core";
import { WorkflowDatabase } from "../storage/workflow-database.js";
import { WorkflowRunControlError } from "../workflow-runs/workflow-runs.errors.js";
import { EvaluationRepository } from "./evaluation-repository.js";

type DraftRow = { id: string; name: string; revision: number; entries_json: string };
type VersionRow = { id: string; setId: string; name: string; revision: number; version: number; caseCount: number; publishedAt: number };
const versionsQuery = `select v.id, v.set_id as setId, s.name, v.revision, v.version, json_array_length(v.entries_json) as caseCount,
  v.published_at as publishedAt from evaluation_regression_versions v join evaluation_regression_sets s on s.id=v.set_id`;

function invalid(message: string): never {
  throw new WorkflowRunControlError(400, "REGRESSION_INPUT_INVALID", message);
}

function object(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid("回归集请求需要 JSON 对象。");
  return value as Record<string, unknown>;
}

function signature(entry: RegressionSetEntry["item"]) {
  return stableSerialize({ inputs: entry.inputs, assertions: entry.assertions.map(stableSerialize).sort(),
    toolFixtures: entry.toolFixtures?.map(stableSerialize).sort(),
    followUps: entry.followUps?.map(turn => ({ inputs: turn.inputs, assertions: turn.assertions.map(stableSerialize).sort() })) });
}

/** Manages reviewable drafts and fixed snapshots of locally evaluated cases. */
@Injectable()
export class EvaluationRegressionSets {
  constructor(
    @Inject(WorkflowDatabase) private readonly storage: WorkflowDatabase,
    @Inject(EvaluationRepository) private readonly evaluations: EvaluationRepository,
  ) {}

  list() {
    return this.storage.database.prepare(`select id,name,revision,json_array_length(entries_json) as caseCount
      from evaluation_regression_sets order by name,id`).all() as RegressionSetSummary[];
  }

  versions(setId?: string): RegressionSetVersionSummary[] {
    const db = this.storage.database;
    return (setId ? db.prepare(`${versionsQuery} where s.id=? order by v.version desc`).all(setId)
      : db.prepare(`${versionsQuery} order by s.name,v.version desc`).all()) as VersionRow[];
  }

  get(id: string): RegressionSetDraft {
    const row = this.storage.database.prepare("select * from evaluation_regression_sets where id=?").get(id) as DraftRow | undefined;
    if (!row) throw new WorkflowRunControlError(404, "REGRESSION_SET_NOT_FOUND", "回归集不存在。");
    const entries = JSON.parse(row.entries_json) as RegressionSetEntry[];
    return { id, name: row.name, revision: row.revision, entries, caseCount: entries.length, versions: this.versions(id) };
  }

  version(id: string): RegressionSetVersion {
    const db = this.storage.database;
    const row = db.prepare(`${versionsQuery} where v.id=?`).get(id) as VersionRow | undefined;
    if (!row) throw new WorkflowRunControlError(404, "REGRESSION_VERSION_NOT_FOUND", "回归集发布版本不存在。");
    const entries = db.prepare("select entries_json from evaluation_regression_versions where id=?").pluck().get(id) as string;
    return { ...row, entries: JSON.parse(entries) as RegressionSetEntry[] };
  }

  create(body: unknown) {
    const { name, source } = object(body);
    if (typeof name !== "string" || !name.trim() || name.trim().length > 80) invalid("请输入 1 至 80 字的回归集名称。");
    const title = name.trim();
    const entry = source === undefined ? undefined : this.capture(source);
    if (entry) this.validate(title, [entry]);
    const db = this.storage.database;
    return db.transaction(() => {
      if (db.prepare("select 1 from evaluation_regression_sets where name=?").get(title)) {
        throw new WorkflowRunControlError(409, "REGRESSION_SET_NAME_EXISTS", "已有同名回归集，请选择已有回归集。");
      }
      const id = randomUUID();
      db.prepare("insert into evaluation_regression_sets(id,name,entries_json) values (?,?,?)").run(id, title, JSON.stringify(entry ? [entry] : []));
      return this.get(id);
    }).immediate();
  }

  add(id: string, body: unknown) {
    const entry = this.capture(body);
    const db = this.storage.database;
    return db.transaction(() => {
      const draft = this.get(id);
      const existing = new Set(draft.entries.map(({ item }) => item.name));
      const original = entry.item.name;
      for (let suffix = 2; existing.has(entry.item.name); suffix++) {
        const label = ` (${suffix})`;
        entry.item = { ...entry.item, name: original.slice(0, 80 - label.length) + label };
      }
      return this.save(draft, [...draft.entries, entry]);
    }).immediate();
  }

  edit(id: string, entryId: string, body: unknown) {
    const { revision, item } = object(body);
    return this.storage.database.transaction(() => {
      const draft = this.get(id);
      this.checkRevision(draft, revision);
      if (!draft.entries.some(entry => entry.id === entryId)) throw new WorkflowRunControlError(404, "REGRESSION_CASE_NOT_FOUND", "回归用例不存在。");
      let parsed;
      try { parsed = parseEvaluationDataset({ name: draft.name, cases: [item] }).cases[0]!; }
      catch (error) { invalid(error instanceof Error ? error.message : "用例无效。"); }
      return this.save(draft, draft.entries.map(entry => entry.id === entryId ? { ...entry, item: parsed } : entry));
    }).immediate();
  }

  publish(id: string, body: unknown) {
    const { revision } = object(body);
    const db = this.storage.database;
    return db.transaction(() => {
      const draft = this.get(id);
      this.checkRevision(draft, revision);
      const latest = draft.versions[0];
      if (latest?.revision === draft.revision) return this.version(latest.id);
      this.validate(draft.name, draft.entries);
      const versionId = randomUUID();
      db.prepare(`insert into evaluation_regression_versions(id,set_id,version,revision,entries_json,published_at) values (?,?,?,?,?,?)`)
        .run(versionId, id, (latest?.version ?? 0) + 1, draft.revision, JSON.stringify(draft.entries), Date.now());
      return this.version(versionId);
    }).immediate();
  }

  private capture(body: unknown): RegressionSetEntry {
    const { evaluationId, runId } = object(body);
    if (typeof evaluationId !== "string" || !evaluationId || typeof runId !== "string" || !runId) invalid("需要指定来源评测和失败运行。");
    const report = this.evaluations.get(evaluationId);
    const result = report.results.find(result => result.runId === runId);
    const candidate = report.arms.find(arm => arm.key === "candidate");
    if (result?.arm !== "candidate" || result.status !== "failed" || !candidate) {
      throw new WorkflowRunControlError(422, "REGRESSION_FAILURE_REQUIRED", "只能收录候选版本的质量失败用例。");
    }
    return { id: randomUUID(), item: report.dataset.cases[result.caseIndex]!, source: { evaluationId, runId,
      caseIndex: result.caseIndex, sampleIndex: result.sampleIndex ?? 0, versionId: candidate.versionId, version: candidate.version } };
  }

  private checkRevision(draft: RegressionSetDraft, revision: unknown) {
    if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0) invalid("需要提供有效的草稿修订号。");
    if (draft.revision !== revision) throw new WorkflowRunControlError(409, "REGRESSION_REVISION_CONFLICT", "草稿已更新，请重新打开回归集。");
  }

  private validate(name: string, entries: RegressionSetEntry[]) {
    const signatures = new Set<string>();
    for (const { item } of entries) {
      const key = signature(item);
      if (signatures.has(key)) throw new WorkflowRunControlError(409, "REGRESSION_CASE_EXISTS", "回归集中已有相同输入和断言的用例。");
      signatures.add(key);
    }
    try { parseEvaluationDataset({ name, cases: entries.map(entry => entry.item) }); }
    catch (error) { invalid(error instanceof Error ? error.message : "回归集数据无效。"); }
  }

  private save(draft: RegressionSetDraft, entries: RegressionSetEntry[]) {
    this.validate(draft.name, entries);
    this.storage.database.prepare("update evaluation_regression_sets set revision=revision+1,entries_json=? where id=?")
      .run(JSON.stringify(entries), draft.id);
    return this.get(draft.id);
  }
}
