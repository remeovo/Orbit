import { Body, Controller, Inject, Post, Res } from "@nestjs/common";
import { parseWorkbenchSearchInput, type WorkbenchSearchInput } from "@orbit/runtime-contracts";
import type { ServerResponse } from "node:http";
import { errorPayload, writeJson } from "../http/http-utils.js";
import { SearchService } from "./search.service.js";

/** 本地工作台的只读搜索接口。关键词放在请求体中。 */
@Controller("/api/search")
export class SearchController {
  constructor(@Inject(SearchService) private readonly search: SearchService) {}

  @Post("query")
  async query(@Body() body: unknown, @Res() res: ServerResponse): Promise<void> {
    if (res.destroyed) return;
    let input: WorkbenchSearchInput;
    try {
      input = parseWorkbenchSearchInput(body);
    } catch (error) {
      writeJson(res, 400, errorPayload("SEARCH_INPUT_INVALID", (error as Error).message));
      return;
    }
    const controller = new AbortController();
    const close = () => controller.abort();
    res.once("close", close);
    try {
      const result = await this.search.query(input, controller.signal);
      if (!res.destroyed) writeJson(res, 200, { ok: true, ...result });
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    } finally {
      res.off("close", close);
    }
  }
}
