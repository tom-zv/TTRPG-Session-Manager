import type { SpendSeen, TurnKind } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import type { ArtificerCast } from "./artificer.js";
import type { PcCastingPayment, PcPoolId, PcRevisions, PcSpellRecall } from "./types.js";

/** What pays for a named reaction: a cast's payment, or the counter linked to a feature. */
export type ReactionPayment = PcCastingPayment | { kind: "pool"; poolId: PcPoolId };

/** One press of a named reaction on a live sheet, with what the user saw when pressing. The board version comes with the request. */
export interface ReactionRequest {
  /** The Play entry's key. The server resolves its timing, name and cost from the sheet. */
  key: string;
  /** Absent when nothing pays: a feature without a counter. */
  payment?: ReactionPayment;
  /** Private spell focus picked on the sheet. Never echoed to the table. */
  artificer?: ArtificerCast;
  /** Use it although the reaction is spent. Holds for this one use. */
  override: boolean;
  expected: Pick<PcRevisions, "build" | "play"> & { reaction: SpendSeen; inventory?: number };
}

/** What a use took, in words everyone who sees the combatant may read. Never an ID or a balance. A free use is no more than that. */
export type ReactionCost = { kind: "slot" | "pool"; label: string; amount: number } | { kind: "freeUse"; amount: number };

/** A named use as the table reads it. The name is the one the reaction had then. */
export interface ReactionUse {
  name: string;
  spell: boolean;
  costs: ReactionCost[];
  /** What a trade gave for that. */
  gained?: ReactionCost[];
  /** What a cast from the sheet took of the turn instead, or that it took nothing. Absent: the reaction. */
  took?: TurnKind | null;
  /** Public die result only. Local spell IDs and payment revisions stay on the sheet. */
  spellRecall?: Pick<PcSpellRecall, "roll" | "slotLevel" | "retained">;
  /** The reaction was spent already. */
  override?: true;
}

/** One named reaction of a character, without anything that can run out: what is left belongs to an open sheet. */
export interface PcReaction {
  /** The Play entry's key. Two sources of one spell are two reactions with the same name. */
  key: string;
  name: string;
  /** Whether the player's own Play tab shows it. */
  shown: boolean;
  /** What it always costs, such as "Level 1 slot". */
  costs: string[];
}

/**
 * GET /api/:system/encounters/:id/reactions?campaignId=
 * The characters of the fight whose sheet the viewer may read, by template ID, each with its reactions
 * in Play's order. A character the viewer may not read is absent, so nothing tells that it was left out.
 */
export interface EncounterReactions {
  characters: { entityId: number; reactions: PcReaction[] }[];
}
