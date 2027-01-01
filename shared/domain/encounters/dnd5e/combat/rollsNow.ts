import type { PcAbility, PcCalculatedSheet } from "shared/DTO/pcSheets/types.js";
import { exhaustionRolls, rollNumber, rollReasons, type RollCard, type RollReason } from "shared/domain/dnd5e/rollNumbers.js";
import type { HitQuestion } from "shared/domain/dnd5e/hitNumbers.js";
import { scoreModifier } from "shared/domain/dnd5e/scoreModifier.js";
import type { DnD5eEntityDetails } from "../entity.js";
import { ABILITY_KEYS } from "../playerCharacter.js";
import type { BoardChange } from "./changesNow.js";
import { creatureNumber } from "./creatureHits.js";

export interface BoardRolls {
  saves: Partial<Record<PcAbility, RollCard>>;
  death: RollCard;
  concentration?: RollCard;
  initiative?: RollCard;
  /** The creature reader also asks about particular skills. */
  reasons?: RollReason[];
}

export const characterRolls = ({ saves, initiative, concentration, death }: PcCalculatedSheet): BoardRolls => ({
  saves: Object.fromEntries(ABILITY_KEYS.flatMap(key => typeof saves[key].total === "number" ? [[key, saves[key].card]] : [])),
  ...(typeof initiative.total === "number" && { initiative: initiative.card }), death,
  ...(typeof saves.con.total === "number" && { concentration }),
});

/** Missing and printed-but-unreadable are different. An unreadable total needs a person. */
export function printedBonus(text: string | undefined, score: number | null | undefined, initiative = false) {
  if (text === undefined) return score == null || !Number.isFinite(score) ? undefined : scoreModifier(score);
  const normalized = text.trim().replace("−", "-");
  const match = (initiative ? /^([+-]?\d+)(?:\s+\(\d+\)| with advantage)?$/i : /^([+-]?\d+)$/).exec(normalized);
  return match && Number.isSafeInteger(Number(match[1])) ? Number(match[1]) : undefined;
}

export function initiativeCard(dexterity: number | null | undefined, text: string | undefined, reasons: readonly RollReason[], number?: HitQuestion["number"]) {
  const own = printedBonus(text, dexterity, true);
  return own === undefined ? undefined : rollNumber(own, { to: "initiative", ability: "dex" }, reasons, number);
}

export function creatureRolls({ saves, abilityScores, cr, printedDetails }: Pick<DnD5eEntityDetails, "saves" | "abilityScores" | "cr" | "printedDetails">,
  changes: readonly BoardChange[] = [], exhaustion = 0): BoardRolls {
  const reasons = [...rollReasons(changes), ...exhaustionRolls(exhaustion)], number = creatureNumber({ abilityScores, cr, printedDetails });
  const save = (ability: PcAbility, purpose?: "concentration") => {
    const own = printedBonus(saves?.[ability], abilityScores?.[ability]);
    return own === undefined ? undefined : rollNumber(own, { to: "save", ability, purpose }, reasons, number);
  };
  return {
    saves: Object.fromEntries(ABILITY_KEYS.map(key => [key, save(key)])), reasons,
    death: rollNumber(0, { to: "save", purpose: "death" }, reasons, number), concentration: save("con", "concentration"),
    initiative: initiativeCard(abilityScores?.dex, printedDetails?.initiative, reasons, number),
  };
}
