/** Local weekly or daily schedule bound to a published Orbit version. Weekday starts at Sunday (0). */
export type WorkflowScheduleInput = {
  workflowId: string;
  versionId: string;
  time: string;
  timezone: string;
  weekday: number | null;
  inputs: Record<string, unknown>;
};

/** The latest native scheduler claim is persisted before its event is published. */
export type WorkflowScheduleClaim = { id: string; scheduledAt: number };

/** Workflow schedule metadata projected by the Runtime. */
export type WorkflowSchedule = WorkflowScheduleInput & {
  id: string;
  status: "active" | "paused";
  nextFireAt: number;
  claim?: WorkflowScheduleClaim;
};

/** An Orbit dispatch result. Only a started dispatch links to a Workflow run. */
export type WorkflowScheduleDispatch = {
  scheduledAt: number;
  status: "pending" | "started" | "missed" | "overlap" | "failed";
  runId?: string;
  message?: string;
};

/** Plan and recent dispatches displayed in the publish panel. */
export type WorkflowScheduleView = Omit<WorkflowSchedule, "claim"> & { history: WorkflowScheduleDispatch[] };

/** Validate and normalize user-supplied schedule details before entering the native scheduler. */
export function parseWorkflowSchedule(value: unknown): WorkflowScheduleInput {
  if (!value || typeof value !== "object") throw new Error("请填写定时计划。");
  const { workflowId, versionId, time, timezone, weekday, inputs } = value as Partial<WorkflowScheduleInput>;
  if (typeof workflowId !== "string" || typeof versionId !== "string" || !workflowId.trim() || !versionId.trim()
    || workflowId.length > 512 || versionId.length > 512) throw new Error("请选择已发布的版本。");
  if (typeof time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error("时间须为 HH:mm 格式。");
  if (typeof timezone !== "string" || !/^[a-zA-Z][a-zA-Z0-9_+\-/]{0,99}$/.test(timezone)) throw new Error("请填写有效时区，例如 Asia/Shanghai。");
  try { new Intl.DateTimeFormat("en", { timeZone: timezone }); }
  catch { throw new Error("请填写有效时区，例如 Asia/Shanghai。"); }
  if (weekday !== null && (typeof weekday !== "number" || !Number.isInteger(weekday) || weekday < 0 || weekday > 6)) {
    throw new Error("请选择每天或一个星期几。");
  }
  if (!inputs || typeof inputs !== "object" || Array.isArray(inputs)) throw new Error("运行输入须为 JSON 对象。");
  return { workflowId, versionId, time, timezone, weekday, inputs };
}
