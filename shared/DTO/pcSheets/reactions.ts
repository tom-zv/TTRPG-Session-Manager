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
