import { beforeEach, expect, it, vi } from "vitest";
import { SkillPublishForm } from "./SkillPublishForm";
const hooks = vi.hoisted(() => ({ values: [] as unknown[], cursor: 0 }));
vi.mock("react", async original => ({ ...await original<typeof import("react")>(), useRef: (value: unknown) => ({ current: value }), useState: (initial: unknown) => { const i=hooks.cursor++;if (!(i in hooks.values)) hooks.values[i]=initial;return [hooks.values[i], (next: unknown) => { hooks.values[i]=typeof next === "function" ? next(hooks.values[i]) : next; }]; } }));
function find(element: any, key: string, value: unknown): any {
  if (!element || typeof element !== "object") return;
  if (element.props?.[key] === value) return element;
  for (const child of [element.props?.children].flat(Infinity)) { const found=find(child,key,value);if (found) return found; }
}
const publish = vi.fn(), close = vi.fn();
const render = () => { hooks.cursor=0;return SkillPublishForm({ onPublish:publish,onClose:close }); };
const settle = async () => { for (let i=0;i<10;i++) await Promise.resolve(); };
beforeEach(() => { hooks.values=[];vi.resetAllMocks(); });
it("发布等待响应，失败保留 JSON 和表单，重试成功才清空关闭", async () => {
  const json=JSON.stringify({files:[{path:"SKILL.md",content:"example"}]});
  find(render(),"id","skill-package-json").props.onChange({target:{value:json}});
  let fail!: (error:Error)=>void;
  publish.mockReturnValueOnce(new Promise((_resolve,reject)=>{fail=reject;}));
  find(render(),"children","发布到私有仓库").props.onClick();await settle();
  expect(close).not.toHaveBeenCalled();expect(find(render(),"children","发布中…").props.disabled).toBe(true);
  fail(new Error("network error"));await settle();
  expect(find(render(),"id","skill-package-json").props.value).toBe(json);
  expect(find(render(),"role","alert")).toBeDefined();expect(close).not.toHaveBeenCalled();
  publish.mockResolvedValueOnce(undefined);
  find(render(),"children","发布到私有仓库").props.onClick();await settle();
  expect(close).toHaveBeenCalledOnce();expect(find(render(),"id","skill-package-json").props.value).toBe("");
});
it("无效技能包不发请求，文件选择支持 JSON 且保留高级输入", async () => {
  find(render(),"id","skill-package-json").props.onChange({target:{value:'{"files":[]}'}});
  find(render(),"children","发布到私有仓库").props.onClick();await settle();
  expect(publish).not.toHaveBeenCalled();expect(find(render(),"role","alert").props.children).toContain("非空 files 数组");
  expect(find(render(),"label","选择技能包 JSON").props.maxSize).toBe(5 * 1024 * 1024);
});

it("JSON 语法错误明确提示且保留输入", async () => {
  find(render(), "id", "skill-package-json").props.onChange({ target: { value: '{"files":' } });
  find(render(), "children", "发布到私有仓库").props.onClick();await settle();
  expect(publish).not.toHaveBeenCalled();
  expect(find(render(), "role", "alert").props.children).toContain("JSON 语法不正确");
  expect(find(render(), "id", "skill-package-json").props.value).toBe('{"files":');
});
