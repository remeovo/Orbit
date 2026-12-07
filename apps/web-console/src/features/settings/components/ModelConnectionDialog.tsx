import { useId, useRef, useState } from "react";
import { UnsavedChangesDialog } from "../../../components/feedback/UnsavedChangesDialog";
import type { ModelConnectionSummary } from "../../../api/model-connections";
import { CenterMorphModal, CenterMorphModalContent } from "../../../components/beui/components/motion/center-morph-modal";
import { ModelConnectionForm } from "./ModelConnectionForm";

/** 模型配置的 BeUI 模态框，将保存与关闭回调交给调用方。 */
export function ModelConnectionDialog({ onSaved, onClose, connection }: {
  connection?: ModelConnectionSummary;
  onSaved: (connection: ModelConnectionSummary) => void;
  onClose: () => void;
}) {
  const [state, setState] = useState({ dirty: false, saving: false });
  const [leaving, setLeaving] = useState(false);
  const save = useRef<() => Promise<boolean>>(async () => false);
  function close() {
    if (state.saving || leaving) return;
    if (state.dirty) setLeaving(true);
    else onClose();
  }
  const descriptionId = useId();
  const portalContainer = typeof document === "undefined" ? undefined : document.querySelector<HTMLElement>(".compact-console") ?? undefined;
  const title = connection ? "编辑模型配置" : "添加模型配置";
  return (
    <CenterMorphModal open onOpenChange={open => { if (!open) close(); }}>
      <CenterMorphModalContent portalContainer={portalContainer} ariaLabel={title} ariaDescribedBy={descriptionId} className="model-connection-dialog"
        closeButtonLabel="关闭模型配置">
        <header className="model-dialog-heading">
          <div>
            <h2>{title}</h2>
            <p id={descriptionId}>选择接入方式，填写模型与访问凭据。</p>
          </div>
        </header>
        {leaving ? (
          <UnsavedChangesDialog
            busy={state.saving}
            onCancel={() => setLeaving(false)}
            onDiscard={onClose}
            onSave={() => { void save.current().then(saved => { if (!saved) setLeaving(false); }); }}
          />
        ) : null}
        <ModelConnectionForm connection={connection} onSaved={onSaved} onCancel={close}
          onStateChange={setState} registerSave={callback => { save.current = callback; }} />
      </CenterMorphModalContent>
    </CenterMorphModal>
  );
}
