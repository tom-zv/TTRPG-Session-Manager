import { useState } from "react";
import { estimateEncounterBudget } from "shared/domain/encounters/dnd5e/combat/budget.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import type { EncounterPrepTemplate } from "shared/DTO/encounterPrep.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { memberLabel } from "../Effects/useEffectPicker.js";
import { Budget } from "./Budget.js";
import { groupedNames } from "./groupedNames.js";
import styles from "./PrepWorkspace.module.css";

interface Props {
  encounter: DnD5eEncounter;
  userId: number;
  templates: readonly EncounterPrepTemplate[] | undefined;
  error: boolean;
  fetching: boolean;
  retry: () => void;
}

const WORDS = { low: "Low", moderate: "Moderate", high: "High", aboveHigh: "Above high" } as const;

/** One advisory line for the opening fight. It never holds up roster work: it only reads templates. */
export function PrepEstimate({ encounter, userId, templates, error, fetching, retry }: Props) {
  const [details, setDetails] = useState(false);
  const board = rosterState({ ...encounter, entityStates: encounter.entities });
  const names = new Map(encounter.entities.map(member => [member.instanceId, memberLabel(member, true)]));
  let body;
  if (!templates) {
    body = error
      ? <p role="alert">Budget unavailable. <Button size="sm" onClick={retry}>Retry</Button></p>
      : <p role="status">Loading the opening estimate…</p>;
  } else {
    const budget = estimateEncounterBudget(board.entityStates, new Map(templates.map(entry => [entry.templateId, entry])),
      board.roster.groups);
    const { opening, partyIds, missingLevelIds, knownBudget } = budget;
    const gaps = [
      opening.unknownXpIds.length > 0 && `Unknown XP: ${groupedNames(opening.unknownXpIds, names)}`,
      missingLevelIds.length > 0 && `Missing level: ${groupedNames(missingLevelIds, names)}`,
      !partyIds.length && "No opening party",
    ].filter(Boolean);
    body = <>
      {error && <p role="alert">Budget may be out of date. <Button size="sm" onClick={retry}>Retry</Button></p>}
      <p>
        <strong>{opening.enemies.length ? `${opening.knownXp} XP${opening.unknownXpIds.length ? " known" : ""}` : "No opening enemies"}</strong>
        {" · "}{opening.difficulty ? WORDS[opening.difficulty] : "Unrated"}
        {partyIds.length > 0 && <small> · Low {knownBudget.low} · Moderate {knownBudget.moderate} · High {knownBudget.high}</small>}
      </p>
      {gaps.length > 0 && <small>{gaps.join(" · ")}</small>}
    </>;
  }
  return <section aria-label="Opening estimate" className={styles.estimate} aria-busy={fetching || undefined}>
    <h3>Opening estimate</h3>
    {body}
    <Button size="sm" onClick={() => setDetails(true)}>Details</Button>
    {details && <Dialog isOpen title="Encounter difficulty" onClose={() => setDetails(false)}>
      <Budget encounter={encounter} userId={userId} />
    </Dialog>}
  </section>;
}
