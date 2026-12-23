import { useEffect, useRef, type RefObject } from "react";
import { useMutation } from "@tanstack/react-query";
import type { CampaignMemberDTO } from "shared/DTO/campaigns/types.js";
import { resetMemberPassword } from "src/api/campaignsApi.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { FormErrorAlert } from "src/components/FormControls/index.js";
import styles from "./ResetPasswordDialog.module.css";

interface ResetPasswordDialogProps {
  campaignId: number;
  member: CampaignMemberDTO;
  returnFocusRef: RefObject<HTMLElement | null>;
  onClose: () => void;
}

/** Asks first, then shows the player's temporary password. Closing the dialog forgets it. */
export const ResetPasswordDialog = ({ campaignId, member, returnFocusRef, onClose }: ResetPasswordDialogProps) => {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const doneRef = useRef<HTMLButtonElement>(null);
  const reset = useMutation({ mutationFn: () => resetMemberPassword(campaignId, member.userId), gcTime: 0 });

  // The button that was pressed is gone.
  useEffect(() => { if (reset.isSuccess) doneRef.current?.focus(); }, [reset.isSuccess]);

  return (
    // Closing while the reset runs would lose the only sight of the new password.
    <Dialog
      isOpen
      onClose={() => { if (!reset.isPending) onClose(); }}
      title={reset.isSuccess ? `Temporary password for ${member.username}` : `Reset ${member.username}’s password?`}
      initialFocusRef={cancelRef}
      returnFocusRef={returnFocusRef}
    >
      {reset.isSuccess ? (
        <div className={styles.body}>
          <output className={styles.password} aria-label="Temporary password">{reset.data}</output>
          <p>Give it to {member.username}. They can choose their own with Change password in the user menu.</p>
          <p>It is shown only this once. If it gets lost, reset the password again.</p>
          <div className="dialog-buttons">
            <Button ref={doneRef} variant="primary" onClick={onClose}>Done</Button>
          </div>
        </div>
      ) : (
        <div className={styles.body}>
          <p>Their current password stops working and they are signed out on every device. You get a temporary password to give them.</p>
          <FormErrorAlert error={reset.error?.message} />
          <div className="dialog-buttons">
            <Button ref={cancelRef} onClick={onClose} disabled={reset.isPending}>Cancel</Button>
            <Button variant="danger" loading={reset.isPending} onClick={() => reset.mutate()}>Reset password</Button>
          </div>
        </div>
      )}
    </Dialog>
  );
};
