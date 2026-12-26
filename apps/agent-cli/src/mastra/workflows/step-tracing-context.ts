import { AsyncLocalStorage } from "node:async_hooks";
import type { TracingOptions } from "@mastra/core/observability";

/** 只在当前 Mastra 节点的异步执行内传递父 span，避免写入运行快照。 */
export const workflowStepTracing = new AsyncLocalStorage<Pick<TracingOptions, "traceId" | "parentSpanId">>();
