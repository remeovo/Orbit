import { Module, type DynamicModule } from "@nestjs/common";
import { WorkflowDatabase, type WorkflowDatabaseOptions } from "./workflow-database.js";

/** 产品 SQLite 的唯一创建与关闭边界，业务模块不重复注册数据库。 */
@Module({})
export class ProductDatabaseModule {
  static register(options: WorkflowDatabaseOptions): DynamicModule {
    return {
      module: ProductDatabaseModule,
      providers: [{ provide: WorkflowDatabase, useValue: new WorkflowDatabase(options) }],
      exports: [WorkflowDatabase],
    };
  }
}
