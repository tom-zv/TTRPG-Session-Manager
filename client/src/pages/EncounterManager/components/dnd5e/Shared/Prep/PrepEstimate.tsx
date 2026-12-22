import { FiArrowRight } from "react-icons/fi";
import { estimateEncounterBudget } from "shared/domain/encounters/dnd5e/combat/budget.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import type { EncounterPrepTemplate } from "shared/DTO/encounterPrep.js";
import { Button } from "src/components/Button/Button.js";
import { DIFFICULTY_WORDS } from "./difficultyWords.js";
import { creatureNames, groupedNames } from "./groupedNames.js";
import styles from "./PrepWorkspace.module.css";

interface Props {
  encounter: DnD5eEncounter;
  templates: readonly EncounterPrepTemplate[] | undefined;
  error: boolean;
  fetching: boolean;
  retry: () => void;
  showDetails: () => void;
}

/** One advisory line for the opening fight. It never holds up roster work: it only reads templates. */
export function PrepEstimate({ encounter, templates, error, fetching, retry, showDetails }: Props) {
  const board = rosterState({ ...encounter, entityStates: encounter.entities });
  const names = creatureNames(encounter.entities);
  let total;
  let note;
  if (!templates) {
    total = error
      ? <span role="alert">Budget unavailable. <Button size="sm" onClick={retry}>Retry</Button></span>
      : <span role="status">Loading…</span>;
  } else {
    const budget = estimateEncounterBudget(board.entityStates, new Map(templates.map(entry => [entry.templateId, entry])),
      board.roster.groups);
    const { opening, partyIds, missingLevelIds } = budget;
    const gaps = [
      opening.unknownXpIds.length > 0 && `Unknown XP: ${groupedNames(opening.unknownXpIds, names)}`,
      missingLevelIds.length > 0 && `Missing level: ${groupedNames(missingLevelIds, names)}`,
      !partyIds.length && "No opening party",
    ].filter(Boolean);
    total = <strong>{opening.enemies.length
      ? `${opening.knownXp.toLocaleString("en-US")} XP${opening.unknownXpIds.length ? " known" : ""} · ${
        opening.difficulty ? DIFFICULTY_WORDS[opening.difficulty] : "Unrated"}`
      : "No opening enemies"}</strong>;
    note = <>
      {error && <p role="alert">Budget may be out of date. <Button size="sm" onClick={retry}>Retry</Button></p>}
      {gaps.length > 0 && <p>{gaps.join(" · ")}</p>}
    </>;
  }
  return <section aria-label="Opening estimate" className={styles.estimate} aria-busy={fetching || undefined}>
    <div className={styles.mini}>
      <span>Opening budget</span>
      {total}
      <button type="button" className={styles.link} data-details onClick={showDetails}>Details <FiArrowRight aria-hidden="true" /></button>
    </div>
    {note}
  </section>;
}
