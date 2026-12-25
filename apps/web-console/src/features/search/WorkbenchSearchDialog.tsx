import { Bot, MessageCircle, Search, Sparkles, Workflow, X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { workbenchSearchKinds, workbenchSearchQueryLimit, type WorkbenchSearchHit, type WorkbenchSearchKind } from "@orbit/runtime-contracts";
import { searchWorkbench } from "../../api/workbench-search";
import { Button } from "../../components/beui/components/motion/button/base";
import { useRowCursor } from "../../components/beui/lib/hooks/use-row-cursor";
import { getErrorMessage, UserInputError } from "../../lib/errors/error-factory";
import { useWorkbenchSearch } from "./use-workbench-search";
import "./workbench-search.css";

const categories = {
  workbench: { label: "主助手对话", Icon: Sparkles },
  session: { label: "Agent 对话", Icon: MessageCircle },
  agent: { label: "Agent", Icon: Bot },
  workflow: { label: "Workflow", Icon: Workflow },
} satisfies Record<WorkbenchSearchKind, { label: string; Icon: typeof Search }>;

const dateFormat = new Intl.DateTimeFormat("zh-CN", { month: "short", day: "numeric" });

/** Web 与桌面共用的标题搜索面板。 */
export function WorkbenchSearchDialog({ onClose, onOpenResult, isVisible, workspaceName, shortcut }: {
  onClose: () => void;
  onOpenResult: (hit: WorkbenchSearchHit, signal: AbortSignal) => void | Promise<void>;
  workspaceName: (hit: WorkbenchSearchHit) => string | undefined;
  isVisible: (hit: WorkbenchSearchHit) => boolean;
  shortcut: string;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const openingRequest = useRef<AbortController>();
  const latestOpen = useRef(onOpenResult);
  useLayoutEffect(() => { latestOpen.current = onOpenResult; });
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<WorkbenchSearchKind>();
  const [composing, setComposing] = useState(false);
  const [opening, setOpening] = useState(false);
  const [notice, setNotice] = useState("");
  const { result, loading, failed, retry } = useWorkbenchSearch(query, kind, composing);
  const rows = (result?.items ?? []).filter(isVisible).map(hit => ({ hit, id: `${hit.kind}:${hit.id}` }));
  const { activeIndex, moveTo, moveActive } = useRowCursor(rows, JSON.stringify([query, kind]));
  const active = rows[activeIndex];
  const optionId = (index: number) => `${id}-result-${index}`;

  useEffect(() => {
    const element = dialog.current;
    const previous = document.activeElement;
    element?.showModal();
    field.current?.focus();
    return () => {
      openingRequest.current?.abort();
      element?.close();
      if (previous instanceof HTMLElement && previous.getClientRects().length) previous.focus();
    };
  }, []);

  useEffect(() => {
    if (active) document.getElementById(`${id}-result-${activeIndex}`)?.scrollIntoView({ block: "nearest" });
  }, [active?.id, activeIndex, id]);

  async function open(hit: WorkbenchSearchHit) {
    if (openingRequest.current) return;
    const controller = new AbortController();
    openingRequest.current = controller;
    setOpening(true);
    setNotice("");
    try {
      const target = await searchWorkbench({ query: query.trim(), kind: hit.kind, targetId: hit.id }, controller.signal);
      controller.signal.throwIfAborted();
      if (target.unavailable.length) throw new UserInputError("暂时无法打开此结果，请稍后重试。");
      if (!target.items.length) {
        setNotice("这条结果已失效，已重新查找。");
        retry();
        return;
      }
      await latestOpen.current(hit, controller.signal);
      if (!controller.signal.aborted) onClose();
    } catch (error) {
      if (!controller.signal.aborted) setNotice(getErrorMessage(error));
    } finally {
      openingRequest.current = undefined;
      if (!controller.signal.aborted) setOpening(false);
    }
  }

  function onInputKey(event: KeyboardEvent<HTMLInputElement>) {
    if (composing || event.nativeEvent.isComposing || event.keyCode === 229 || !active) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      moveActive(event.key === "ArrowDown" ? 1 : -1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      void open(active.hit);
    }
  }

  return (
    <dialog ref={dialog} className="orbit-search-dialog" aria-label="快速查找"
      onCancel={event => { event.preventDefault(); if (!composing) onClose(); }}
      onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="orbit-search-content">
        <div className="orbit-search-input-row">
          <Search size={20} aria-hidden="true" />
          <input ref={field} role="combobox" aria-label="搜索工作台" aria-autocomplete="list"
            aria-controls={`${id}-results`} aria-expanded={rows.length > 0}
            aria-activedescendant={active ? optionId(activeIndex) : undefined}
            value={query} placeholder="搜索对话、Agent 或 Workflow" maxLength={workbenchSearchQueryLimit}
            readOnly={opening} onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)}
            onChange={event => { setQuery(event.target.value); setNotice(""); retry(); }} onKeyDown={onInputKey} />
          <Button type="button" variant="ghost" size="icon" aria-label="关闭快速查找" onClick={onClose}><X size={16} /></Button>
        </div>
        <div className="orbit-search-filters" role="group" aria-label="搜索类别">
          {[undefined, ...workbenchSearchKinds].map(item => (
            <Button key={item ?? "all"} type="button" variant="ghost" size="sm" aria-pressed={kind === item} disabled={opening}
              onClick={() => { if (kind !== item) { setKind(item); setNotice(""); retry(); } field.current?.focus(); }}>
              {item ? categories[item].label : "全部"}
            </Button>
          ))}
        </div>
        {notice && <p className="orbit-search-status" role="status">{notice}</p>}
        {result?.unavailable.length ? <p className="orbit-search-status" role="status">{result.unavailable.map(item => categories[item].label).join("、")}暂时无法查找。{" "}
          <button className="orbit-search-retry" type="button" onClick={retry}>重试</button></p> : null}
        {failed ? <p className="orbit-search-status" role="alert">搜索暂时无法完成。{" "}<button className="orbit-search-retry" type="button" onClick={retry}>重试</button></p> : null}
        {!failed && !rows.length && (!result || result.unavailable.length < (kind ? 1 : workbenchSearchKinds.length)) && (
          <p className="orbit-search-status orbit-search-empty" role="status">
            {loading || composing ? "正在查找…" : result ? "没有匹配的标题，试试其他关键词。" : "输入标题或名称中的任意一部分。"}
          </p>
        )}
        <ul id={`${id}-results`} role="listbox" aria-label="搜索结果" aria-busy={loading || opening} className="orbit-search-results">
          {rows.map(({ hit, id: key }, index) => {
            const { label, Icon } = categories[hit.kind];
            const context = [workspaceName(hit), hit.agentName].filter(Boolean).join(" · ");
            return <li key={key} id={optionId(index)} role="option" aria-selected={index === activeIndex} aria-disabled={opening}
              onPointerMove={() => moveTo(key)} onMouseDown={event => event.preventDefault()} onClick={() => void open(hit)}>
              <Icon size={16} aria-hidden="true" />
              <span className="orbit-search-result-copy">
                <span className="orbit-search-result-title" title={hit.title}>{hit.title}</span>
                {context && <span className="orbit-search-result-context" title={context}>{context}</span>}
              </span>
              <span className="orbit-search-result-type">{label}</span>
              <span className="orbit-search-date">{hit.updatedAt > 0 ? dateFormat.format(hit.updatedAt) : ""}</span>
            </li>;
          })}
        </ul>
        <footer className="orbit-search-footer">
          <span>{result?.hasMore ? "还有更多结果，可按类别筛选或缩小关键词范围" : <><kbd>↑↓</kbd> 选择 <kbd>↵</kbd> 打开</>}</span>
          <span><kbd>Esc</kbd> 关闭 <kbd>{shortcut}</kbd></span>
        </footer>
      </div>
    </dialog>
  );
}
