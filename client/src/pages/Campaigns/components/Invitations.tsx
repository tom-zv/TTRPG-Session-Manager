import { useEffect, useRef, useState } from "react";
import { FiCopy, FiUserPlus } from "react-icons/fi";
import type { CampaignDTO } from "shared/DTO/campaigns/types.js";
import { useCreateInvitation, useInvitations, useRevokeInvitation } from "src/api/query/useCampaignQueries.js";
import { Button } from "src/components/Button/Button.js";
import { FormErrorAlert } from "src/components/FormControls/index.js";
import { invitationLink, isOnlyThisComputer } from "src/services/invitationLink.js";
import styles from "./Invitations.module.css";

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const when = (iso: string) => dateTime.format(new Date(iso));

/** Makes links that let one person each make an account in the campaign, and lists the open ones. */
export const Invitations = ({ campaign }: { campaign: CampaignDTO }) => {
  const { data: open, error } = useInvitations(campaign.id);
  const create = useCreateInvitation(campaign.id);
  const revoke = useRevokeInvitation(campaign.id);
  const inviteRef = useRef<HTMLButtonElement>(null);
  const made = create.data;

  // When the link goes, focus returns to the button, which is disabled until then.
  const wasShown = useRef(false);
  useEffect(() => {
    if (wasShown.current && !made) inviteRef.current?.focus();
    wasShown.current = made !== undefined;
  }, [made]);

  return (
    <div className={styles.invitations} role="group" aria-label={`Invitations to ${campaign.name}`}>
      <div>
        <Button
          ref={inviteRef} size="sm" icon={<FiUserPlus aria-hidden="true" />}
          loading={create.isPending} disabled={made !== undefined} onClick={() => create.mutate()}
        >
          Invite a player
        </Button>
      </div>
      <FormErrorAlert error={(create.error ?? revoke.error ?? error)?.message} />
      {made && <NewLink address={made.appUrl ?? window.location.origin} code={made.code} onDone={create.reset} />}
      {open && open.length > 0 && (
        <ul className={styles.open} aria-label="Open invitations">
          {open.map(({ id, createdAt, expiresAt }) => (
            <li key={id}>
              <span>Made {when(createdAt)}, valid until {when(expiresAt)}</span>
              <Button
                size="sm" variant="danger-ghost" aria-label={`Revoke the invitation made ${when(createdAt)}`}
                disabled={revoke.isPending}
                onClick={() => revoke.mutate(id, { onSuccess: () => { if (made?.invitation.id === id) create.reset(); } })}
              >
                Revoke
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

const NewLink = ({ address, code, onDone }: { address: string; code: string; onDone: () => void }) => {
  const [copy, setCopy] = useState<"copied" | "failed" | null>(null);
  const linkRef = useRef<HTMLInputElement>(null);
  const copyRef = useRef<HTMLButtonElement>(null);
  const link = invitationLink(address, code);

  useEffect(() => { copyRef.current?.focus(); }, []);

  const copyLink = async () => {
    try {
      // Missing where the app is open over plain http from another computer.
      await navigator.clipboard.writeText(link);
      setCopy("copied");
    } catch {
      linkRef.current?.focus();
      linkRef.current?.select();
      setCopy("failed");
    }
  };

  return (
    <div className={styles.link}>
      <div className={styles.linkRow}>
        <input ref={linkRef} readOnly value={link} aria-label="Invitation link" onFocus={event => event.currentTarget.select()} />
        <Button ref={copyRef} variant="primary" icon={<FiCopy aria-hidden="true" />} onClick={() => void copyLink()}>Copy</Button>
        <Button onClick={onDone}>Done</Button>
      </div>
      <p role="status">
        {copy === "copied" ? "Copied. " : copy === "failed" ? "Press Ctrl+C to copy the marked link. " : ""}
        Send it to one player: it makes one account. It is shown only this once.
      </p>
      {isOnlyThisComputer(address) && (
        <p className={styles.warning} role="alert">
          This link opens only on this PC. Set APP_PUBLIC_URL in server/.env to the address your players use and restart
          the server, or open the app at that address yourself. Then make a new invitation.
        </p>
      )}
    </div>
  );
};
