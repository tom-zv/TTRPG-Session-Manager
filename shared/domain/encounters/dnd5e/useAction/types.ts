import type { PcAbility, PcFeatureId, PcHitDiceSpend, PcPoolId, PcSheetCommand, PcSpellId, PcSpellSourceId, PcTiming } from "../../../../DTO/pcSheets/types.js";
import type { StandardCondition } from "../../../dnd5e/effects/conditionRules.js";
import type { DnD5eEntityState } from "../entity.js";
import type { Affiliation, TurnToken } from "../combat/rosterTypes.js";
import type { HeldConcentration } from "../combat/applications.js";
import type { DamagePortion, DamageInput } from "../combat/damageResolution.js";

/**
 * Using a spell, feature or creature action in an encounter: what is offered, what a person fills in, and what follows.
 * Client and server call the same functions. Use only the facts this seat can see. If only the GM can verify a
 * target, defer the judgment to that review. The server checks the final result against locked facts.
 */

export type UseMember = Pick<DnD5eEntityState, "instanceId" | "templateId">;

// ─── What is used ─────────────────────────────────────────────────────────────

/** The exact grant on a sheet or action of a stat block. Two copies of one spell have different references. */
export type UseSource =
  | { kind: "pcSpell"; sourceId: PcSpellSourceId; spellId: PcSpellId }
  | { kind: "pcFeature"; featureId: PcFeatureId }
  /** `section` is the action's `actionType`. */
  | { kind: "creatureAction"; section: string; name: string };

export type UseDefinitionKey =
  | "xphb/animal-friendship" | "xphb/banishment" | "xphb/charm-monster" | "xphb/charm-person" | "xphb/protection-from-poison"
  | "xphb/calm-emotions" | "xphb/command" | "xphb/compelled-duel" | "xphb/compulsion"
  | "xphb/dominate-beast" | "xphb/dominate-monster" | "xphb/dominate-person" | "xphb/mass-suggestion" | "xphb/suggestion"
  | "xphb/expeditious-retreat" | "xphb/glibness" | "xphb/see-invisibility" | "xphb/water-breathing" | "xphb/water-walk"
  | "xphb/fire-storm"
  | "xphb/blur" | "xphb/mirror-image" | "xphb/divine-favor" | "xphb/protection-from-evil-and-good" | "xphb/beacon-of-hope" | "xphb/fire-shield"
  | "xphb/alter-self" | "xphb/comprehend-languages" | "xphb/speak-with-animals" | "xphb/disguise-self" | "xphb/sanctuary"
  | "xphb/aura-of-life" | "xphb/aura-of-purity" | "xphb/circle-of-power" | "xphb/crusaders-mantle" | "xphb/holy-aura" | "xphb/pass-without-trace"
  | "xphb/crown-of-madness" | "xphb/hypnotic-pattern"
  | "xphb/enhance-ability" | "xphb/guidance" | "xphb/protection-from-energy" | "xphb/resistance" | "xphb/stoneskin" | "xphb/true-seeing"
  | "xphb/death-ward" | "xphb/freedom-of-movement" | "xphb/gaseous-form" | "xphb/greater-invisibility" | "xphb/invisibility"
  | "xphb/mage-armor" | "xphb/mind-blank"
  | "xphb/sunburst" | "xphb/synaptic-static" | "xphb/mind-spike" | "xphb/faerie-fire" | "xphb/slow" | "xphb/confusion" | "xphb/fear"
  | "xphb/flame-strike" | "xphb/ice-storm" | "xphb/meteor-swarm" | "xphb/destructive-wave"
  | "xphb/heal" | "xphb/mass-heal" | "xphb/power-word-heal" | "xphb/armor-of-agathys"
  | "xphb/power-word-fortify" | "xphb/power-word-kill" | "xphb/power-word-stun" | "xphb/steel-wind-strike" | "xphb/chromatic-orb" | "xphb/sorcerous-burst" | "xphb/witch-bolt"
  | "xphb/melfs-acid-arrow" | "xphb/vampiric-touch" | "xphb/ice-knife"
  | "xphb/false-life" | "xphb/blade-ward" | "xphb/blindness-deafness" | "xphb/blight" | "xphb/circle-of-death" | "xphb/cone-of-cold"
  | "xphb/lesser-restoration" | "xphb/spare-the-dying"
  | "xphb/arms-of-hadar" | "xphb/shatter"
  | "xphb/guiding-bolt" | "xphb/shocking-grasp"
  | "xphb/chill-touch" | "xphb/ray-of-frost" | "xphb/starry-wisp" | "xphb/thorn-whip"
  | "xphb/thunderclap" | "xphb/toll-the-dead" | "xphb/vicious-mockery" | "xphb/word-of-radiance"
  | "xphb/eldritch-blast" | "xphb/scorching-ray"
  | "xphb/acid-splash" | "xphb/bane" | "xphb/barkskin" | "xphb/bless" | "xphb/burning-hands" | "xphb/color-spray"
  | "xphb/cure-wounds" | "xphb/darkvision" | "xphb/fire-bolt" | "xphb/fireball" | "xphb/healing-word" | "xphb/hold-monster"
  | "xphb/hold-person" | "xphb/inflict-wounds" | "xphb/jump" | "xphb/lightning-bolt" | "xphb/longstrider"
  | "xphb/mass-cure-wounds" | "xphb/mass-healing-word" | "xphb/poison-spray"
  | "xphb/ray-of-sickness" | "xphb/sacred-flame" | "xphb/second-wind" | "xphb/thunderwave"
  | "xmm/printed-attack" | "xmm/carrion-crawler/paralyzing-tentacles"
  | "xphb/dissonant-whispers" | "xphb/finger-of-death" | "xphb/disintegrate" | "xphb/harm" | "xphb/befuddlement"
  | "xphb/vitriolic-sphere" | "xphb/phantasmal-killer" | "xphb/weird"
  | "xphb/arcane-vigor" | "xphb/ottos-irresistible-dance" | "xphb/flesh-to-stone"
  | "xphb/hex" | "xphb/heroism" | "xphb/blink" | "xphb/detect-magic" | "xphb/detect-evil-and-good" | "xphb/detect-poison-and-disease"
  | "xphb/telepathy"
  | "xphb/conjure-barrage" | "xphb/conjure-volley" | "xphb/fly" | "xphb/shield-of-faith" | "xphb/spider-climb" | "xphb/tongues";

export interface UseDefinitionRef {
  key: UseDefinitionKey;
  revision: number;
}

/**
 * `automated`: every consequence is worked out here. `assisted`: the parts listed stay with the table.
 * `manual`: nothing is worked out, and the reason says why.
 */
export type UseCoverage =
  | { status: "automated" }
  | { status: "assisted"; byHand: string[] }
  | { status: "manual"; reason: UseRefusal };

export type UseRefusalCode =
  /** No reviewed definition for this source and printing. */
  | "unsupported"
  /** The copy does not lead to an official record: typed, unlinked, hidden or removed. */
  | "unverified"
  /** Its text or numbers differ from the reviewed ones. */
  | "edited"
  | "ambiguous" | "missing"
  /** Something else the actor has would change the result. */
  | "modified"
  /** The slot, use or sheet command is not available for it. */
  | "resource"
  /** Changed since the draft was made. */
  | "changed"
  | "unbound" | "gmOnly" | "previewOnly";

export interface UseRefusal {
  code: UseRefusalCode;
  message: string;
}

// ─── The person's part ────────────────────────────────────────────────────────

/** `marked`: the player already took this use on the sheet, so its counter is neither checked nor changed. */
export type UsePayment = { kind: "none" } | { kind: "slot" | "pool"; poolId: PcPoolId; marked: boolean };

export type UseAttackGrade = "hit" | "miss" | "critical";
export type UseSaveMark = "pass" | "fail";

/** An attack in casting order. Its recipient is one of the distinct targets in the intent.
 * A total helps the GM judge the attack. Only the grade decides the outcome. */
export interface UseStrike {
  instanceId?: number;
  /** Final total including the penalty. Never subtract it again in review. */
  attackTotal?: number;
  /** Application in force when this attack was rolled, even for a physical miss. */
  bladeWard?: number;
  /** Only a verified invocation can change the damage roll. */
  agonizing?: boolean;
  grade?: UseAttackGrade;
  damage?: number;
  /** The Hex die on a hit, rolled apart from the attack's own damage. */
  hex?: number;
}

/** The exact cause chosen for one recipient, including the variant and the reviewed revision. */
export interface RestorationCause {
  applicationId: number;
  recipientId: number;
  revision: number;
  condition: "blinded" | "deafened" | "poisoned";
}

/** Entered results. A missing one is unanswered, never a miss, a pass or a zero. */
export type UseRolls =
  | { kind: "restore"; cause?: RestorationCause }
  | { kind: "stabilize" }
  /** Only a positive balance calls for a choice, including a tie. */
  | { kind: "tempHp"; expected: number; total?: number; choice?: "keep" | "replace" }
  /** `total` answers a rolled heal and `amounts` a divided one. A fixed or full heal takes neither.
   * `dice`: the Hit Dice picked for a heal that rolls those, and `total` is then their roll with the modifier in it. */
  | { kind: "heal"; total?: number; dice?: PcHitDiceSpend[]; amounts?: { instanceId: number; amount: number }[] }
  | { kind: "attacks"; attacks: UseStrike[] }
  | {
    kind: "attack";
    attackTotal?: number;
    bladeWard?: number;
    grade?: UseAttackGrade;
    agonizing?: boolean;
    /** As on a strike. */
    hex?: number;
    /** `rolled`: one total for each printed damage part, in order, a critical hit's doubled dice included. */
    damage?: { by: "rolled"; totals: (number | null)[] } | { by: "average" };
  }
  /** `others`: one total for each further damage type, in printed order. */
  | { kind: "save"; damage?: number; others?: (number | null)[]; agonizing?: boolean; wounded?: boolean; marks: { instanceId: number; mark: UseSaveMark }[] }
  /** `strike.instanceId` names the attacked creature, wherever it stands among the targets. `damage` is the roll that
   * everyone who fails takes, and `marks` are the saves of all targets, the attacked one's included. */
  | { kind: "attackSave"; strike: UseStrike; damage?: number; marks: { instanceId: number; mark: UseSaveMark }[] }
  /** The GM's alone. `branch` is what they were shown for the target's HP, so an answer never counts for the other one.
   * `damage` answers a branch that deals some. */
  | { kind: "threshold"; branch?: UseBranchKey; damage?: number }
  /** Nothing to roll or mark. Every target takes the lasting effect. */
  | { kind: "buff" };

/** Which side of its limit a target's current HP are on. Exactly the limit is `atMost`. */
export type UseBranchKey = "atMost" | "above";

export type UseDamageChoice = "radiant" | "necrotic";

/** One action as a draft holds it and a request carries it. The use's own ID belongs to the request. */
export interface UseIntent {
  version: 1;
  definition: UseDefinitionRef;
  source: UseSource;
  /** From the bound use. The same source with other text or numbers no longer matches. */
  fingerprint: string;
  actor: UseMember;
  payment: UsePayment;
  /** The caster's choice for every failed save in this Blindness/Deafness cast. */
  impairment?: "blinded" | "deafened";
  /** The caster's choice for the second damage roll of Destructive Wave. */
  damageType?: UseDamageChoice;
  /** A key from the definition's `choice`, one for the whole cast. */
  choice?: string;
  /** The turn it is used on. Another turn needs a fresh look. */
  turn: TurnToken;
  /** In the order chosen. Empty for a use on oneself is filled in. */
  targets: UseMember[];
  rolls: UseRolls;
  /**
   * What the actor stops concentrating on for this use, exactly as `UseBoard.held` gave it when the person agreed. Only for
   * a use that takes concentration while something is held. Left out otherwise.
   */
  replaces?: HeldConcentration;
}

// ─── What it was bound to ─────────────────────────────────────────────────────

export interface UseRoll {
  /** `2d8+3`, or a flat amount. */
  text: string;
  min: number;
  max: number;
  /** Dice that add another of themselves on their highest face, at most `extra` more. `max` already counts them. */
  burst?: { dice: string; extra: number };
}

export interface UseDamagePart {
  damageType: string;
  roll: UseRoll;
  critical: UseRoll;
  /** The printed average, for an ordinary hit only. */
  average?: number;
}

/** The one lasting application a use can leave. The preset's rules decide how it goes on and ends. */
export interface UseLasting {
  /** Import key of the core preset. */
  preset: string;
  conditions: StandardCondition[];
  concentration: boolean;
  /** The preset's variant, from the caster's choice or the slot used. */
  variantKey?: string;
  /** Replaces the preset's reminders where they do not say what this cast does. */
  reminder?: string;
  /** The effect stays on a target immune to every one of its conditions, which it does without. */
  keepsImmune?: true;
  /** A missed attack leaves it too, as concentration that starts with the cast. */
  evenOnMiss?: true;
  /** It sits on the caster, whoever the attack was made against. */
  onCaster?: true;
}

/** What the caster picks at cast and the lasting application records. */
export interface UseChoice {
  label: string;
  options: readonly { key: string; label: string }[];
  /** Words the application's reminder. Without it the key names a variant of the preset. */
  reminder?: (label: string) => string;
}

export interface UseAttacks {
  /** `each`: one attack for every chosen target, at most `count`, and no target twice. */
  kind: "attacks"; count: number; unit: "Ray" | "Beam" | "Strike" | "Attack"; bonus: number; damage: UseDamagePart; lasting?: never;
  each?: true; melee?: boolean;
  agonizing?: { modifier: number; roll: UseRoll; critical: UseRoll };
}

export interface UseSave {
  kind: "save"; ability: PcAbility; dc: number; agonizing?: number;
  /** Each type in `others` has its own roll, share and defenses. `choice`: the caster names the last one. */
  damage?: { damageType: string; roll: UseRoll; woundedRoll?: UseRoll; others?: { damageType: string; roll: UseRoll }[]; choice?: boolean; onPass: "half" | "zero" };
  lasting?: UseLasting;
  /** What a success leaves instead. Only a use with one target has it, so a cast still leaves one application at most. */
  lastingOnPass?: UseLasting;
}

/** What becomes of a target on one side of the limit. `dies`: it drops to 0 HP and is dead, without damage. */
export type UseBranch =
  | { does: "dies" }
  | { does: "damage"; damageType: string; roll: UseRoll }
  | { does: "lasting"; lasting: UseLasting };

/** The caster's own Hit Dice, 1 to `most` of them. `left`: how many each pool can give, all of it for a use already marked. */
export interface UseHitDice {
  by: "hitDice"; most: number; modifier: number;
  pools: { poolId: PcPoolId; label: string; die: number; left: number }[];
}

export type UseResolution =
  | { kind: "restore"; lasting?: never }
  | { kind: "stabilize"; range: number; lasting?: never }
  | { kind: "tempHp"; roll: UseRoll; lasting?: UseLasting }
  | ({ kind: "heal"; lasting?: never } & (
    | { by: "roll"; roll: UseRoll }
    | { by: "fixed"; amount: number }
    /** All its Hit Points. Only the server, on the locked board, says how many that is. */
    | { by: "full" }
    /** Up to `total`, divided among the targets. `temporary`: temporary HP, which a target with as many keeps its own of. */
    | { by: "pool"; total: number; temporary?: true }
    | UseHitDice
  ))
  | UseAttacks
  /** `chosen`: the caster names the damage type with `UseIntent.choice`. The parts have none until then.
   * `onMiss`: a miss rolls the ordinary damage too and deals this share of it. `drains`: see `drainedHealing`. */
  | { kind: "attack"; melee?: boolean; agonizing?: number; chosen?: true; onMiss?: "half"; drains?: true; bonus: number; damage: UseDamagePart[]; lasting?: UseLasting }
  | UseSave
  /** One attack against one of the targets, then a save by all of them, that one included. The attack is settled whole first. */
  | { kind: "attackSave"; attack: UseAttacks; save: UseSave; lasting?: never }
  /** The target's current HP decide, without an attack or a first save. Temporary HP do not count.
   * `repeats`: the save that a lasting branch asks for later. */
  | { kind: "threshold"; limit: number; atMost: UseBranch; above: UseBranch; repeats?: UseSave; lasting?: never }
  | { kind: "buff"; lasting: UseLasting };

/** What only the table can see. Shown, never asked back. */
export type UseTableFact = "touch" | "range" | "sight" | "area" | "humanoid" | "beast";

export interface UseTargeting {
  /** `other`: a creature that is not the one using it. */
  who: "self" | "creature" | "other" | "humanoid" | "beast";
  /** Null where the area decides. */
  max: number | null;
  facts: UseTableFact[];
}

type PoolCommand = Extract<PcSheetCommand, { kind: "spendPool" | "restorePool" | "correctPool" }>;
export type UseSheetCommand = Extract<PcSheetCommand, { kind: "cast" }> | (PoolCommand & { kind: "spendPool" });

/** What the use does to the actor's own sheet. */
export type UseSheetChange =
  | { kind: "none" }
  | { kind: "command"; command: UseSheetCommand }
  /** Taken before. Run no command, and leave the counter alone on Undo. */
  | { kind: "alreadyMarked"; poolId: PcPoolId };

export interface BoundUse {
  definition: UseDefinitionRef;
  source: UseSource;
  fingerprint: string;
  name: string;
  coverage: UseCoverage;
  /** False while a definition only previews. */
  applies: boolean;
  /** `sheet`: read from the sheet alone, good for a draft. `record`: checked against the current record. */
  checkedBy: "sheet" | "record";
  actorTemplateId: number;
  timing: Extract<PcTiming, "action" | "bonus action">;
  castLevel?: number;
  targeting: UseTargeting;
  resolution: UseResolution;
  payment: UsePayment;
  sheet: UseSheetChange;
}

export type UseBinding = { ok: true; use: BoundUse } | { ok: false; refusal: UseRefusal };

// ─── What is offered ──────────────────────────────────────────────────────────

export interface UsePaymentOption {
  payment: Exclude<UsePayment, { kind: "none" }>;
  label: string;
  castLevel?: number;
  current: number;
  capacity: number;
  /** Whether it can be taken now. A spent one can still be chosen as already marked. */
  available: boolean;
}

export interface UseEntry {
  /** The Play key on a sheet. On a stat block, unique within it. */
  key: string;
  name: string;
  source: UseSource;
  timing: PcTiming;
  coverage: UseCoverage;
  applies: boolean;
  definition?: UseDefinitionRef;
  fingerprint?: string;
  /** Every payment the sheet's rules allow. Empty when the use takes none, or is manual. */
  payments: UsePaymentOption[];
}

// ─── The board as the viewer may read it ──────────────────────────────────────

/** Give only what this seat may read. A creature it cannot see is left out. */
export interface UseParticipant extends UseMember, Pick<DnD5eEntityState, "inGrave"> {
  inReserve?: boolean;
  affiliation?: Affiliation;
  /** Read for the GM's seat only. */
  creatureType?: string;
  /** The actor's own Hex adds damage to each hit. Both seats know it. */
  hexed?: boolean;
  /** That Hex is what the actor concentrates on, so a cast that takes the concentration ends it before the hit. */
  hexHeld?: boolean;
  /** GM only. A spell hit on this recipient may need extra damage. */
  hitRider?: string;
  /** Only a verified self-cast can adjust the attack. */
  bladeWard?: number | "pending" | "edited" | "ruling";
  /** GM only. Another casting could still be running, even with a different choice. */
  hasBlindnessDeafness?: boolean;
  /** GM only. Petrification also changes incoming damage. */
  petrified?: boolean;
  /** GM only. Compare current and maximum HP, ignoring temporary HP. */
  wounded?: boolean;
  /** GM only. What a use that goes by current HP reads of a target. `hp` leaves out temporary HP. */
  standing?: { hp: number; deathSaves: boolean; deathWard: boolean };
  /** Absent when only the GM can judge the target. */
  canStabilize?: boolean;
  /** Only for an unambiguous public effect. */
  restoration?: RestorationCause;
}

export interface UseActor extends UseParticipant, Pick<DnD5eEntityState, "currentHp" | "tempHp"> {
  mocked?: boolean;
  conditions: readonly { name: string }[];
}

export interface UseBoard {
  seat: "gm" | "player";
  /** Null outside a running fight. */
  turn: TurnToken | null;
  actor: UseActor;
  /** Whether the current turn is the actor's. */
  ownTurn: boolean;
  /** Everyone who could be chosen, the actor included. */
  participants: readonly UseParticipant[];
  /** What the actor concentrates on now. Left out reads as nothing. */
  held?: HeldConcentration;
}

// ─── What follows ─────────────────────────────────────────────────────────────

export type UseIssueCode =
  | "notRunning" | "turnChanged" | "notOwnTurn" | "actorUnavailable"
  | "noTarget" | "tooManyTargets" | "repeatedTarget" | "targetUnavailable" | "targetKind"
  /** Agreement to end what the actor concentrates on is missing, or is about something else. */
  | "concentration"
  | "answer" | "range" | "unanswered";

export interface UseIssue {
  code: UseIssueCode;
  message: string;
  instanceId?: number;
  /** For `range`: the damage part, when there are several. */
  part?: number;
}

type RolledShare = Extract<DamageInput, { mode: "rolled" }>["share"];

/** One target's part, before its own HP, defenses and immunities. */
export type UseOutcome = UseMember & {
  /** Zero-based index for a spell with independent attacks. Beside a save, it tells the attack from the target's save. */
  strike?: number;
  result?: UseAttackGrade | UseSaveMark;
  effect:
    | { kind: "none" }
    | { kind: "restore"; cause: RestorationCause }
    | { kind: "stabilize" }
    /** To 0 HP and dead, whatever its defenses. */
    | { kind: "dies" }
    /** The resulting balance, never an amount to add. */
    | { kind: "tempHp"; amount: number; choice: "keep" | "replace" }
    | { kind: "heal"; amount: number | "full" }
    /** Temporary HP offered. Only the server, on the locked row, says whether the target keeps its own. */
    | { kind: "grant"; amount: number }
    /** Whole portions with the share to take of each, as the damage review reads them. `drained`: the spell's own part,
     * without a Hex die, when it heals its caster. */
    | { kind: "damage"; portions: DamagePortion[]; share: RolledShare; drained?: DamagePortion[] };
  /** Whether the lasting application is due. Independent of the damage it takes. */
  affected: boolean;
};

export interface UsePreview {
  /** `incomplete`: only answers are missing. `blocked`: something entered or chosen is not allowed. */
  status: "ready" | "incomplete" | "blocked";
  issues: UseIssue[];
  /** Who applies it. A GM applies everything directly. */
  route: "direct" | "gm";
  use: BoundUse;
  /** Set for each target whose answers are in. */
  outcomes: UseOutcome[];
  /** Null when it leaves none, or nobody is affected. */
  lasting: (UseLasting & { recipients: UseMember[] }) | null;
  /** The intent in one form: the actor filled in for a self use, marks in target order, unused answers left out. */
  intent: UseIntent;
}

export type UseReview = { ok: true; preview: UsePreview } | { ok: false; refusal: UseRefusal };
