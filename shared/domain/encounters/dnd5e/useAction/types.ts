import type { StandardCondition } from "../../../dnd5e/effects/conditionRules.js";
import type { LaterMoment } from "../../../dnd5e/useRules.js";
import type { ArtificerCast } from "../../../../DTO/pcSheets/artificer.js";
import type { PcCastOption, PcCastingPayment, PcFeatureId, PcHitDiceSpend, PcInventoryRowId, PcItemCastPayment, PcPoolId, PcSpellId, PcSpellSourceId } from "../../../../DTO/pcSheets/types.js";
import type { ItemRecord } from "../inventory.js";
import type { HeldConcentration } from "../combat/applications.js";
import type { RecipientDefenses } from "../combat/damageDefenses.js";
import type { SpendChoice, SpendSeen } from "../combat/turnSpends.js";

/**
 * One use of a spell, a feature, something carried or a creature's action, as the table resolved it. What the spell does comes from its
 * `UseRules` alone. The rows and totals below fill in those rules, and `added` holds whatever it does not say.
 */
export interface UseIntent {
  /** The fight this belongs to. */
  runId: string;
  actor: UseMember;
  source: UseSource;
  payment: UsePayment;
  /** The numbers that a creature's spell rests on and its stat block does not print, as the GM typed them. */
  given?: GivenNumbers;
  /** What was typed for the numbers that its effects ask for, by the words they ask with. One left out stays open. */
  typed?: Record<string, number>;
  /** What it takes of the actor's turn, as its sender chose. Absent: nothing. */
  spends?: SpendChoice;
  /** What its sender saw of a use that is limited to once per turn. Required for one. */
  limit?: SpendSeen;
  /** In the order they happen. One creature can have several, also in one step. */
  rows: UseRow[];
  /** One amount for every row of a step that has none of its own. */
  totals: UseTotal[];
  /**
   * What the effect results leave. Null: nothing, tracked elsewhere or not at all. A result that names its own
   * part ignores `variant`. The others leave the variant given here, or the effect itself.
   */
  effect: UseEffect | null;
  /** The concentration that this use ends, exactly as its user was shown it. */
  replaces?: HeldConcentration;
  added: AddedResult[];
}

/** `casterLevel` is for a cantrip, which grows with it. */
export type GivenNumbers = Partial<Record<"dc" | "attack" | "modifier" | "casterLevel", number>>;
export const GIVEN_RANGES: Record<keyof GivenNumbers, readonly [least: number, most: number]> = { dc: [0, 100], attack: [-20, 100], modifier: [-5, 30], casterLevel: [1, 30] };

export interface UseMember {
  instanceId: number;
  templateId: number;
}

export type UseSource =
  /** The grant on the sheet, and the Compendium spell as it was read. Null when the sheet's copy has no such spell. */
  | { kind: "spell"; sourceId: PcSpellSourceId; entryId: PcSpellId; with?: PcCastOption[]; spell: { id: number; revision: number } | null }
  /** `use`: the key among the uses of the catalog option behind the feature, as that option was read. */
  | { kind: "feature"; featureId: PcFeatureId; use: string; option: { id: number; revision: number };
    /** The extras chosen with it, in the order they are applied. */
    with?: UseExtra[];
    /** The spell chosen for a use that casts one (`casts`). */
    spell?: { id: number; revision: number } }
  /** `use`: the key among the uses of the carried row, and the catalog item it was linked to, as that was read. Null for an elixir its Artificer made. */
  | { kind: "item"; rowId: PcInventoryRowId; use: string; item: ItemRecord | null }
  /** A spell that a carried item casts, at the price the item asks for it. `spell`: as for a spell of the sheet. */
  | { kind: "itemSpell"; rowId: PcInventoryRowId; name: string; level?: number; payment: PcItemCastPayment; item: ItemRecord; spell: { id: number; revision: number } | null }
  /** `state`: `rowState` of the row as it was read. */
  | { kind: "creatureAction"; section: string; name: string; state: number }
  /** A spell as the stat block lists it: in which block, in which of its lists (`listedSpells`), the Compendium spell as it was read, and the
   * level that the payment casts it at. */
  | { kind: "creatureSpell"; block: string; list: string; name: string; castLevel: number; spell: { id: number; revision: number } | null }
  /** What a use does at a later moment, by what its effect froze when it was made. It costs nothing. `noticeId`: opened from the
   * notice of a save that failed again, it is for those on it. After the end of an effect `applicationId` is the notice itself. */
  | { kind: "laterStep"; applicationId: number; moment: LaterMoment; noticeId?: number };

/** An extra of a use, from the same sheet. `variant` is of its own effect, as in `UseEffect`. */
export interface UseExtra {
  featureId: PcFeatureId;
  use: string;
  option: { id: number; revision: number };
  variant?: string | null;
}

/** `marked`: the sheet already shows it as spent. Nothing is taken, and an Undo gives nothing back. */
export type UsePayment =
  /** `artificer`: the focus in hand, where the sheet's own cast asks for one. */
  | { kind: "cast"; casting: PcCastingPayment; hitDice?: PcHitDiceSpend[]; artificer?: ArtificerCast; marked?: true }
  | { kind: "pool"; poolId: PcPoolId; marked?: true }
  /** What the item asks: its own charges, one of it, or its counter. The use or the spell says which. */
  | { kind: "item"; marked?: true }
  /** A creature's action, a use without a price, or a later step. */
  | { kind: "none" };

/** `landed`: a hit, a failed save, or HP at or under the limit. */
export type UseOutcome = "landed" | "critical" | "resisted";

export type TargetMark = "heightened" | "careful";
export type RollMode = "higher" | "lower";

export interface UseRow {
  /** Chosen at casting, never a save outcome. */
  mark?: TargetMark;
  /** A GM's additional reason for Advantage or Disadvantage. Omitted for normal. */
  mode?: RollMode;
  /** Index in the cast's steps. */
  step: number;
  target: UseMember;
  /** Absent in a step without a test, and while nobody has answered. */
  outcome?: UseOutcome;
  /** Which attack of the target an effect on a weapon means, by its ID on the sheet. Absent: nobody said. */
  attack?: string;
  /** The item behind that attack, as the sheet has it linked. */
  item?: number;
  /** What this row has of its own, by index in the step's results. */
  results?: UseRowResult[];
  /** Damage from something else that comes with it, such as a class feature. */
  extra?: ExtraAmount[];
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

/**
 * `from`: the key of the reason that it comes from (`HitCount`). Typed by hand it has none.
 * `result`: the damage result of the step that it adds to. It is that damage: whoever does not get the one gets neither, a save
 * halves both together, and without a type of its own it has the type chosen there. Absent: damage beside everything else.
 */
export interface ExtraAmount extends TypedAmount { from?: string; result?: number }

/** One creature's part in an active effect. */
export interface EffectPick {
  applicationId: number;
  recipientId: number;
  revision: number;
  /** Only these end, and the rest of the effect stays. Absent: all of it. */
  conditions?: StandardCondition[];
}

export type UseEffect =
  /** `variant`: null is the effect itself, chosen over its variants. Absent also means that, or that nobody has chosen yet. */
  | { kind: "own"; variant?: string | null }
  | { kind: "conditions"; conditions: StandardCondition[] };

export type AddedResult = { target: UseMember } & (
  /** `finalDamage` is the GM's alone, as on a row. */
  | ({ kind: "damage"; finalDamage?: number } & TypedAmount)
  | { kind: "heal"; amount: number | "full" }
  | { kind: "tempHp"; amount: number }
  | { kind: "life"; becomes: "stable" | "alive" | "dead" }
  | { kind: "effect"; effect: UseEffect }
  | ({ kind: "end" } & Omit<EffectPick, "conditions">)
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
