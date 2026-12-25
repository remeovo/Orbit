import { createClient, type Client } from "@libsql/client";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";

/** 按文件共享写队列，使用同一事务导入旧历史，按操作释放磁盘连接。 */
export class RuntimeHistorySqlite {
  private static readonly writes = new Map<string, Promise<unknown>>();
  private readonly memory: Client | undefined;
  private readonly key: string;
  private ready?: Promise<void>;
  private pending: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly databasePath: string,
    persistenceEnabled: boolean,
    private readonly schema: string,
    private readonly migrate: (db: Client) => Promise<void>,
  ) {
    this.memory = persistenceEnabled ? undefined : createClient({ url: ":memory:" });
    this.key = pathToFileURL(databasePath).href;
  }

  private initialize(): Promise<void> {
    this.ready ??= this.serialize(async () => {
      if (!this.memory) await mkdir(dirname(this.databasePath), { recursive: true });
      await this.connect(async (db) => {
        await db.executeMultiple(this.schema);
        if (!this.memory) await this.transaction(db, () => this.migrate(db));
      });
    }).catch((error: unknown) => {
      this.ready = undefined;
      throw error;
    });
    return this.ready;
  }

  /** 内存连接也串行读取，避免读到本连接上尚未提交的内容。 */
  async read<T>(operation: (db: Client) => Promise<T>): Promise<T> {
    await this.initialize();
    return this.memory ? this.serialize(() => this.connect(operation)) : this.connect(operation);
  }

  async write<T>(operation: (db: Client) => Promise<T>): Promise<T> {
    await this.initialize();
    return this.serialize(() => this.connect((db) => this.transaction(db, operation)));
  }

  private async transaction<T>(db: Client, operation: (db: Client) => Promise<T>): Promise<T> {
    await db.execute("BEGIN IMMEDIATE");
    try {
      const result = await operation(db);
      await db.execute("COMMIT");
      return result;
    } catch (error) {
      await db.execute("ROLLBACK");
      throw error;
    }
  }

  private async connect<T>(operation: (db: Client) => Promise<T>): Promise<T> {
    const db = this.memory ?? createClient({ url: this.key, timeout: 5_000 });
    try { return await operation(db); }
    finally { if (!this.memory) db.close(); }
  }

  private async serialize<T>(operation: () => Promise<T>): Promise<T> {
    // libSQL 本地连接会同步等待写锁，同进程写入先在 JS 排队。
    const previous = this.memory ? this.pending : RuntimeHistorySqlite.writes.get(this.key);
    const current = (previous ?? Promise.resolve()).catch(() => undefined).then(operation);
    if (this.memory) this.pending = current;
    else RuntimeHistorySqlite.writes.set(this.key, current);
    try { return await current; }
    finally {
      if (this.memory && this.pending === current) this.pending = Promise.resolve();
      if (RuntimeHistorySqlite.writes.get(this.key) === current) RuntimeHistorySqlite.writes.delete(this.key);
    }
  }
}
