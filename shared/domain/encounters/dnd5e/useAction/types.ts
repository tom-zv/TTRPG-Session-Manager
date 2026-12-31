import type { StandardCondition } from "../../../dnd5e/effects/conditionRules.js";
import type { LaterMoment } from "../../../dnd5e/spellCast.js";
import type { PcCastingPayment, PcFeatureId, PcHitDiceSpend, PcPoolId, PcSpellId, PcSpellSourceId } from "../../../../DTO/pcSheets/types.js";
import type { HeldConcentration } from "../combat/applications.js";
import type { RecipientDefenses } from "../combat/damageDefenses.js";
import type { SpendChoice } from "../combat/turnSpends.js";

/**
 * One use of a spell, a feature or a creature's action, as the table resolved it. What the spell does comes from its
 * `SpellCast` alone. The rows and totals below fill in that cast, and `added` holds whatever it does not say.
 */
export interface UseIntent {
  /** The fight this belongs to. */
  runId: string;
  actor: UseMember;
  source: UseSource;
  payment: UsePayment;
  /** What it takes of the actor's turn, as its sender chose. Absent: nothing. */
  spends?: SpendChoice;
  /** In the order they happen. One creature can have several, also in one step. */
  rows: UseRow[];
  /** One amount for every row of a step that has none of its own. */
  totals: UseTotal[];
  /**
   * What the cast's effect results leave. Null: nothing, tracked elsewhere or not at all. A result that names its own
   * part ignores `variant`. The others leave the variant given here, or the effect itself.
   */
  effect: UseEffect | null;
  /** The concentration that a new concentration cast ends, exactly as the caster was shown it. */
  replaces?: HeldConcentration;
  added: AddedResult[];
}

export interface UseMember {
  instanceId: number;
  templateId: number;
}

export type UseSource =
  /** The grant on the sheet, and the Compendium spell as it was read. Null when the sheet's copy has no such spell. */
  | { kind: "spell"; sourceId: PcSpellSourceId; entryId: PcSpellId; spell: { id: number; revision: number } | null }
  | { kind: "feature"; featureId: PcFeatureId }
  | { kind: "creatureAction"; section: string; name: string }
  /** What an active spell does at a later moment, by what its effect froze at the cast. It costs nothing. */
  | { kind: "laterStep"; applicationId: number; moment: LaterMoment };

/** `marked`: the sheet already shows it as spent. Nothing is taken, and an Undo gives nothing back. */
export type UsePayment =
  | { kind: "cast"; casting: PcCastingPayment; hitDice?: PcHitDiceSpend[]; marked?: true }
  | { kind: "pool"; poolId: PcPoolId; marked?: true }
  /** A creature's action, or a later step of a spell. */
  | { kind: "none" };

/** `landed`: a hit, a failed save, or HP at or under the limit. */
export type UseOutcome = "landed" | "critical" | "resisted";

export interface UseRow {
  /** Index in the cast's steps. */
  step: number;
  target: UseMember;
  /** Absent in a step without a test, and while nobody has answered. */
  outcome?: UseOutcome;
  /** What this row has of its own, by index in the step's results. */
  results?: UseRowResult[];
  /** Damage from something else that comes with it, such as a class feature. */
  extra?: TypedAmount[];
  /** GM only. All damage of this row after a ruling on the target's defenses. */
  finalDamage?: number;
}

export interface UseTotal {
  step: number;
  result: number;
  amount: number;
  /** For a result that lets the caster pick a type. */
  damageType?: string;
}

export interface UseRowResult {
  result: number;
  amount?: number;
  damageType?: string;
  /** The table's word over the test's: false keeps the result off this target, true applies it anyway. */
  applies?: boolean;
  /** For temporary HP: they take the place of what the target has, also when that is more. */
  replace?: true;
  /** For a result that ends something. */
  ends?: EffectPick[];
}

/** Null is damage of no particular type. */
export interface TypedAmount {
  damageType: string | null;
  amount: number;
}

/** One creature's part in an active effect. */
export interface EffectPick {
  applicationId: number;
  recipientId: number;
  revision: number;
}

export type UseEffect =
  /** `variant`: null is the effect itself, chosen over its variants. Absent also means that, or that nobody has chosen yet. */
  | { kind: "spell"; variant?: string | null }
  | { kind: "conditions"; conditions: StandardCondition[] };

export type AddedResult = { target: UseMember } & (
  /** `finalDamage` is the GM's alone, as on a row. */
  | ({ kind: "damage"; finalDamage?: number } & TypedAmount)
  | { kind: "heal"; amount: number | "full" }
  | { kind: "tempHp"; amount: number }
  | { kind: "life"; becomes: "stable" | "alive" | "dead" }
  | { kind: "effect"; effect: UseEffect }
  | ({ kind: "end" } & EffectPick)
);

/** The private request of the socket event `useAction`. The transport's own ID changes on a retry, `useId` does not. */
export interface UseActionRequest {
  useId: string;
  controllerRevision: number;
  intent: UseIntent;
  /** Required while a step with a save has rows. */
  saveDc?: number;
  /** The defenses the GM was shown, one for each target that takes damage in a step. `added` is the step after the last. */
  defenses?: UseDefense[];
  /** The GM applies this revision of a player's request. */
  proposalRevision?: number;
}

export interface UseDefense {
  step: number;
  facts: Extract<RecipientDefenses, { status: "known" }>;
}
