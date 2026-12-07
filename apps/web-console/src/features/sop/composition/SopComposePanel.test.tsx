import { beforeEach, expect, it, vi } from "vitest";
import { SopComposePanel } from "./SopComposePanel";
import { SopComposeResultPanel } from "./SopComposeResultPanel";
import { composeSopDraft, fetchSopComposeCatalog } from "../../../api/sop-composition";
import { ApiRequestError } from "../../../api/client";
import { fetchModelConnections } from "../../../api/model-connections";

const hooks = vi.hoisted(() => ({ values: [] as unknown[], cursor: 0, effect: undefined as undefined | (() => () => void), request: { current: null as AbortController | null } }));
vi.mock("react", async original => ({ ...await original<typeof import("react")>(), useRef: () => hooks.request, useState: (initial: unknown) => { const index = hooks.cursor++; if (!(index in hooks.values)) hooks.values[index] = initial; return [hooks.values[index], (value: unknown) => { hooks.values[index] = typeof value === "function" ? value(hooks.values[index]) : value; }]; }, useEffect: (effect: () => () => void) => { hooks.effect = effect; } }));
vi.mock("../../../api/sop-composition", () => ({ composeSopDraft: vi.fn(), fetchSopComposeCatalog: vi.fn() }));
vi.mock("../../../api/model-connections", () => ({ fetchModelConnections: vi.fn() }));
function find(element: any, key: string, value: unknown): any {
 if (!element || typeof element !== "object") return;
 if (element.type === SopComposeResultPanel) return find(SopComposeResultPanel(element.props), key, value);
 if (element.props?.[key] === value) return element;
 for (const child of [element.props?.children].flat(Infinity)) { const found = find(child,key,value); if(found)return found; }
}
const agent = { id: "v1", agentProfileId: "a1", version: 1, name: "翻译", description: "翻译英文", instructions: ["translate"], outputSchema: { type: "object" } };
const model = { id: "m1", reference: "connection:m1", name: "DeepSeek", provider: "deepseek", modelId: "deepseek-flash", hasApiKey: true, createdAt: 1 };
const props = { onClose: vi.fn(), onCreated: vi.fn(), onOpen: vi.fn() };
const render = () => { hooks.cursor = 0; return SopComposePanel(props); };
const settle = async () => { for(let i=0;i<6;i++)await Promise.resolve(); };
async function load() { render(); const cleanup=hooks.effect!(); await settle();return cleanup; }
beforeEach(() => { hooks.values=[];hooks.cursor=0;hooks.request.current=null;vi.resetAllMocks();vi.mocked(fetchSopComposeCatalog).mockResolvedValue([agent]);vi.mocked(fetchModelConnections).mockResolvedValue({connections:[model],configuredModels:[],defaultModel:""}); });
it("加载目录后显式选择模型与版本，成功创建后只允许打开检查，不自动运行",async()=>{
 const cleanup=await load();
 expect(find(render(),"children","生成新草稿").props.disabled).toBe(true);
 find(render(),"id","compose-requirement").props.onChange({target:{value:"翻译英文资料"}});
 find(render(),"id","compose-model").props.onValueChange(model.reference);
 find(render(),"aria-label","选择翻译 v1").props.onCheckedChange(true);
 const draft={schemaVersion:2,id:"new",name:"翻译",summary:"",revision:0,createdAt:1,updatedAt:1,nodes:[],edges:[]} as const;
 vi.mocked(composeSopDraft).mockResolvedValue({status:"created",draft:{...draft,nodes:[],edges:[]},attempts:[{attempt:1,diagnostics:[]}],selections:[],missingCapabilities:[],diagnostics:[]});
 await find(render(),"children","生成新草稿").props.onClick();await settle();
 expect(composeSopDraft).toHaveBeenCalledWith({requirement:"翻译英文资料",modelId:model.reference,agentVersionIds:["v1"]}, expect.any(AbortSignal));
 expect(props.onCreated).toHaveBeenCalledOnce();expect(props.onOpen).not.toHaveBeenCalled();
 find(render(),"children","打开草稿检查").props.onClick();expect(props.onOpen).toHaveBeenCalledWith(draft);cleanup();
});
it.each(["needs-agents", "invalid"] as const)("%s 时只显示诊断，不触发创建回调",async(status)=>{
 await load();hooks.values[0]="请分析";hooks.values[1]=model.reference;hooks.values[4]=["v1"];
 vi.mocked(composeSopDraft).mockResolvedValue({status,attempts:[{attempt:1,diagnostics:["缺少审校"]}],missingCapabilities:["缺少审校"],selections:[],diagnostics:[]});
 find(render(),"children","生成新草稿").props.onClick();await settle();
 expect(find(render(),"children",status === "needs-agents" ? "需要补充能力或 Agent" : "候选未通过校验")).toBeDefined();expect(props.onCreated).not.toHaveBeenCalled();
});
it("模型失败保留输入与选择，显示错误并允许用户重试",async()=>{
 await load();hooks.values[0]="翻译";hooks.values[1]=model.reference;hooks.values[4]=["v1"];
 vi.mocked(composeSopDraft).mockRejectedValueOnce(Object.assign(new Error("Insufficient Balance"), { code: "SOP_COMPOSITION_MODEL_QUOTA" }));
 find(render(),"children","生成新草稿").props.onClick();await settle();
 expect(find(render(),"role","alert")).toBeDefined();
 expect(find(render(),"children","规划模型账户余额或额度不足。请检查服务商计费与限额，或更换模型连接后重试。未创建草稿。")).toBeDefined();
 expect(find(render(),"id","compose-requirement").props.value).toBe("翻译");
 expect(find(render(),"children","生成新草稿").props.disabled).toBe(false);
 expect(props.onCreated).not.toHaveBeenCalled();
});
it("目录错误可重试，生成期间禁用关闭和重复生成",async()=>{
 vi.mocked(fetchSopComposeCatalog).mockRejectedValueOnce(new Error("offline"));await load();
 expect(find(render(),"children","重新加载目录")).toBeDefined();
 expect(find(render(),"children","生成新草稿").props.disabled).toBe(true);
 hooks.values[5]=false;hooks.values[6]=true;
 expect(find(render(),"children","关闭").props.disabled).toBe(true);expect(find(render(),"children","正在规划与校验…").props.disabled).toBe(true);
});

it("快速重复点击只发起一次请求，停止传递 AbortSignal 并保留需求", async () => {
 await load();hooks.values[0]="翻译";hooks.values[1]=model.reference;hooks.values[4]=["v1"];
 vi.mocked(composeSopDraft).mockImplementationOnce((_input, signal) => new Promise((_resolve, reject) => {
   signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
 }));
 const handler = find(render(),"children","生成新草稿").props.onClick;
 handler();handler();
 expect(composeSopDraft).toHaveBeenCalledOnce();
 find(render(),"children","停止生成").props.onClick();await settle();
 expect(vi.mocked(composeSopDraft).mock.calls[0][1]!.aborted).toBe(true);
 expect(find(render(),"id","compose-requirement").props.value).toBe("翻译");
 expect(find(render(),"children","生成新草稿").props.disabled).toBe(false);
 expect(props.onCreated).not.toHaveBeenCalled();
});


it("旧版服务缺少快速生成接口时保留手动编排入口提示", async () => {
  vi.mocked(fetchSopComposeCatalog).mockRejectedValueOnce(new ApiRequestError("Not found", 404, "API_REQUEST_FAILED", {}));
  await load();

  expect(find(render(), "children", "当前服务尚未提供快速生成。你可以通过「新建流程」手动编排。")).toBeDefined();
  expect(find(render(), "children", "生成新草稿").props.disabled).toBe(true);
});
