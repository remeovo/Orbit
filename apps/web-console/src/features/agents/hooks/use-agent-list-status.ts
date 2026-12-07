import { useEffect, useState } from "react";
import { fetchAgentTests, fetchAgentVersions, type AgentTestRun } from "../../../api/index";

/** 列表从服务端恢复生命周期和最近试跑，未知与加载失败不推断为未测试。 */
export function useAgentListStatus(ids: string[]) {
  const [statuses, setStatuses] = useState<Record<string, { versions?: number; latest?: AgentTestRun; error?: string }>>({});
  const key = ids.join(",");
  useEffect(() => {
    let disposed = false;
    for (const id of ids) {
      void Promise.all([fetchAgentTests(id), fetchAgentVersions(id)]).then(([tests, versions]) => {
        if (!disposed) setStatuses(current => ({ ...current, [id]: { versions: versions.length, latest: [...tests].sort((a, b) => b.run.createdAt - a.run.createdAt)[0] } }));
      }).catch(() => { if (!disposed) setStatuses(current => ({ ...current, [id]: { error: "状态读取失败，请刷新" } })); });
    }
    return () => { disposed = true; };
  }, [key]);
  return statuses;
}
