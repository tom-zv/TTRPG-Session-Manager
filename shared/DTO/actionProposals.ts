import type { UseIntent, UseMember, UseRolls } from "../domain/encounters/dnd5e/useAction/types.js";

export type SaveAnswers = Extract<UseRolls, { kind: "save" }>;

export interface ProposalReview {
  targets: UseMember[];
  rolls: SaveAnswers;
}

/** Each transition replaces this revision. Only GM reads include the private review. */
export interface ActionProposal {
  useId: string;
  revision: number;
  status: "pending" | "returned";
  controllerRevision: number;
  intent: UseIntent;
  dc: number;
  castLevel: number;
  note?: string;
  review?: ProposalReview;
}

export type ProposalCommand = { useId: string; revision: number } & (
  | { kind: "send"; controllerRevision: number; intent: UseIntent }
  | { kind: "return"; note: string; review: ProposalReview }
  | { kind: "withdraw" }
);

export interface ProposalList {
  proposals: ActionProposal[];
}
