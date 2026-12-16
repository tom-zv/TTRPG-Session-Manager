import type { PcCatalogDice } from "shared/DTO/pcCatalog/types.js";
import { PC_CATALOG_LIMITS } from "shared/DTO/pcCatalog/validation.js";
import { PC_HIT_DICE } from "shared/domain/encounters/dnd5e/pcClassRules.js";
import { pcDiceLabel } from "shared/domain/encounters/dnd5e/pcFeatureDice.js";
import { Group } from "./EditorParts.js";
import type { CellCodec } from "./model/progressionTable.js";
import { ProgressionTableInput } from "./ProgressionTableInput.js";
import styles from "./OptionEditor.module.css";

const diceCell: CellCodec<PcCatalogDice | null> = {
  empty: null,
  format: die => die ? pcDiceLabel(die) : "",
  expected: `dice such as 2d6 (1–${PC_CATALOG_LIMITS.diceCount} dice, faces ${PC_HIT_DICE.join(", ")})`,
  parse: text => {
    const match = /^(\d{1,2})d(\d{1,2})$/i.exec(text);
    if (!match) return undefined;
    const count = Number(match[1]);
    const faces = PC_HIT_DICE.find(value => value === Number(match[2]));
    return faces && count >= 1 && count <= PC_CATALOG_LIMITS.diceCount ? { count, faces } : undefined;
  },
};

// A dense scale starts at one even when the feature is awarded later. Backfill from the
// first die, then carry the last die forward across blank cells in a pasted column.
function fillDice(table: (PcCatalogDice | null)[] | undefined) {
  const first = table?.find(die => die !== null);
  if (!first) return undefined;
  let current = first;
  return table?.map(die => {
    if (die) current = die;
    return current;
  });
}

export function FeatureDiceFields() {
  return (
    <Group legend="Feature dice">
      <span className={styles.hint}>Enter dice such as 1d6. The first entry fills earlier levels. Later levels keep the last value.</span>
      <ProgressionTableInput
        id="featureDice"
        label="Dice by class level"
        codec={diceCell}
        lens={{
          get: draft => ({ table: draft.featureDice }),
          set: ({ table }) => ({ featureDice: fillDice(table) }),
        }}
      />
    </Group>
  );
}
