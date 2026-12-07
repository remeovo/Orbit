import { RotateCcw } from "lucide-react";
import type { ReactNode } from "react";
import { Alert, AlertContent, AlertIcon } from "../beui/components/motion/alert";
import { Button } from "../beui/components/motion/button/base";
import "../../styles/error-notice.css";

/** 各页面共用的错误提示与重试入口。 */
export function ErrorNotice({ message, onRetry, actionLabel = "重试", children }: {
  message: string;
  onRetry?: () => void;
  actionLabel?: string;
  children?: ReactNode;
}) {
  return (
    <Alert variant="destructive" className="error-notice" contentClassName="error-notice__row">
      <AlertIcon className="error-notice__icon" />
      <AlertContent className="error-notice__content">
        <p>{message}</p>
        {children}
      </AlertContent>
      {onRetry ? (
        <Button variant="outline" size="sm" className="error-notice__action" onClick={onRetry}>
          <RotateCcw aria-hidden="true" />
          {actionLabel}
        </Button>
      ) : null}
    </Alert>
  );
}
