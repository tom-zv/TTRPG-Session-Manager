import { useRef, type ReactNode, type RefObject } from "react";
import Dialog, { type DialogHistoryButtons } from "../Dialog/Dialog.js";
import { Button } from "../Button/Button.js";

export interface ConfirmDialogProps {
  isOpen: boolean;
  title: string;
  message: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  /** Where focus goes once the question closes; defaults to what had focus when it opened. */
  returnFocusRef?: RefObject<HTMLElement | null>;
  /** `hold` for a question that answers a leave, or Back would cancel what a Back may have asked. */
  historyButtons?: DialogHistoryButtons;
}

/**
 * A yes/no question asked in the app. Focus starts on Cancel so a repeated Enter never confirms;
 * Escape and a press outside cancel. The asker keeps the open question in its own state.
 */
export const ConfirmDialog = ({
  isOpen,
  title,
  message,
  confirmLabel,
  cancelLabel = "Cancel",
  danger = false,
  onConfirm,
  onCancel,
  returnFocusRef,
  historyButtons,
}: ConfirmDialogProps) => {
  const cancelRef = useRef<HTMLButtonElement>(null);
  return (
    <Dialog
      isOpen={isOpen}
      onClose={onCancel}
      title={title}
      initialFocusRef={cancelRef}
      returnFocusRef={returnFocusRef}
      historyButtons={historyButtons}
    >
      <p>{message}</p>
      <div className="dialog-buttons">
        <Button ref={cancelRef} onClick={onCancel}>{cancelLabel}</Button>
        <Button variant={danger ? "danger" : "primary"} onClick={onConfirm}>{confirmLabel}</Button>
      </div>
    </Dialog>
  );
};
