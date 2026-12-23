import { randomUUID } from "node:crypto";
import { lstat, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { stageWorkspaceBackup } from "./workspace-backup.mjs";

const pendingName = ".workspace-restore";

async function directoryExists(path) {
  const stat = await lstat(path).catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  if (stat && !stat.isDirectory()) throw new Error(`工作区恢复路径不是目录：${path}`);
  return Boolean(stat);
}

async function rollBack(workspace, pending) {
  const previous = join(pending, "previous");
  if (await directoryExists(previous)) {
    if (await directoryExists(workspace)) await rename(workspace, join(pending, "workspace"));
    await rename(previous, workspace);
  }
  if (!await directoryExists(workspace)) throw new Error(`找不到恢复前的工作区：${workspace}`);
}

/** 启动前撤回尚未完成的目录切换，避免把空目录当作工作区。 */
export async function recoverWorkspaceRestore(workspace) {
  const pending = join(dirname(workspace), pendingName);
  if (!await directoryExists(pending)) return;
  await rollBack(workspace, pending);
  await rm(pending, { recursive: true });
}

/** 校验并切换备份，服务就绪后才将原工作区移出恢复暂存目录。 */
export async function restoreWorkspace({ workspace, backupPath, port, confirm, stopService, startService }) {
  const parent = dirname(workspace);
  const pending = join(parent, pendingName);
  const candidate = join(pending, "workspace");
  const previous = join(pending, "previous");
  const previousWorkspace = join(parent, `workspace-before-restore-${randomUUID()}`);
  if (!await directoryExists(workspace)) throw new Error(`找不到当前工作区：${workspace}`);
  await mkdir(pending, { mode: 0o700 });
  try {
    let summary;
    try { summary = await stageWorkspaceBackup(backupPath, candidate); }
    catch (error) {
      console.error("Desktop workspace restore staging failed", error);
      return { status: "failed", message: "恢复前校验失败。请检查备份是否完整，以及本机磁盘空间。" };
    }
    if (!await confirm(summary)) return { status: "canceled" };
    await writeFile(join(candidate, "desktop-port.txt"), port, { mode: 0o600, flag: "wx" });
    try {
      if (!await stopService()) throw new Error("本机服务未能正常停止。");
      await rename(workspace, previous);
      await rename(candidate, workspace);
      await startService({ verifyRestoredWorkspace: true });
      // 原工作区移出暂存目录是提交点。此前启动中断会优先切回原工作区。
      await rename(previous, previousWorkspace);
      return { status: "restored", previousWorkspace };
    } catch (error) {
      console.error("Desktop workspace switch failed", error);
      try {
        await stopService();
        await rollBack(workspace, pending);
        await startService();
      } catch (rollbackError) {
        throw new AggregateError([error, rollbackError], `无法重新打开原工作区。请检查 ${workspace} 和 ${previous}。`, { cause: rollbackError });
      }
      return { status: "failed", message: "恢复失败，已切回原工作区并重新启动本机服务。" };
    }
  } finally {
    try {
      if (!await directoryExists(previous)) await rm(pending, { recursive: true, force: true });
    } catch (error) { console.error("Desktop workspace restore cleanup failed", error); }
  }
}
