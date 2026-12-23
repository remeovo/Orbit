import { open, rename } from "node:fs/promises";
import { PassThrough } from "node:stream";
import { finished, pipeline } from "node:stream/promises";

const maxLogBytes = 5 * 1024 * 1024;

/** 收集本机服务的标准输出和错误，滚动保留当前日志及上一份。 */
export async function captureServiceLog(child, path, maxBytes = maxLogBytes) {
  const streams = [child.stdout, child.stderr];
  const output = new PassThrough();
  const ended = Promise.all(streams.map(stream => finished(stream, { cleanup: true })));
  for (const stream of streams) stream.pipe(output, { end: false });
  void ended.then(() => output.end(), error => output.destroy(error));
  try {
    await pipeline(output, async chunks => {
      let log = await open(path, "a", 0o600);
      const rotate = async () => {
        await log.close();
        log = undefined;
        await rename(path, `${path}.1`);
        log = await open(path, "a", 0o600);
        return 0;
      };
      try {
        let { size } = await log.stat();
        // 旧版可能留下超大的日志，首次轮换完整保留它。
        if (size >= maxBytes) size = await rotate();
        for await (const chunk of chunks) {
          let offset = 0;
          while (offset < chunk.length) {
            if (size === maxBytes) size = await rotate();
            const bytes = Math.min(chunk.length - offset, maxBytes - size);
            await log.writeFile(chunk.subarray(offset, offset + bytes));
            size += bytes;
            offset += bytes;
          }
        }
      } finally { await log?.close(); }
    });
  } finally {
    // 磁盘写入失败时继续排空子进程的管道，避免后台任务因日志阻塞。
    for (const stream of streams) {
      stream.unpipe(output);
      stream.resume();
    }
  }
}
