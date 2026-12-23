import type { ReactNode } from "react";
import { FiArrowRight, FiEyeOff, FiUserPlus } from "react-icons/fi";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import { useEncounterNotes } from "src/pages/EncounterManager/api/dnd5e/encounters/libraryApi.js";
import { creatureNames, groupedNames } from "./groupedNames.js";
import { PrepPanel } from "./PrepPanel.js";
import styles from "./PrepWorkspace.module.css";

interface Props {
  encounter: DnD5eEncounter;
  userId: number;
  campaignId: number;
  estimate: ReactNode;
  removal: ReactNode;
  openNotes: () => void;
  foot?: ReactNode;
}

/** The summary beside the roster: the opening budget, who waits out of sight and the private notes. */
export function PrepOverview({ encounter, userId, campaignId, estimate, removal, openNotes, foot }: Props) {
  const listed = (who: DnD5eEncounter["entities"]) => groupedNames(who.map(member => member.instanceId), creatureNames(who));
  const members = encounter.entities.filter(member => !member.inGrave);
  const hidden = members.filter(member => member.hidden && !member.inReserve);
  const reserves = members.filter(member => member.inReserve);
  const notes = useEncounterNotes(userId, campaignId, encounter.id);
  const text = notes.saved.data?.text.trim();
  return <PrepPanel title="Encounter overview" foot={foot}>
    {estimate}
    {(hidden.length > 0 || reserves.length > 0) && <div className={styles.plans}>
      {hidden.length > 0 && <div className={styles.brief}>
        <FiEyeOff aria-hidden="true" />
        <div><strong>Hidden at the start</strong><p>{listed(hidden)}</p></div>
      </div>}
      {reserves.length > 0 && <div className={styles.brief}>
        <FiUserPlus aria-hidden="true" />
        <div><strong>In reserve</strong><p>{listed(reserves)}</p></div>
      </div>}
    </div>}
    <section aria-label="Private notes" className={styles.block}>
      <div className={styles.between}>
        <h3>GM notes</h3>
        <button type="button" className={styles.link} onClick={openNotes}>
          {text ? <>Open notes <FiArrowRight aria-hidden="true" /></> : "Add note"}
        </button>
      </div>
      {notes.saved.isError ? <p role="alert">Could not read the notes.</p> : text && <p className={styles.excerpt}>{text}</p>}
    </section>
    <div className={styles.added}>{removal}</div>
  </PrepPanel>;
}
