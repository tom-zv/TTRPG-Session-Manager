import { useContext, useEffect, useMemo, useState } from "react";
import type { PcBuild } from "shared/DTO/pcSheets/types.js";
import { classCasting } from "shared/domain/encounters/dnd5e/pcClassRules.js";
import { pcTotalLevel } from "shared/domain/encounters/dnd5e/pcLevels.js";
import { isPcBookChoice } from "shared/domain/encounters/dnd5e/pcSpellGrants.js";
import { usePcSheetAdapter } from "../adapter.js";
import { usePcCatalogAdapter } from "../catalogAdapter.js";
import { acquireItemId } from "../features/acquireDraft.js";
import { StopSpellPicksContext, type StopSpellPicks } from "../features/choosers/ChoiceChooser.js";
import { initialLevelUp, LevelUpBody, type LevelUpState } from "../host/LevelUpBody.js";
import { StopFootnoteContext } from "./BuildShell.js";
import { classSpellAdditions } from "./classSpells.js";
import { ClassPicks, StopPicksContext } from "./heldPicks.js";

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
 * answers to a subclass's book choice. Each chooser leaves out the other's. Only the answers Confirm would send count (09-R1):
 * the ordinary picks of the class that takes the level, and the book answers of that class's subclass. Drafts kept for a class
 * or subclass the player switched away from stay in the state, unreserved, until the player switches back.
 */
function useStopSpellPicks(state: LevelUpState, build: PcBuild): StopSpellPicks {
  const catalog = usePcCatalogAdapter();
  const classId = state.newClass?.id ?? state.classId;
  const subclassId = state.newClass ? undefined : state.subclass?.catalogId ?? build.classes.find(entry => entry.id === classId)?.subclass?.catalogId;
  // A book choice is a subclass's own, so it is answered on the requested subclass node, never a nested one.
  const subclassItem = classId !== undefined && subclassId !== undefined ? acquireItemId({ optionId: subclassId, classId }) : undefined;
  const ids = useMemo(() => subclassId === undefined ? [] : [subclassId], [subclassId]);
  const options = catalog?.useDetails(ids).options;
  return useMemo(() => {
    const option = subclassId === undefined ? undefined : options?.get(subclassId);
    const drafts = subclassItem === undefined ? {} : state.answers.choices[subclassItem] ?? {};
    const picks = classId === undefined ? undefined : state.spells?.[classId];
    const entry = build.classes.find(candidate => candidate.id === classId);
    return {
      ...(entry && classCasting(entry).book ? { bookOf: entry.id } : {}),
      ordinary: picks ? classSpellAdditions(picks).flatMap(pick => pick.spellId ?? []) : [],
      free: Object.entries(drafts).flatMap(([key, draft]) => isPcBookChoice(option?.choices.find(choice => choice.key === key))
        ? draft.picks.flatMap(pick => pick.spellId ?? []) : []),
    };
  }, [state.spells, state.answers.choices, options, build.classes, classId, subclassId, subclassItem]);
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
export function LevelStop({ level, blocked, onPendingChange, earlierOrigin, onOrigin }: LevelStopProps) {
  const { sheet, latest } = usePcSheetAdapter();
  const entityId = sheet.entity.templateId;
  // The level the answers started from stays with them, so a save whose answer was lost is caught.
  const [state, setState] = useState(() => keptAnswers(entityId, sheet.build) ?? initialLevelUp(sheet.build, sheet.entity.hp));
  const [startWithClassPicker] = useState(() => justCreated.has(entityId) && sheet.build.classes.length === 0);
  useEffect(() => {
    justCreated.delete(entityId);
  }, [entityId]);
  const spellPicks = useStopSpellPicks(state, sheet.build);
  const footnote = useContext(StopFootnoteContext);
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
      {/* The answers outlive the view (levelAnswers), so this stop can be left for an earlier one and come back to. */}
      <StopPicksContext.Provider value={{ level, classId: state.newClass?.id ?? state.classId }}>
        <StopFootnoteContext.Provider value={<><ClassPicks />{footnote}</>}>
          <LevelUpBody earlierOrigin={earlierOrigin} onOrigin={onOrigin} state={state} onState={update} onDone={drop} onCancel={drop} blocked={blocked} onPendingChange={onPendingChange} startWithClassPicker={startWithClassPicker} />
        </StopFootnoteContext.Provider>
      </StopPicksContext.Provider>
    </StopSpellPicksContext.Provider>
  );
}
