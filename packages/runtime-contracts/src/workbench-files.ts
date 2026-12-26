/** 工作台消息文件的传输、预览和模型读取边界。 */
export const WORKBENCH_FILE_LIMITS = Object.freeze({ maxBytes: 8 * 1024 * 1024, maxPerMessage: 6, pasteThreshold: 4000, chunkChars: 3000, stagedTtlMs: 24 * 60 * 60 * 1000 });

/** 浏览器历史和模型只拿公开元数据，正文走独立读取路径。 */
export type WorkbenchFile = {
  id: string;
  name: string;
  bytes: number;
  mediaType: string;
  kind: "text" | "image" | "file";
  textChunks?: number;
};
