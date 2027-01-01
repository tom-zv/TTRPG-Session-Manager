import type { UseIntent } from "../domain/encounters/dnd5e/useAction/types.js";

/** The part of a request that the GM may answer differently. */
export type UseAnswers = Pick<UseIntent, "rows" | "totals" | "effect" | "added" | "typed">;

/** Each transition replaces this revision. Only GM reads include the private review. */
export interface ActionProposal {
  useId: string;
  revision: number;
  status: "pending" | "returned";
  controllerRevision: number;
  /** As the player sent it. The GM's own answers never enter it. */
  intent: UseIntent;
  name: string;
  /** Only where a step asks for a save. */
  dc?: number;
  /** Zero for a cantrip. */
  castLevel: number;
  /** The turn it was sent in and who took it, with the start of the sender's own last one. Absent while nobody was acting. */
  turn?: { id: number; memberIds: number[]; start: number };
  /** What the GM wrote to the player when returning it. */
  note?: string;
  review?: UseAnswers;
  /** For the GM. The Armor Class of whoever an attack was aimed at, when it was sent. */
  seenAc?: Record<number, number>;
}

export type ProposalCommand = { useId: string; revision: number } & (
  | { kind: "send"; controllerRevision: number; intent: UseIntent;
    /** The turn its sender saw, and when their own last one began. */
    turn: { id: number; start: number } | null }
  | { kind: "return"; note: string; review: UseAnswers }
  | { kind: "withdraw" }
);

export interface ProposalList {
  proposals: ActionProposal[];
}
