import { forwardRef, type ComponentPropsWithoutRef } from "react";
import { Input } from "../beui/components/motion/input";
import { cn } from "../beui/lib/utils";

type WorkspaceInputProps = Omit<ComponentPropsWithoutRef<"input">, "value" | "defaultValue"> & {
  value?: string | number;
  defaultValue?: string | number;
};

/** BeUI text and numeric fields with native form attributes and change events. */
export const WorkspaceInput = forwardRef<HTMLInputElement, WorkspaceInputProps>(function WorkspaceInput(
  { className, onChange, value, defaultValue, ...props },
  ref,
) {
  return (
    <Input
      {...props}
      ref={ref}
      className="workspace-field"
      classNames={{ field: "workspace-field-box", input: cn("workspace-field-value", className) }}
      value={value === undefined ? undefined : String(value)}
      defaultValue={defaultValue === undefined ? undefined : String(defaultValue)}
      onInputChange={onChange}
    />
  );
});
