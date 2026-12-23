import { useEffect, useRef, useState, type FormEvent, type RefObject } from "react";
import { useMutation } from "@tanstack/react-query";
import { changePassword } from "src/api/authApi.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { FormErrorAlert, FormField } from "src/components/FormControls/index.js";
import styles from "./ChangePasswordDialog.module.css";

interface ChangePasswordDialogProps {
  /** For password managers: whose password the form changes. */
  username: string;
  returnFocusRef: RefObject<HTMLElement | null>;
  onClose: () => void;
}

/** Changes the signed-in user's password, then says that their other devices are signed out. */
export const ChangePasswordDialog = ({ username, returnFocusRef, onClose }: ChangePasswordDialogProps) => {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [repeated, setRepeated] = useState("");
  const [mismatch, setMismatch] = useState(false);
  const doneRef = useRef<HTMLButtonElement>(null);
  const change = useMutation({ mutationFn: changePassword });

  // The form that held focus is gone.
  useEffect(() => { if (change.isSuccess) doneRef.current?.focus(); }, [change.isSuccess]);

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    const differs = newPassword !== repeated;
    setMismatch(differs);
    if (!differs) change.mutate({ currentPassword, newPassword });
  };

  return (
    // The outcome of a change under way must be seen, so the dialog stays until it is known.
    <Dialog isOpen onClose={() => { if (!change.isPending) onClose(); }} title="Change password" returnFocusRef={returnFocusRef}>
      {change.isSuccess ? (
        <div className={styles.body}>
          <p role="status">Password changed. Your other devices are signed out.</p>
          <div className="dialog-buttons">
            <Button ref={doneRef} variant="primary" onClick={onClose}>Done</Button>
          </div>
        </div>
      ) : (
        <form className={styles.body} onSubmit={onSubmit}>
          <input type="text" autoComplete="username" value={username} readOnly hidden />
          <FormField label="Current password">
            <input
              type="password"
              autoComplete="current-password"
              value={currentPassword}
              onChange={(event) => setCurrentPassword(event.target.value)}
              required
            />
          </FormField>
          <FormField label="New password">
            <input
              type="password"
              autoComplete="new-password"
              value={newPassword}
              onChange={(event) => { setNewPassword(event.target.value); setMismatch(false); }}
              required
            />
          </FormField>
          <FormField label="Repeat new password" error={mismatch ? "Passwords do not match" : undefined}>
            <input
              type="password"
              autoComplete="new-password"
              value={repeated}
              onChange={(event) => { setRepeated(event.target.value); setMismatch(false); }}
              required
            />
          </FormField>
          <FormErrorAlert error={change.error?.message} />
          <div className="dialog-buttons">
            <Button onClick={onClose} disabled={change.isPending}>Cancel</Button>
            <Button type="submit" variant="primary" loading={change.isPending}>Change password</Button>
          </div>
        </form>
      )}
    </Dialog>
  );
};
