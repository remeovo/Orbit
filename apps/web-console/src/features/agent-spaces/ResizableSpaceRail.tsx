import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

const widthKey = "orbit:agent-space-width";
const minWidth = 200;
const maxWidth = 560;
const minChatWidth = 300;
const step = 16;

/** Agent 空间左侧分隔线，支持拖动和键盘调整宽度。 */
export function ResizableSpaceRail({ id, titleId, hidden, children }: { id: string; titleId: string; hidden: boolean; children: ReactNode }) {
  const rail = useRef<HTMLElement>(null);
  const drag = useRef<{ pointerId: number; startX: number; width: number }>();
  const [width, setWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem(widthKey));
      if (saved > 0 && saved <= maxWidth) return saved;
    } catch { /* 仍可在当前页面拖动。 */ }
    return undefined;
  });
  const [size, setSize] = useState({ current: minWidth, min: minWidth, max: maxWidth });
  useEffect(() => {
    const node = rail.current;
    const layout = node?.parentElement;
    if (!node || !layout) return;
    const observer = new ResizeObserver(() => {
      if (node.hidden) return;
      // 与面板的 CSS 保持一致。空间不足时按比例保留聊天区域。
      const width = layout.clientWidth;
      setSize({
        current: Math.round(node.getBoundingClientRect().width),
        min: Math.round(Math.min(minWidth, width * .45)),
        max: Math.round(Math.min(maxWidth, Math.max(width * .5, width - minChatWidth))),
      });
    });
    observer.observe(node);
    observer.observe(layout);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (width === undefined) return;
    try { localStorage.setItem(widthKey, String(width)); } catch { /* 浏览器禁用存储时只保留当前页面的宽度。 */ }
  }, [width]);

  function resize(requested: number) { setWidth(Math.min(size.max, Math.max(size.min, Math.round(requested)))); }

  return <aside ref={rail} id={id} className="orbit-agent-space-rail" aria-labelledby={titleId} hidden={hidden}
    style={{ "--agent-space-width": width === undefined ? undefined : `${width}px` } as CSSProperties}>
    <div className="orbit-agent-space-resize" role="separator" tabIndex={0} aria-label="调整 Agent 空间宽度" aria-orientation="vertical"
      aria-controls={id} aria-valuemin={size.min} aria-valuemax={size.max} aria-valuenow={size.current}
      onPointerDown={event => {
        if (event.button !== 0 || drag.current || !rail.current) return;
        drag.current = { pointerId: event.pointerId, startX: event.clientX, width: rail.current.getBoundingClientRect().width };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={event => {
        const current = drag.current;
        if (current?.pointerId === event.pointerId) resize(current.width + current.startX - event.clientX);
      }}
      onLostPointerCapture={event => { if (drag.current?.pointerId === event.pointerId) drag.current = undefined; }}
      onKeyDown={event => {
        const current = rail.current?.getBoundingClientRect().width ?? size.current;
        switch (event.key) {
          case "ArrowLeft": resize(current + step); break;
          case "ArrowRight": resize(current - step); break;
          case "Home": resize(size.min); break;
          case "End": resize(size.max); break;
          default: return;
        }
        event.preventDefault();
      }} />
    {children}
  </aside>;
}
