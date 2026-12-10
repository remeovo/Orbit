import { Children, isValidElement, type ComponentProps, type ReactNode } from "react";
import { Select, SelectContent, SelectItem, SelectTrigger } from "../beui/components/motion/select";

type Option = {
  value: string;
  disabled?: boolean;
  label: string;
};

function optionsFrom(children: ReactNode, disabled = false, group = ""): Option[] {
  return Children.toArray(children).flatMap((child) => {
    if (!isValidElement<{ disabled?: boolean; value?: string | number; label?: string; children?: ReactNode }>(child)) return [];
    if (child.type === "optgroup") return optionsFrom(child.props.children, disabled || child.props.disabled, child.props.label);
    if (child.type !== "option") return [];
    const text = Children.toArray(child.props.children).join("");
    return [{
      value: String(child.props.value ?? text),
      disabled: disabled || child.props.disabled,
      label: group && text ? `${group} · ${text}` : text,
    }];
  });
}

/** BeUI 下拉组件，复用领域页面提供的选项、禁用状态和原生 label。 */
export function WorkspaceSelect({
  id, value, disabled, onValueChange, children, className, "aria-label": label, "aria-describedby": description,
}: Pick<ComponentProps<"select">, "id" | "disabled" | "children" | "className" | "aria-label" | "aria-describedby"> & {
  value: string | number;
  onValueChange: (value: string) => void;
}) {
  const options = optionsFrom(children);
  const current = options.find(option => option.value === String(value));
  return (
    <Select id={id} value={String(value)} disabled={disabled} onValueChange={onValueChange} className={`workspace-select ${className === "input" ? "" : className ?? ""}`}>
      <SelectTrigger aria-label={label} aria-describedby={description} className="workspace-select-trigger">
        <span className="truncate">{current?.label ?? "请选择"}</span>
      </SelectTrigger>
      <SelectContent className="workspace-select-options">
        {options.map(option => <SelectItem key={option.value} value={option.value} disabled={option.disabled}>{option.label}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}
