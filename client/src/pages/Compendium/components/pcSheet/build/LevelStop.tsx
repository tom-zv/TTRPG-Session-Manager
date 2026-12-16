import { useEffect, useMemo, useState } from "react";
import type { PcBuild } from "shared/DTO/pcSheets/types.js";
import { pcTotalLevel } from "shared/domain/encounters/dnd5e/pcLevels.js";
import { isPcBookChoice } from "shared/domain/encounters/dnd5e/pcSpellGrants.js";
import { usePcSheetAdapter } from "../adapter.js";
import { usePcCatalogAdapter } from "../catalogAdapter.js";
import { StopSpellPicksContext, type StopSpellPicks } from "../features/choosers/ChoiceChooser.js";
import { initialLevelUp, LevelUpBody, type LevelUpState } from "../host/LevelUpBody.js";
import { classSpellAdditions } from "./classSpells.js";

/**
 * A Level stop's answers while it is open, by entity id (design §4.1). They outlive the view, so closing
 * Build or following a link keeps them without a leave question. Confirm and Clear answers drop them, and
 * so does a build whose level moved since they were given.
 */
const levelAnswers = new Map<number, LevelUpState>();

function keptAnswers(entityId: number, build: PcBuild): LevelUpState | null {
  const kept = levelAnswers.get(entityId);
  // The total, not characterLevelOf: that says 1 both before and after a first level.
  if (kept && kept.startLevel === pcTotalLevel(build)) return kept;
  levelAnswers.delete(entityId);
  return null;
}

/**
 * The spells the stop's answers take (design §6): the class's ordinary picks, and a school's free book picks, which are the
 * answers to a subclass's book choice. Each chooser leaves out the other's.
 */
function useStopSpellPicks(state: LevelUpState): StopSpellPicks {
  const catalog = usePcCatalogAdapter();
  // A book choice is a subclass's own, so it is answered on a requested node, never a nested one.
  const ids = useMemo(() => [...new Set(Object.keys(state.answers.choices).flatMap(id => id.includes(">") ? [] : [Number(id.split("@")[0])]))], [state.answers.choices]);
  const options = catalog?.useDetails(ids).options;
  return useMemo(() => ({
    ordinary: Object.values(state.spells ?? {}).flatMap(picks => picks ? classSpellAdditions(picks).flatMap(pick => pick.spellId ?? []) : []),
    free: Object.entries(state.answers.choices).flatMap(([id, drafts]) => {
      const option = id.includes(">") ? undefined : options?.get(Number(id.split("@")[0]));
      return Object.entries(drafts).flatMap(([key, draft]) => isPcBookChoice(option?.choices.find(choice => choice.key === key))
        ? draft.picks.flatMap(pick => pick.spellId ?? []) : []);
    }),
  }), [state.spells, state.answers.choices, options]);
}

/**
 * Characters just created by name: their first Level stop opens once on the class picker (J1 step 2).
 * Opening Build on a character without a class later (a GM's legacy character, or after leaving the
 * picker) shows the stop with "Choose a class…" instead, so Details and Origin stay reachable.
 */
const justCreated = new Set<number>();
export function openOnClassPicker(entityId: number) {
  justCreated.add(entityId);
}

type LevelStopProps = {
  /** The level the stop takes; its form is named after it. */
  level: number;
  earlierOrigin: string[];
  onOrigin: () => void;
  /** Why Confirm waits (Details holds unsaved changes). */
  blocked?: string;
  onPendingChange?: (pending: boolean) => void;
};

/**
 * The open Level stop: the level-up decisions, confirmed with one build save that records the level. On a
 * build without a class it is Level 1 (creation, design §9): the class first, and the maximum set, not added.
 */
export function LevelStop({ blocked, onPendingChange, earlierOrigin, onOrigin }: LevelStopProps) {
  const { sheet, latest } = usePcSheetAdapter();
  const entityId = sheet.entity.templateId;
  // The level the answers started from stays with them, so a save whose answer was lost is caught.
  const [state, setState] = useState(() => keptAnswers(entityId, sheet.build) ?? initialLevelUp(sheet.build, sheet.entity.hp));
  const [startWithClassPicker] = useState(() => justCreated.has(entityId) && sheet.build.classes.length === 0);
  useEffect(() => {
    justCreated.delete(entityId);
  }, [entityId]);
  const spellPicks = useStopSpellPicks(state);
  const update = (next: LevelUpState) => {
    levelAnswers.set(entityId, next);
    setState(next);
  };
  // After a Confirm the newest sheet may not be rendered yet: start the next stop from it.
  const drop = () => {
    levelAnswers.delete(entityId);
    const current = latest?.() ?? sheet;
    setState(initialLevelUp(current.build, current.entity.hp));
  };
  return (
    <StopSpellPicksContext.Provider value={spellPicks}>
      <LevelUpBody earlierOrigin={earlierOrigin} onOrigin={onOrigin} state={state} onState={update} onDone={drop} onCancel={drop} blocked={blocked} onPendingChange={onPendingChange} startWithClassPicker={startWithClassPicker} />
    </StopSpellPicksContext.Provider>
  );
}
