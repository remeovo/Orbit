import { resolveWorkflowDataRoot } from "../config.js";
import { WorkflowDatabase } from "../storage/workflow-database.js";

const command = process.argv[2] ?? "health";
const argument = process.argv[3] ?? "";
const dataRoot = resolveWorkflowDataRoot();
if (command === "restore") {
  await WorkflowDatabase.restoreOffline({ workflowDataRoot: dataRoot }, argument);
  process.stdout.write("Workflow database restored; restart BFF after checking health.\n");
} else {
  const database = new WorkflowDatabase({ workflowDataRoot: dataRoot });
  try {
    if (command === "backup") {
      const fileName = await database.backup(argument || "manual");
      process.stdout.write(`${fileName}\n`);
    } else if (command === "health") {
      process.stdout.write(`${JSON.stringify(database.health())}\n`);
    } else {
      throw new Error(`未知命令：${command}`);
    }
  } finally {
    database.onModuleDestroy();
  }
}
