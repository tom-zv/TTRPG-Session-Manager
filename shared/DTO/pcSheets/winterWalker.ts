import type { TempHpChoice } from "./artificer.js";
import type { PcPoolId, PcSpellId, PcSpellSourceId } from "./types.js";

/** What a held, printed Winter Walker adds to casting Hunter's Mark. Resolved before catalog links are hidden. */
export interface WinterWalker {
  /** The level in the class that holds the subclass. */
  level: number;
  /** The copies of an official Hunter's Mark, from any source. */
  marks: { sourceId: PcSpellSourceId; spellId: PcSpellId }[];
  /** The one use of Frozen Haunt. Once it is spent, a level 4+ slot pays for the form. */
  haunt?: PcPoolId;
}

/** Decided with the cast itself. A move of the mark never carries it. */
export interface WinterCasting {
  /** The d10 of Hunter's Rime. */
  roll: number;
  /** Required exactly while the character has temporary HP. `over`: the amount the player saw when they answered. */
  tempHp?: { choice: TempHpChoice; over: number };
  /** What pays for adopting Frozen Haunt, apart from the cast's own payment. */
  haunt?: PcPoolId;
}
