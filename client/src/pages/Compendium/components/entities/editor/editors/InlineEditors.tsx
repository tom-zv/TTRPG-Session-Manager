import React from "react";
import { formatSignedNumber, type AbilityKey } from "src/pages/EncounterManager/components/dnd5e/Shared/dnd5eUtils.js";
import { SpecInlineEditor } from "../../../sheetEditor/SpecInlineEditor.js";
import { getProficiencyBonusForCr } from "../model/calculations.js";
import {
  ABILITY_ORDER,
  AC_FIELD,
  CR_FIELD,
  LEGENDARY_COUNT_FIELD,
  NAME_FIELD,
  abilityScoreField,
  type EntityField,
} from "../model/fields.js";

export const NameEditor: React.FC = () => <SpecInlineEditor spec={NAME_FIELD} />;

/** A trait's or action's name, on touch and narrow screens. */
export const EntryNameEditor: React.FC<{ spec: EntityField }> = ({ spec }) => <SpecInlineEditor spec={spec} />;

export const AcEditor: React.FC = () => <SpecInlineEditor spec={AC_FIELD} />;

export const CrEditor: React.FC = () => (
  <SpecInlineEditor spec={CR_FIELD} hint={text => `PB ${formatSignedNumber(getProficiencyBonusForCr(text))}`} />
);

export const AbilityScoreEditor: React.FC<{ ability: AbilityKey }> = ({ ability }) => {
  const index = ABILITY_ORDER.indexOf(ability);
  return (
    <SpecInlineEditor
      spec={abilityScoreField(ability)}
      neighbour={direction => {
        const next = ABILITY_ORDER[index + direction];
        return next ? `abilityScores.${next}` : undefined;
      }}
    />
  );
};

export const LegendaryCountEditor: React.FC = () => <SpecInlineEditor spec={LEGENDARY_COUNT_FIELD} />;
