import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    // 原生 Runtime 测试包含多层并行、数据库与子进程，限制文件级并发避免抢占执行超时。
    maxWorkers: 4,
    minWorkers: 1,
  },
});
