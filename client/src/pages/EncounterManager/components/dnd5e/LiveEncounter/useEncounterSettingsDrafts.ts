import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { CampaignAutomationDTO } from "shared/DTO/campaigns/types.js";
import { resolveCampaignSettings, type CampaignSettings, type EncounterSettings, type EncounterSettingsPatch } from "shared/domain/encounters/dnd5e/settings.js";
import { CampaignApiError, getCampaignAutomation, updateCampaignAutomation } from "src/api/campaignsApi.js";
import { CAMPAIGN_KEYS } from "src/api/query/keys.js";
import { overlappingWrites } from "src/api/query/overlappingWrites.js";
import type { DnD5eEncounterActions } from "../../../services/dnd5e/DnD5eEncounterActions.js";
import { useBoardHeld } from "../Shared/BoardHold.js";

export type SettingsProps = {
  userId: number;
  campaignId: number;
  settings: EncounterSettings;
  actions: Pick<DnD5eEncounterActions, "global">;
  canMutate: boolean;
  unanswered: () => boolean;
  /** The request never left, for lack of a connection. */
  unsent?: () => boolean;
  /** Server states read this visit. After a send without an answer, Apply waits for a later one. */
  syncs?: number;
  /** Read the board again, which shows whether the change applied. */
  recheck?: () => Promise<unknown> | void;
  /** The last read of the board did not finish. */
  readFailed?: boolean;
};

const beginWrite = overlappingWrites();

function changes(base: CampaignSettings, values: CampaignSettings): EncounterSettingsPatch {
  const automation = Object.fromEntries(Object.entries(values.automation)
    .filter(([key, value]) => base.automation[key as keyof CampaignSettings["automation"]] !== value));
  return {
    ...(Object.keys(automation).length && { automation }),
    ...(values.visibility.monsterHp !== base.visibility.monsterHp && { visibility: values.visibility }),
  };
}

// Untouched leaves follow the board. A broadcast or reconnect can settle an edit even without an ack.
function useDraft(base: CampaignSettings | undefined) {
  const [edits, setEdits] = useState<EncounterSettingsPatch>({});
  const [message, setMessage] = useState("");
  const values = base && {
    automation: { ...base.automation, ...edits.automation },
    visibility: { ...base.visibility, ...edits.visibility },
  };
  const patch = base && values ? changes(base, values) : edits;
  const count = (p: EncounterSettingsPatch) => Object.keys(p.automation ?? {}).length + Number(!!p.visibility);
  if (count(patch) < count(edits)) setEdits(patch);

  function change(next: CampaignSettings, note = "") {
    if (base) setEdits(changes(base, next));
    setMessage(note);
  }
  function revert() {
    setEdits({});
    setMessage("");
  }
  return { values, patch, dirty: !!count(patch), message, setMessage, change, revert };
}

export function useEncounterSettingsDrafts(
  { userId, campaignId, settings, actions, canMutate, unanswered, unsent, syncs = 0, recheck, readFailed = false }: SettingsProps, token: string,
) {
  const client = useQueryClient();
  const [campaign, setCampaign] = useState(false);
  const [requested, setRequested] = useState(false);
  const [saving, setSaving] = useState(false);
  // The read count when an Apply got no answer: the board has to be read again before the next one.
  const [unknownAt, setUnknownAt] = useState<number>();
  const held = useBoardHeld();
  const awaiting = unknownAt !== undefined && syncs <= unknownAt;
  const queryKey = CAMPAIGN_KEYS.automation(userId, campaignId);
  // The token authorizes this request and must stay out of the shared cache key.
  const queryFn = ({ signal }: { signal: AbortSignal }) => getCampaignAutomation(campaignId, token, signal);
  const query = useQuery({
    queryKey, queryFn,
    enabled: requested, retry: false, refetchOnMount: "always", staleTime: 0,
  });
  const applied = resolveCampaignSettings(settings);
  const live = useDraft(applied);
  const defaults = useDraft(query.isFetchedAfterMount ? query.data : undefined);
  const active = campaign ? defaults : live;
  const ready = query.isFetchedAfterMount && query.isSuccess && !query.isFetching;
  const disabled = saving || (campaign ? !ready : !canMutate);
  const applying = disabled || (!campaign && (awaiting || held));
  const sameSession = () => localStorage.getItem("sessionToken") === token;

  async function saveCampaign(opening: CampaignAutomationDTO) {
    const write = beginWrite(client, campaignId);
    try {
      const result = await updateCampaignAutomation({
        campaignId, expectedRevision: opening.revision, ...defaults.patch,
      }, token);
      await client.cancelQueries({ queryKey });
      if (!sameSession()) return;
      const current = client.setQueryData<CampaignAutomationDTO>(queryKey,
        old => old && old.revision > result.revision ? old : result);
      if (current && current.revision > result.revision) {
        defaults.setMessage("Campaign defaults changed. Review your edits before applying again.");
        return;
      }
      defaults.revert();
      defaults.setMessage("Saved for new encounters in this campaign.");
    } catch (error) {
      if (!(error instanceof CampaignApiError && error.status === 409)) throw error;
      await query.refetch();
      defaults.setMessage("Campaign defaults changed. Review your edits before applying again.");
    } finally {
      write.finish();
      if (sameSession() && write.hasOverlap()) await client.invalidateQueries({ queryKey });
    }
  }

  async function apply() {
    if (disabled || !active.dirty || !sameSession() || (!campaign && (awaiting || held))) return;
    setSaving(true);
    active.setMessage("");
    try {
      if (campaign && query.data) await saveCampaign(query.data);
      else if (!campaign && canMutate) {
        const accepted = await actions.global.updateEncounterSettings(live.patch);
        if (!accepted) {
          const unknown = unanswered();
          if (unknown) {
            setUnknownAt(syncs);
            void Promise.resolve(recheck?.()).catch(() => {});
          }
          live.setMessage(unknown ? "No reply. It may have applied. Check the board before applying again."
            : unsent?.() ? "Not sent. The connection was down. Your edits are kept."
            : "Change refused. Review your edits and try again.");
        } else {
          setUnknownAt(undefined);
          live.setMessage("Waiting for the board to confirm your edits.");
        }
      }
    } catch (error) {
      active.setMessage(error instanceof Error ? error.message : "Could not apply settings.");
    } finally {
      setSaving(false);
    }
  }

  return { applying, awaiting, campaign, setCampaign: (next: boolean) => {
    if (next) setRequested(true);
    setCampaign(next);
  }, live, defaults, active, saving, disabled, query, apply,
    // Reading again never applies the edits again.
    reread: () => { void Promise.resolve(recheck?.()).catch(() => {}); },
    readFailed,
    copy: () => defaults.change(applied, "Copied applied settings. Review before applying.") };
}
