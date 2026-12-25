import { Module, type DynamicModule } from "@nestjs/common";
import { SearchController } from "./search.controller.js";
import { SearchService } from "./search.service.js";

/** 在本地模式下组装只读领域搜索，存储继续由所属模块管理。 */
@Module({})
export class SearchModule {
  static register(imports: DynamicModule[]): DynamicModule {
    return { module: SearchModule, imports, controllers: [SearchController], providers: [SearchService] };
  }
}
