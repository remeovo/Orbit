/** 等待只读上游操作时响应停止；底层任务可结束，但迟到结果不能继续进入本轮。 */
export async function awaitBuilderRead<T>(task: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return task;
  let abort!: () => void;
  try {
    return await Promise.race([new Promise<never>((_resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
    }), task]);
  } finally { signal.removeEventListener("abort", abort); }
}
