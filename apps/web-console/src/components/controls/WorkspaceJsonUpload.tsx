import { AttachmentUpload, type AttachmentUploadItem } from "../beui/components/motion/attachment-upload";

const NO_ATTACHMENTS: AttachmentUploadItem[] = [];

/** Single-file JSON picker. The caller owns the parsed preview and its errors. */
export function WorkspaceJsonUpload({ label, sizeLabel, maxSize, disabled, compact, onFile, onTooLarge }: {
  label: string;
  sizeLabel?: string;
  maxSize?: number;
  disabled?: boolean;
  compact?: boolean;
  onFile: (file: File) => void;
  onTooLarge?: () => void;
}) {
  return (
    <AttachmentUpload
      value={NO_ATTACHMENTS}
      classNames={compact ? { dropzone: "min-h-32" } : undefined}
      title={label}
      labels={{ input: label }}
      description={sizeLabel}
      maxFileSize={maxSize}
      accept=".json,application/json"
      multiple={false}
      maxFiles={1}
      disabled={disabled}
      onFilesAdded={(_, files) => {
        if (files[0]) onFile(files[0]);
      }}
      onFilesRejected={(_, reason) => {
        if (reason === "too-large") onTooLarge?.();
      }}
    />
  );
}
