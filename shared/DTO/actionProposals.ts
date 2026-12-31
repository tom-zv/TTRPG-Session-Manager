import type { UseIntent } from "../domain/encounters/dnd5e/useAction/types.js";

/** The part of a request that the GM may answer differently. */
export type UseAnswers = Pick<UseIntent, "rows" | "totals" | "effect" | "added">;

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
  /** What the GM wrote to the player when returning it. */
  note?: string;
  review?: UseAnswers;
}

export type ProposalCommand = { useId: string; revision: number } & (
  | { kind: "send"; controllerRevision: number; intent: UseIntent }
  | { kind: "return"; note: string; review: UseAnswers }
  | { kind: "withdraw" }
);

export interface ProposalList {
  proposals: ActionProposal[];
}
