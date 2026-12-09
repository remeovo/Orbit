import { useEffect, useRef } from "react";
import { useReactFlow } from "@xyflow/react";

/** 仅在画布容器尺寸变化后重新定位；普通节点拖动和编辑不改变用户视角。 */
export function useCanvasResizeFit(initialized: boolean) {
  const container = useRef<HTMLDivElement>(null);
  const flow = useReactFlow();
  useEffect(() => {
    if (!initialized || !container.current) return;
    let frame = 0;
    let previous = "";
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      const size = `${Math.round(width)}:${Math.round(height)}`;
      if (!width || !height || size === previous) return;
      previous = size;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => { void flow.fitView({ padding: 0.25, maxZoom: 0.9 }); });
    });
    observer.observe(container.current);
    return () => { observer.disconnect();cancelAnimationFrame(frame); };
  }, [initialized, flow]);
  return container;
}
