import { useState } from "react";
import type { EffectShareInput } from "shared/DTO/effects/library.js";
import { useCampaignParty } from "src/api/query/useCampaignQueries.js";
import { useSelectedCampaign } from "src/app/contexts/CampaignSelectionContext.js";
import Dialog from "src/components/Dialog/Dialog.js";
import browser from "../browser/Browser.module.css";
import styles from "../sheetEditor/SheetEditor.module.css";

type Sharing = Omit<EffectShareInput, "revision">;
type Props = {
  name: string;
  /** `campaign` is absent for an effect without a maker, which every player already finds. */
  initial: Sharing;
  pending: boolean;
  error: Error | null;
  onSave: (sharing: Sharing) => void;
  onClose: () => void;
};

/** Who gets an effect in this campaign: everyone, or characters it is given to whatever their sheets say. */
export function ShareDialog({ name, initial, pending, error, onSave, onClose }: Props) {
  const campaign = useSelectedCampaign();
  const party = useCampaignParty(campaign?.id ?? null);
  const [value, setValue] = useState(initial);
  const { characterIds } = value;
  const homebrew = initial.campaign !== undefined;
  return (
    <Dialog isOpen onClose={onClose} title={`${homebrew ? "Share" : "Give"} ${name}`}>
      <div className={styles.campaignsDialog}>
        {homebrew && (
          <label className={styles.placementOption}>
            <input type="checkbox" checked={value.campaign} onChange={event => setValue({ ...value, campaign: event.target.checked })} />
            Everyone in {campaign?.name ?? "this campaign"} can find and use it
          </label>
        )}
        <fieldset className={styles.shareCharacters}>
          <legend>Give it to a character</legend>
          <p className={browser.hint}>It joins that character’s effects even when nothing on the sheet grants it, such as a curse or a boon.</p>
          {party.isError ? <button type="button" className={browser.secondaryButton} onClick={() => void party.refetch()}>Retry loading the party</button>
            : !party.data ? <p role="status">Loading the party…</p>
            : party.data.length === 0 ? <p>No characters in this campaign’s party yet.</p>
            : <ul className={styles.campaignChoices}>
              {party.data.map(({ entityId, name: character, controllers }) => (
                <li key={entityId}>
                  <label className={styles.placementOption}>
                    <input type="checkbox" checked={characterIds.includes(entityId)}
                      onChange={event => setValue({ ...value, characterIds: event.target.checked
                        ? [...characterIds, entityId] : characterIds.filter(id => id !== entityId) })} />
                    {character}{controllers.length > 0 && ` (${controllers.map(controller => controller.username).join(", ")})`}
                  </label>
                </li>
              ))}
            </ul>}
        </fieldset>
        {error && <p className={browser.statusError} role="alert">{error.message}</p>}
        <div className={browser.actionRow}>
          <button type="button" className={browser.secondaryButton} onClick={onClose}>Cancel</button>
          <button type="button" className={browser.primaryButton} disabled={pending || !party.data} onClick={() => onSave(value)}>
            {pending ? "Saving…" : "Save"}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
