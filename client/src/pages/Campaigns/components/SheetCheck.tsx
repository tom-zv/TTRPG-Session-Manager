import { useRef, useState, type RefObject } from "react";
import { useQuery } from "@tanstack/react-query";
import { useLocation } from "react-router-dom";
import type { CampaignDTO, CampaignMemberDTO, CampaignPartyMemberDTO } from "shared/DTO/campaigns/types.js";
import type { EncounterPrep } from "shared/DTO/encounterPrep.js";
import { listCampaignMembers, listCampaignParty, listCampaigns } from "src/api/campaignsApi.js";
import { CAMPAIGN_KEYS } from "src/api/query/keys.js";
import { requestJson } from "src/api/request.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { FormErrorAlert } from "src/components/FormControls/index.js";
import styles from "./Campaigns.module.css";

type Saved =
  | { closed: true }
  | { closed: false; members: CampaignMemberDTO[]; party: CampaignPartyMemberDTO[]; kept: ReadonlySet<number> };

/**
 * What decides whether a player's sheet read answers: an active campaign, membership, the character
 * in its party, control of it, and the character still available. Prep leaves one out when it was
 * deleted, or left the party or stopped being a PC since the party read. The GM's Compendium list
 * plays no part: prep also lists party characters outside it.
 */
async function readSaved(campaignId: number, signal: AbortSignal): Promise<Saved> {
  const campaign = (await listCampaigns(signal)).find(each => each.id === campaignId);
  if (!campaign || campaign.archived) return { closed: true };
  const [members, party] = await Promise.all([listCampaignMembers(campaignId, signal), listCampaignParty(campaignId, signal)]);
  // The party says who was on the roster when it was read. A roster that disagrees was read at another moment.
  const roster = new Set(members.map(member => member.userId));
  if (party.some(pc => pc.controllers.some(controller => controller.member !== roster.has(controller.userId)))) {
    throw new Error("The roster changed during the check. Check again.");
  }
  // After the party, so a character added meanwhile is not taken for an unavailable one.
  const prep = await requestJson<EncounterPrep>(
    `/api/dnd5e/encounters/prep?campaignId=${campaignId}`, "Could not check the characters", { signal },
  );
  const kept = new Set(prep.templates.filter(each => each.partyMember && each.role === "pc").map(each => each.templateId));
  return { closed: false, members, party, kept };
}

/** A GM's look at which saved players can open which sheets through this campaign. It only reads. */
export function SheetCheck({ campaign }: { campaign: CampaignDTO }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <div className={styles.sheetCheck}>
      <Button ref={button} size="sm" variant="ghost" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        Check player sheets
      </Button>
      {open && <SheetCheckDialog campaign={campaign} returnFocusRef={button} onClose={() => setOpen(false)} />}
    </div>
  );
}

function SheetCheckDialog({ campaign, returnFocusRef, onClose }: {
  campaign: CampaignDTO;
  returnFocusRef: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
}) {
  const close = useRef<HTMLButtonElement>(null);
  const userId = useAuth().currentUser?.id;
  const shown = useLocation().pathname === "/campaigns";
  // Nothing is kept: each opening and each return to the page reads everything again.
  const check = useQuery({
    queryKey: [...CAMPAIGN_KEYS.all, userId ?? 0, "sheetCheck", campaign.id],
    queryFn: ({ signal }) => readSaved(campaign.id, signal),
    enabled: userId !== undefined,
    subscribed: shown,
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
  });
  // Only the answer of a finished read is shown, never an older one while another is due or after it failed.
  const saved = check.isFetchedAfterMount && check.fetchStatus === "idle" && check.isSuccess ? check.data : null;

  return (
    <Dialog isOpen title={`Player sheets in ${campaign.name}`} onClose={onClose} initialFocusRef={close} returnFocusRef={returnFocusRef}>
      <div className={styles.dialogBody}>
        {check.fetchStatus === "fetching" && <p role="status" className={styles.muted}>Checking…</p>}
        {check.fetchStatus === "paused" && <p role="status" className={styles.muted}>Waiting for a network connection…</p>}
        {check.fetchStatus === "idle" && <FormErrorAlert error={check.error && `Not checked. ${check.error.message}`} />}
        {saved && (saved.closed
          ? <p>This campaign is archived or gone, so players cannot open any sheet through it.</p>
          : <SheetCheckResult {...saved} />)}
        <div className="dialog-buttons">
          <Button ref={close} onClick={onClose}>Close</Button>
          {/* A first read still under way would be joined, not replaced, so it has to finish first. */}
          <Button variant="primary" disabled={check.fetchStatus !== "idle"} onClick={() => void check.refetch()}>Check again</Button>
        </div>
      </div>
    </Dialog>
  );
}

function SheetCheckResult({ members, party, kept }: Extract<Saved, { closed: false }>) {
  const roster = new Set(members.map(member => member.userId));
  // Characters no player on the roster runs, and controllers from outside it: neither shows under a player.
  const gaps = party.flatMap(pc => {
    const outside = pc.controllers.filter(controller => !roster.has(controller.userId));
    const lines = outside.map(controller => ({
      key: `${pc.entityId}-${controller.userId}`,
      text: `${pc.name}: ${controller.username} runs it but is not on the roster, so cannot open it here.`,
    }));
    if (pc.controllers.length === 0) lines.push({ key: `${pc.entityId}-nobody`, text: `${pc.name}: no player runs it.` });
    if (!kept.has(pc.entityId) && outside.length === pc.controllers.length) {
      lines.push({ key: `${pc.entityId}-unavailable`, text: `${pc.name}: unavailable, so no player can open it.` });
    }
    return lines;
  });

  return (
    <>
      {members.length === 0 ? <p>No players on the roster.</p> : (
        <ul className={styles.checkList} aria-label="Players">
          {members.map(member => {
            const run = party.filter(pc => pc.controllers.some(controller => controller.userId === member.userId));
            return (
              <li key={member.userId}>
                <strong>{member.username}</strong>
                {run.length === 0 ? <p className={styles.muted}>No character in this party. That is fine for a spectator.</p> : (
                  <ul>
                    {run.map(pc => {
                      const others = pc.controllers.filter(controller => controller.userId !== member.userId);
                      return (
                        <li key={pc.entityId}>
                          {pc.name}: {kept.has(pc.entityId) ? "can open" : "unavailable"}
                          {others.length > 0 && ` (shared with ${others.map(controller => controller.username).join(", ")})`}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {party.length === 0 && <p>No characters in this party.</p>}
      {gaps.length > 0 && (
        <ul className={styles.checkList} aria-label="Other characters and controllers">
          {gaps.map(gap => <li key={gap.key}>{gap.text}</li>)}
        </ul>
      )}
      <p className={styles.hint}>From the saved roster, party and Played by. Nothing was changed. To correct something, use this card, then check again.</p>
    </>
  );
}
