import { Button } from "../beui/components/motion/button/base";
import { Grid2X2, List } from "lucide-react";

/** 资源集合的两种展示方式共享选择语义，切换不改变筛选结果。 */
export function CollectionViewToggle({ value, onChange }: {
  value: "grid" | "list";
  onChange: (value: "grid" | "list") => void;
}) {
  return <div className="collection-view-toggle" role="group" aria-label="展示方式">
    <Button variant="ghost" size="icon" type="button" aria-label="卡片视图" aria-pressed={value === "grid"} onClick={() => onChange("grid")}><Grid2X2 aria-hidden="true" /></Button>
    <Button variant="ghost" size="icon" type="button" aria-label="列表视图" aria-pressed={value === "list"} onClick={() => onChange("list")}><List aria-hidden="true" /></Button>
  </div>;
}
