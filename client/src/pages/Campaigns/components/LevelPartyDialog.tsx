import React, { useMemo, useRef } from "react";
import type { CampaignDTO } from "shared/DTO/campaigns/types.js";
import type { PcPartyLevelRow } from "shared/DTO/pcSheets/types.js";
import { WriteValidationError } from "src/api/writeFailure.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { useGrantPartyLevels, usePartyLevels } from "src/pages/Compendium/api/query/usePartyLevels.js";
import styles from "./LevelPartyDialog.module.css";

const MAX_LEVEL = 20;

/**
 * The level a row is offered (D13): one above the higher of its level and its available level, so a
 * character that has not walked an earlier grant gets one more. null at the maximum.
 */
const offeredLevel = (row: PcPartyLevelRow): number | null => {
  const from = Math.max(row.level, row.availableLevel);
  return from >= MAX_LEVEL ? null : from + 1;
};

const levelsText = (count: number) => `${count} ${count === 1 ? "level" : "levels"} not walked yet`;

/** "2 → 3", "2 → 4, 1 level not walked yet", "20 (maximum)". */
const offerText = (row: PcPartyLevelRow): string => {
  const offer = offeredLevel(row);
  const unwalked = row.availableLevel > row.level ? `, ${levelsText(row.availableLevel - row.level)}` : "";
  if (offer === null) return row.level >= MAX_LEVEL ? `${MAX_LEVEL} (maximum)` : `${row.level} → ${MAX_LEVEL} (maximum)${unwalked}`;
  return `${row.level} → ${offer}${unwalked}`;
};

const errorMessage = (error: unknown) => error instanceof WriteValidationError
  ? error.issues.map(issue => issue.message).join(" ")
  : error instanceof Error ? error.message : "Something went wrong";

/**
 * "Level party up" (D11): lists the campaign's party with the level each would be granted, read
 * fresh when the dialog opens, and grants exactly the levels shown on Confirm. The dialog stays open
 * with the answer, so a second Confirm sends the levels shown then, never the earlier ones.
 */
export const LevelPartyDialog: React.FC<{
  campaign: CampaignDTO;
  returnFocusRef: React.RefObject<HTMLElement | null>;
  onClose: () => void;
}> = ({ campaign, returnFocusRef, onClose }) => {
  const { currentUser } = useAuth();
  const userId = currentUser?.id ?? 0;
  const isGm = currentUser?.isGm ?? false;
  const viewer = useMemo(() => ({ userId, isGm, campaignId: campaign.id }), [userId, isGm, campaign.id]);
  const levels = usePartyLevels(viewer);
  const grant = useGrantPartyLevels(viewer);
  // A second press before the first answer must not send again (the button disables a render later).
  const sending = useRef(false);

  // Only what this opening read, never a cached answer from an earlier visit. While a failed grant
  // reads the levels again (also offline, paused), the levels shown may already be granted.
  const rereading = grant.isPending && levels.fetchStatus !== "idle";
  const rows = levels.isFetchedAfterMount && !levels.isError && !rereading ? levels.data?.party : undefined;
  const grants = rows?.flatMap((row) => {
    const toLevel = offeredLevel(row);
    return toLevel === null ? [] : [{ entityId: row.entityId, toLevel }];
  }) ?? [];

  const confirm = () => {
    if (sending.current || grants.length === 0) return;
    sending.current = true;
    grant.mutate({ grants }, { onSettled: () => { sending.current = false; } });
  };

  return (
    <Dialog isOpen onClose={onClose} title={`Level up the party of ${campaign.name}`} returnFocusRef={returnFocusRef}>
      <div className={styles.body}>
        {levels.isError ? <p role="alert" className={styles.error}>{errorMessage(levels.error)}</p>
          : !rows ? <p className={styles.muted} aria-busy="true">Loading levels…</p>
          : rows.length === 0 ? <p className={styles.muted}>No characters in this party can be levelled here.</p>
          : (
            <table className={styles.table} aria-label="Party levels">
              <thead>
                <tr>
                  <th scope="col">Character</th>
                  <th scope="col">Players</th>
                  <th scope="col">Level</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.entityId}>
                    <th scope="row">{row.name}</th>
                    <td className={styles.muted}>{row.players.length > 0 ? row.players.join(", ") : "no player"}</td>
                    <td>{offerText(row)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        {rows && rows.length > 0 && grants.length === 0 && (
          <p className={styles.muted}>Every character is at the maximum level.</p>
        )}
        {grant.error ? <p role="alert" className={styles.error}>{errorMessage(grant.error)}</p>
          : grant.isSuccess && <p role="status" className={styles.success}>Levels granted. Each player's sheet now offers the level up.</p>}
        <div className="dialog-buttons">
          <Button variant="ghost" onClick={onClose}>{grant.isSuccess ? "Done" : "Cancel"}</Button>
          <Button variant="primary" onClick={confirm} loading={grant.isPending} disabled={grants.length === 0}>
            Grant levels
          </Button>
        </div>
      </div>
    </Dialog>
  );
};
