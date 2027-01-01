import { createContext, useContext } from "react";
import type { ChangeHost } from "shared/domain/dnd5e/changeForm.js";
import type { FeatureEffect } from "shared/domain/dnd5e/featureUse.js";
import type { SpellEffect } from "shared/domain/dnd5e/spellCast.js";
import type { UseRules } from "shared/domain/dnd5e/useRules.js";
import type { RulesOwner } from "shared/domain/dnd5e/useRulesText.js";
import type { WriteValidation } from "shared/domain/writeValidation.js";
import { useActiveSheetEdit, type SheetEditControls } from "../sheetEditor/SheetEditContext.js";

/** The effect of any use. Each owner's validator refuses what belongs to the other. */
export type EditedEffect = SpellEffect & FeatureEffect;
export interface EditedRules extends UseRules {
  effect?: EditedEffect;
}

/** What the rule editors change: the cast of a spell, one use of a feature or an item, or what an action leaves. The sheet that holds it provides this. */
export interface RulesEdit {
  owner: RulesOwner;
  /** Where the changes to a number are written, if the owner alone does not say. */
  changes?: ChangeHost;
  /** Where the rules are in the draft: "cast". Their lines have ids below it. */
  id: string;
  /** Tells the editors of several uses apart: "Second Wind". */
  name?: string;
  /** It goes with another use, so those that one lands on can be its targets. */
  extra?: boolean;
  /** Takes the focus when a line is removed. */
  before: string;
  rules: EditedRules;
  /** The spell's own level, for what a higher slot adds. */
  level: number;
  /** As the record prints it. A new effect starts with that length. */
  duration: string;
  /** The owner's validator, with paths below the rules. */
  validate: (rules: EditedRules) => WriteValidation<EditedRules>;
  commit: (change: (latest: EditedRules) => EditedRules) => string | undefined;
}

export const RulesEditContext = createContext<RulesEdit | null>(null);

/** For the rule editors, with the controls of the sheet they are on. */
export function useRulesEdit(): RulesEdit & { sheet: SheetEditControls } {
  const edit = useContext(RulesEditContext), sheet = useActiveSheetEdit();
  if (!edit) throw new Error("A rule editor rendered without rules.");
  return { ...edit, sheet };
}
