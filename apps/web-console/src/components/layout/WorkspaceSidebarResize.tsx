import { useCallback, useRef } from "react";
import { useAnimatedSidebar } from "../beui/components/motion/animated-sidebar";

const minimumWidth = 200;
const maximumWidth = 400;
/** Default desktop width in pixels before any manual resize. */
export const defaultWorkspaceSidebarWidth = 336;
const keyboardStep = 16;

/** 桌面侧栏的分隔线支持拖动与键盘调宽，单击仍可收起。 */
export function WorkspaceSidebarResize({ label = "调整侧栏宽度" }: { label?: string }) {
  const { isMobile, open, toggleSidebar } = useAnimatedSidebar();
  const drag = useRef<{ pointer: number; startX: number; startWidth: number; moved: boolean } | null>(null);
  const ignoreClick = useRef(false);

  const syncValue = useCallback((handle: HTMLDivElement | null) => {
    const size = handle?.closest<HTMLElement>(".workspace-frame")?.style.getPropertyValue("--workspace-sidebar-width");
    if (size) handle?.setAttribute("aria-valuenow", String(parseInt(size, 10)));
  }, []);

  if (isMobile || !open) return null;

  function resize(handle: HTMLElement, requestedWidth: number) {
    const width = Math.max(minimumWidth, Math.min(maximumWidth, Math.round(requestedWidth)));
    handle.closest<HTMLElement>(".workspace-frame")?.style.setProperty("--workspace-sidebar-width", `${width}px`);
    handle.setAttribute("aria-valuenow", String(width));
  }

  return (
    <div
      ref={syncValue}
      className="workspace-sidebar-resize hidden md:block"
      role="separator"
      aria-label={label}
      aria-orientation="vertical"
      aria-valuemin={minimumWidth}
      aria-valuemax={maximumWidth}
      aria-valuenow={defaultWorkspaceSidebarWidth}
      tabIndex={0}
      onPointerDown={event => {
        if (event.button !== 0 || drag.current) return;
        const sidebar = event.currentTarget.closest("aside");
        if (!sidebar) return;
        ignoreClick.current = false;
        drag.current = {
          pointer: event.pointerId,
          startX: event.clientX,
          startWidth: sidebar.getBoundingClientRect().width,
          moved: false,
        };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={event => {
        const current = drag.current;
        if (current?.pointer !== event.pointerId) return;
        const distance = event.clientX - current.startX;
        if (!current.moved && Math.abs(distance) < 4) return;
        current.moved = true;
        ignoreClick.current = true;
        resize(event.currentTarget, current.startWidth + distance);
      }}
      onLostPointerCapture={event => {
        if (drag.current?.pointer === event.pointerId) drag.current = null;
      }}
      onClick={() => {
        if (!ignoreClick.current) toggleSidebar();
      }}
      onKeyDown={event => {
        const handle = event.currentTarget;
        const width = Number(handle.getAttribute("aria-valuenow"));
        switch (event.key) {
          case "ArrowLeft": resize(handle, width - keyboardStep); break;
          case "ArrowRight": resize(handle, width + keyboardStep); break;
          case "Home": resize(handle, minimumWidth); break;
          case "End": resize(handle, maximumWidth); break;
          case "Enter": toggleSidebar(); break;
          default: return;
        }
        event.preventDefault();
      }}
    />
  );
}
