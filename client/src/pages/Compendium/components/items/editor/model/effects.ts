import {
  ITEM_EFFECT_REQUIREMENTS,
  validateItemInput,
  type ItemEffect,
  type ItemEffectKind,
  type ItemSpellTiming,
  type ItemEffectRequirement,
} from "shared/domain/dnd5e/item.js";
import { MOVEMENTS, isSpeedChange, type SpeedChange, DEFENSE_MODES, isArmorChange, isRollChange, type RollChange, isHitChange, isHitPointChange, isSpellAttackBonus, spellAttackBonus, type HitChange, type ArmorAdd, type ArmorBase, type ArmorChange, type HolderAmount } from "shared/domain/dnd5e/statChange.js";
import type { WriteIssue } from "shared/domain/writeValidation.js";
import { itemVocabulary } from "../../../../api/query/libraryVocabulary.js";
import { EFFECT_REQUIREMENT_TEXT } from "../../itemFormat.js";
import { draftToInput, type ItemDraft } from "./itemDraft.js";

// One item effect as its editor holds it: text for every value, whatever the kind, so switching the
// kind keeps what was typed. `formToEffect` builds the effect the shared validator checks.

/** The form asks for the stat first, then for what happens to it. */
export type EffectFormKind = Exclude<ItemEffectKind, ArmorChange["kind"] | SpeedChange["kind"]> | "speed" | "armorClass" | "attack" | "spellAttack" | "saves" | "abilityChecks" | "initiative" | "spellDc" | "hitPoints";

export type EffectForm = {
  kind: EffectFormKind;
  keptSpeed?: SpeedChange;
  /** Armor Class: add, base or atLeast; ability score: set or bonus; defense: resist and the others; speed: the movement. */
  mode: string;
  value: string;
  dexCap: string;
  /** Armor Class: the number of its bearer that a bonus is, blank for the typed one. */
  of: HolderAmount["of"] | "";
  /** Armor Class: what must be worn. */
  needs: NonNullable<ArmorAdd["needs"]> | "";
  /** Armor Class, attack and damage: what only the table can judge. */
  when: string;
  /** Armor Class: the rest of the row. Not edited here, only kept; the effect's words show it. */
  kept?: { amount?: ArmorAdd["amount"]; abilities?: ArmorBase["abilities"]; group?: ArmorAdd["group"] };
  /** Who it works for. Not edited here, only kept; the effect's words show it. */
  wielder?: ItemEffect["wielder"];
  /** A number or dice, each a row of its own. */
  attackBonus: string;
  damageBonus: string;
  damageType: string;
  /** An attack or damage row as it was. What the form does not show is kept from it. */
  keptHit?: HitChange;
  keptRoll?: RollChange;
  bonus: string;
  /** Hit Point maximum: as much as the character's level, until a number is typed. */
  byLevel?: boolean;
  ability: string;
  max: string;
  spellName: string;
  spellSource: string;
  spellId?: number;
  level: string;
  /** The item's own numbers for the spell, and what it changes about it. */
  saveDc: string;
  spellAttack: string;
  timing: "" | ItemSpellTiming;
  noConcentration: boolean;
  note: string;
  cost: "charges" | "perRest" | "atWill";
  costAmount: string;
  costUses: string;
  costRest: "short" | "long" | "dawn";
  /** Blank: the item's default (attuned for an item that requires attunement, else equipped). */
  requires: ItemEffectRequirement | "";
};

const EFFECT_KIND_LABELS: Record<EffectFormKind, string> = {
  armorClass: "Armor Class",
  attack: "Attack and damage",
  saves: "Saving throws",
  initiative: "Initiative",
  abilityChecks: "Ability checks",
  hitPoints: "Hit Point maximum",
  spellAttack: "Spell attack",
  spellDc: "Spell save DC",
  abilityScore: "Ability score",
  defense: "Resistance or immunity",
  speed: "Speed",
  spell: "Spell",
};

export const EFFECT_KIND_OPTIONS = (Object.keys(EFFECT_KIND_LABELS) as EffectFormKind[]).map(kind => ({ value: kind, label: EFFECT_KIND_LABELS[kind] }));

const DEFENSE_MODE_LABELS: Record<typeof DEFENSE_MODES[number], string> = {
  resist: "Resistance",
  immune: "Immunity",
  vulnerable: "Vulnerability",
  conditionImmune: "Condition immunity",
};

export const REQUIREMENT_OPTIONS = ITEM_EFFECT_REQUIREMENTS.map(value => ({ value, label: EFFECT_REQUIREMENT_TEXT[value] }));

/** The modes each kind offers; the first is the default. */
export const EFFECT_MODES: Partial<Record<EffectFormKind, readonly { value: string; label: string }[]>> = {
  armorClass: [{ value: "add", label: "bonus" }, { value: "base", label: "base (armor)" }, { value: "atLeast", label: "at least" }],
  abilityScore: [{ value: "bonus", label: "bonus" }, { value: "set", label: "set to" }],
  defense: DEFENSE_MODES.map(mode => ({ value: mode, label: DEFENSE_MODE_LABELS[mode] })),
};

export const SPEED_MODES = MOVEMENTS;

export const blankEffectForm = (kind: EffectFormKind = "armorClass"): EffectForm => ({
  kind,
  mode: EFFECT_MODES[kind]?.[0]?.value ?? (kind === "speed" ? "fly" : ""),
  value: "",
  dexCap: "",
  of: "",
  needs: "",
  when: "",
  attackBonus: "",
  damageBonus: "",
  damageType: "",
  bonus: "",
  ability: "str",
  max: "",
  spellName: "",
  spellSource: "",
  level: "",
  saveDc: "",
  spellAttack: "",
  timing: "",
  noConcentration: false,
  note: "",
  cost: "charges",
  costAmount: "1",
  costUses: "1",
  costRest: "long",
  requires: "",
});

/** A changed kind takes that kind's default mode; every typed value stays. */
export const withKind = (form: EffectForm, kind: EffectFormKind): EffectForm => ({
  ...form,
  keptSpeed: undefined,
  kind,
  mode: EFFECT_MODES[kind]?.some(option => option.value === form.mode)
    ? form.mode
    : EFFECT_MODES[kind]?.[0]?.value ?? (kind === "speed" ? "fly" : ""),
});

const text = (value: number | undefined) => (value === undefined ? "" : String(value));

const SIGNED_DICE = /^([+-]?)(\d{1,2})d(\d{1,2})$/i;
/** "2", "2d6", "-1d4". An amount that the form cannot hold is left blank and kept. */
const hitText = (amount: HitChange["amount"]) => typeof amount === "number" ? String(amount) : "count" in amount ? `${amount.count}d${amount.sides}` : "";
const hitAmount = (value: string): unknown => {
  const dice = SIGNED_DICE.exec(value.trim());
  return dice ? { count: Number(`${dice[1]}${dice[2]}`), sides: Number(dice[3]) } : number(value);
};

export function effectToForm(effect: ItemEffect): EffectForm {
  const limits = { requires: effect.requires ?? "", wielder: effect.wielder } as const;
  if (isSpeedChange(effect)) {
    const keptSpeed = { ...effect };
    delete keptSpeed.requires;
    delete keptSpeed.wielder;
    return { ...blankEffectForm("speed"), ...limits, keptSpeed, mode: effect.kind === "gives" ? effect.mode : "",
      value: "amount" in effect && typeof effect.amount === "number" ? text(effect.amount) : "" };
  }
  if (isRollChange(effect)) {
    const kind = { save: "saves", check: "abilityChecks", initiative: "initiative", dc: "spellDc" } as const;
    const keptRoll = { ...effect };
    delete keptRoll.requires;
    delete keptRoll.wielder;
    return { ...blankEffectForm(kind[effect.to]), ...limits, keptRoll, bonus: hitText(effect.amount) };
  }
  if (isHitChange(effect)) {
    const keptHit = { ...effect };
    delete keptHit.requires;
    delete keptHit.wielder;
    if (isSpellAttackBonus(effect) && typeof effect.amount === "number" && !effect.when) return { ...blankEffectForm("spellAttack"), ...limits, bonus: text(effect.amount) };
    return {
      ...blankEffectForm("attack"), ...limits, keptHit, when: effect.when ?? "", damageType: effect.type ?? "",
      [effect.to === "attack" ? "attackBonus" : "damageBonus"]: hitText(effect.amount),
    };
  }
  if (isHitPointChange(effect)) return { ...blankEffectForm("hitPoints"), ...limits, byLevel: typeof effect.amount === "object", value: typeof effect.amount === "number" ? text(effect.amount) : "" };
  const form: EffectForm = { ...blankEffectForm(isArmorChange(effect) ? "armorClass" : effect.kind), ...limits };
  switch (effect.kind) {
    case "add": {
      const { amount, needs = "", when = "", group } = effect;
      return { ...form, mode: effect.kind, value: typeof amount === "number" ? text(amount) : "", of: typeof amount === "object" && "of" in amount ? amount.of : "",
        needs, when, kept: { amount, group } };
    }
    case "base": {
      const { base, abilities, dexCap, needs = "" } = effect;
      return { ...form, mode: effect.kind, value: text(base), dexCap: abilities.length ? text(dexCap) : "0", needs, kept: { abilities } };
    }
    case "atLeast":
      return { ...form, mode: effect.kind, value: text(effect.amount) };
    case "abilityScore":
      return { ...form, ability: effect.ability, mode: effect.mode, value: text(effect.value), max: text(effect.max) };
    case "defense":
      return { ...form, mode: effect.mode, value: effect.value };
    case "spell":
      return {
        ...form,
        spellName: effect.name,
        spellSource: effect.source ?? "",
        spellId: effect.spellId,
        level: text(effect.level),
        saveDc: text(effect.saveDc),
        spellAttack: text(effect.attackBonus),
        timing: effect.timing ?? "",
        noConcentration: effect.noConcentration === true,
        note: effect.note ?? "",
        cost: effect.cost.kind,
        costAmount: effect.cost.kind === "charges" ? String(effect.cost.amount) : form.costAmount,
        costUses: effect.cost.kind === "perRest" ? String(effect.cost.uses) : form.costUses,
        costRest: effect.cost.kind === "perRest" ? effect.cost.rest : form.costRest,
      };
  }
}

// Blank is absent; anything else is a number, NaN when it does not parse, so the validator names it.
const number = (value: string) => (value.trim() === "" ? undefined : Number(value.trim().replace(/^\+/, "")));

const compact = <T extends object>(value: T): T =>
  Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T;

function armorFields({ mode, value, dexCap, of, needs, when, kept = {} }: EffectForm): Record<string, unknown> {
  if (mode === "atLeast") return { amount: number(value) };
  if (mode === "base") {
    const cap = number(dexCap);
    return { base: number(value), abilities: cap === 0 ? [] : kept.abilities?.length ? kept.abilities : ["dex"], dexCap: cap || undefined, needs: needs || undefined };
  }
  const held = typeof kept.amount === "object" ? kept.amount : undefined;
  const amount = of ? { ...held && "of" in held && held, of } : held && "ask" in held && value.trim() === "" ? held : number(value);
  return { amount, needs: needs || undefined, when: when.trim() || undefined, group: kept.group };
}

/** A row for each of the two rolls that has a value, or the attack's without one for the validator to name. */
function hitRows({ attackBonus, damageBonus, damageType, when, keptHit }: EffectForm): Record<string, unknown>[] {
  const row = (to: HitChange["to"], value: string) => {
    const kept: Partial<HitChange> = keptHit?.to === to ? keptHit : {};
    const amount = value.trim() === "" && typeof kept.amount === "object" && !hitText(kept.amount) ? kept.amount : hitAmount(value);
    if (amount === undefined) return [];
    return [compact({
      kind: "add", to, amount, ...(to === "damage" && (damageType ? { type: damageType } : { types: kept.types })),
      only: keptHit ? keptHit.only : { with: ["this"] }, when: when.trim() || undefined,
    })];
  };
  const rows = [...row("attack", attackBonus), ...row("damage", damageBonus)];
  return rows.length ? rows : [{ kind: "add", to: "attack" }];
}

/**
 * The effects as the form describes them, unchecked: a value left blank is left out, so the shared
 * validator reports it as required.
 */
export function formToEffects(form: EffectForm): ItemEffect[] {
  const requires = form.requires || undefined;
  if (form.kind === "attack") return hitRows(form).map(row => compact({ ...row, requires, wielder: form.wielder }) as unknown as ItemEffect);
  const effect = ((): Record<string, unknown> => {
    switch (form.kind) {
      case "armorClass":
        return { kind: form.mode, to: "ac", ...armorFields(form) };
      case "hitPoints":
        return { kind: "add", to: "hpMax", amount: form.byLevel && form.value.trim() === "" ? { of: "level" } : number(form.value) };
      case "spellAttack":
        return { ...spellAttackBonus(0), amount: number(form.bonus) };
      case "initiative":
      case "saves":
      case "abilityChecks":
      case "spellDc": {
        const to = { saves: "save", abilityChecks: "check", initiative: "initiative", spellDc: "dc" }[form.kind];
        const kept = form.keptRoll?.to === to ? form.keptRoll : undefined;
        const amount = !form.bonus && kept && !hitText(kept.amount) ? kept.amount : hitAmount(form.bonus);
        return { kind: "add", to, ...(kept ?? (to === "dc" ? { only: { purpose: "spell" } } : {})), amount };
      }
      case "abilityScore":
        return { kind: form.kind, ability: form.ability, mode: form.mode, value: number(form.value), max: form.mode === "bonus" ? number(form.max) : undefined };
      case "defense":
        return { kind: form.kind, mode: form.mode, value: form.value.trim() };
      case "speed":
        if (form.keptSpeed && (form.keptSpeed.kind !== "gives" || typeof form.keptSpeed.amount !== "number")) return { ...form.keptSpeed };
        return { ...form.keptSpeed, kind: "gives", to: "speed", mode: form.mode, amount: number(form.value),
          hover: form.mode === "fly" ? form.keptSpeed?.hover : undefined };
      case "spell": {
        const cost = form.cost === "charges"
          ? { kind: "charges", amount: number(form.costAmount) }
          : form.cost === "perRest"
            ? { kind: "perRest", uses: number(form.costUses), rest: form.costRest }
            : { kind: "atWill" };
        const name = form.spellName.trim();
        const source = form.spellSource.trim() || undefined;
        return { kind: form.kind, spellId: form.spellId, name, source, level: number(form.level), saveDc: number(form.saveDc), attackBonus: number(form.spellAttack),
          timing: form.timing || undefined, noConcentration: form.noConcentration || undefined, note: form.note.trim() || undefined, cost: compact(cost) };
      }
    }
  })();
  return [compact({ ...effect, requires, wielder: form.wielder }) as unknown as ItemEffect];
}

/**
 * The draft's effects with `placed` at `index` (appended when `index` is the list's length), as the
 * shared validator stores them, or its issues for those effects (paths under `details.effects.N`).
 */
export function placeEffect(
  draft: ItemDraft, placed: readonly ItemEffect[], index: number,
): { ok: true; effects: ItemEffect[] } | { ok: false; issues: WriteIssue[] } {
  const effects = [...(draft.effects ?? [])];
  effects.splice(index, index < effects.length ? 1 : 0, ...placed);
  const result = validateItemInput(draftToInput({ ...draft, effects }), itemVocabulary());
  const issues = result.ok ? [] : result.issues.filter(issue => issue.path === "details.effects"
    || placed.some((_, at) => issue.path === `details.effects.${index + at}` || issue.path.startsWith(`details.effects.${index + at}.`)));
  if (issues.length > 0) return { ok: false, issues };
  // Another field's issue does not block the effect; the stored shape (codes, lower-case movement) does apply.
  return { ok: true, effects: result.ok ? result.value.details.effects ?? effects : effects };
}

/** An effect's field from its validator path: `details.effects.2.cost.amount` → `cost.amount`. */
export const effectIssueField = (path: string): string => path.split(".").slice(3).join(".");
