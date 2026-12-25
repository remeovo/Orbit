import { useId, useState } from "react";
import { parseWorkflowSchedule, type WorkflowScheduleInput } from "@orbit/runtime-contracts";
import type { WorkflowVersionSummary } from "../../../api/types";
import { Button } from "../../../components/beui/components/motion/button/base";
import { Card } from "../../../components/beui/components/motion/card";
import { WorkspaceInput } from "../../../components/controls/WorkspaceInput";
import { WorkspaceSelect } from "../../../components/controls/WorkspaceSelect";
import { ErrorNotice } from "../../../components/feedback/ErrorNotice";
import { getErrorMessage, UserInputError } from "../../../lib/errors/error-factory";

export const weekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

/** 将每天或每周的计划绑定到固定发布版本和输入。 */
export function WorkflowScheduleForm({ workflowId, versions, busy, submissionError, onSubmit, onClose }: {
  workflowId: string;
  versions: WorkflowVersionSummary[];
  busy: boolean;
  submissionError: string;
  onSubmit: (input: WorkflowScheduleInput) => Promise<boolean>;
  onClose: () => void;
}) {
  const fieldId = useId();
  const [versionId, setVersionId] = useState(versions[0]?.id ?? "");
  const [day, setDay] = useState("");
  const [time, setTime] = useState("09:00");
  const [timezone, setTimezone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [inputs, setInputs] = useState("");
  const [error, setError] = useState("");

  async function save() {
    setError("");
    let input: WorkflowScheduleInput;
    try {
      let parsed: unknown;
      try { parsed = JSON.parse(inputs.trim() || "{}"); }
      catch { throw new UserInputError("运行输入须为有效的 JSON 对象。"); }
      input = parseWorkflowSchedule({ workflowId, versionId, weekday: day === "" ? null : Number(day), time, timezone: timezone.trim(), inputs: parsed });
    } catch (error) {
      setError(error instanceof Error ? error.message : getErrorMessage(error, { source: "input" }));
      return;
    }
    await onSubmit(input);
  }

  return <Card className="workflow-schedule-form-card" size="compact">
    <form className="workflow-schedule-form" aria-label="新建定时计划" onSubmit={event => { event.preventDefault(); void save(); }}>
      <h4>新建定时计划</h4>
      <div className="workflow-schedule-fields">
        <div className="workflow-schedule-field">
          <label htmlFor={`${fieldId}-day`}>频率</label>
          <WorkspaceSelect id={`${fieldId}-day`} aria-label="频率" disabled={busy} value={day} onValueChange={setDay}>
            <option value="">每天</option>{weekdays.map((weekday, index) => <option key={weekday} value={index}>每{weekday}</option>)}
          </WorkspaceSelect>
        </div>
        <div className="workflow-schedule-field">
          <label htmlFor={`${fieldId}-time`}>时间</label>
          <WorkspaceInput id={`${fieldId}-time`} type="time" required disabled={busy} value={time} onChange={event => setTime(event.target.value)} />
        </div>
        <div className="workflow-schedule-field">
          <label htmlFor={`${fieldId}-version`}>发布版本</label>
          <WorkspaceSelect id={`${fieldId}-version`} aria-label="发布版本" disabled={busy} value={versionId} onValueChange={setVersionId}>
            {versions.map(version => <option key={version.id} value={version.id}>v{version.version}</option>)}
          </WorkspaceSelect>
        </div>
        <div className="workflow-schedule-field">
          <label htmlFor={`${fieldId}-zone`}>时区</label>
          <WorkspaceInput id={`${fieldId}-zone`} placeholder="Asia/Shanghai" required disabled={busy} value={timezone} onChange={event => setTimezone(event.target.value)} />
        </div>
      </div>
      <div className="workflow-schedule-field">
        <label htmlFor={`${fieldId}-inputs`}>固定输入 <span>可选 · JSON</span></label>
        <textarea id={`${fieldId}-inputs`} rows={3} placeholder="{}" disabled={busy} value={inputs} maxLength={16_384} onChange={event => setInputs(event.target.value)} />
      </div>
      {(error || submissionError) && <ErrorNotice message={error || submissionError} />}
      <div className="workflow-schedule-form-actions">
        <Button variant="ghost" size="sm" type="button" disabled={busy} onClick={onClose}>取消</Button>
        <Button variant="primary" size="sm" type="submit" disabled={busy}>创建计划</Button>
      </div>
    </form>
  </Card>;
}
