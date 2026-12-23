import { createWorkspaceBackup } from "./workspace-backup.mjs";
import { restoreWorkspace } from "./workspace-restore.mjs";

/** 串行管理会停止本机服务的工作区操作，供窗口重开和应用退出等待。 */
export function createWorkspaceOperations({ workspace, appVersion, signal, stopService, startService, port, onFailure }) {
  let pending;
  const run = async action => {
    pending = action();
    try { return await pending; }
    finally { pending = undefined; }
  };
  return {
    get pending() { return pending; },
    backup: reference => run(async () => {
      try {
        if (!await stopService()) throw new Error("本机服务未能正常停止，未创建备份。");
        return await createWorkspaceBackup(workspace, reference, appVersion);
      } finally {
        if (!signal.aborted) {
          try { await startService(); }
          catch (error) { onFailure(error); }
        }
      }
    }),
    restore: (backupPath, confirm) => run(async () => {
      try { return await restoreWorkspace({ workspace, backupPath, confirm, port, stopService, startService }); }
      catch (error) {
        if (error instanceof AggregateError) {
          console.error("Desktop workspace restore rollback failed", error);
          onFailure(error);
        }
        throw error;
      }
    }),
  };
}
