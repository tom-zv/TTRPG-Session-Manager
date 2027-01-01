import {
  ITEM_EFFECT_REQUIREMENTS,
  validateItemInput,
  type ItemEffect,
  type ItemEffectKind,
  type ItemSpellTiming,
  type ItemEffectRequirement,
} from "shared/domain/dnd5e/item.js";
import { DEFENSE_MODES, isArmorChange, type ArmorAdd, type ArmorBase, type ArmorChange, type HolderAmount } from "shared/domain/dnd5e/statChange.js";
import type { WriteIssue } from "shared/domain/writeValidation.js";
import { itemVocabulary } from "../../../../api/query/libraryVocabulary.js";
import { EFFECT_REQUIREMENT_TEXT } from "../../itemFormat.js";
import { draftToInput, type ItemDraft } from "./itemDraft.js";

// One item effect as its editor holds it: text for every value, whatever the kind, so switching the
// kind keeps what was typed. `formToEffect` builds the effect the shared validator checks.

/** The form asks for the stat first, then for what happens to it. */
export type EffectFormKind = Exclude<ItemEffectKind, ArmorChange["kind"]> | "armorClass";

export type EffectForm = {
  kind: EffectFormKind;
  /** Armor Class: add, base or atLeast; ability score: set or bonus; defense: resist and the others; speed: the movement. */
  mode: string;
  value: string;
  dexCap: string;
  /** Armor Class: the number of its bearer that a bonus is, blank for the typed one. */
  of: HolderAmount["of"] | "";
  /** Armor Class: what must be worn, and what only the table can judge. */
  needs: NonNullable<ArmorAdd["needs"]> | "";
  when: string;
  /** Armor Class: the rest of the row. Not edited here, only kept; the effect's words show it. */
  kept?: { amount?: ArmorAdd["amount"]; abilities?: ArmorBase["abilities"]; group?: ArmorAdd["group"] };
  /** Who it works for. Not edited here, only kept; the effect's words show it. */
  wielder?: ItemEffect["wielder"];
  attackBonus: string;
  damageBonus: string;
  bonus: string;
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
  abilityChecks: "Ability checks",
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

export const SPEED_MODES = ["walk", "fly", "swim", "climb", "burrow"];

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
  kind,
  mode: EFFECT_MODES[kind]?.some(option => option.value === form.mode)
    ? form.mode
    : EFFECT_MODES[kind]?.[0]?.value ?? (kind === "speed" ? "fly" : ""),
});

const text = (value: number | undefined) => (value === undefined ? "" : String(value));

export function effectToForm(effect: ItemEffect): EffectForm {
  const form: EffectForm = {
    ...blankEffectForm(isArmorChange(effect) ? "armorClass" : effect.kind), requires: effect.requires ?? "", wielder: effect.wielder,
  };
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
    case "attack":
      return { ...form, attackBonus: text(effect.attackBonus), damageBonus: text(effect.damageBonus) };
    case "saves":
    case "abilityChecks":
    case "spellAttack":
    case "spellDc":
      return { ...form, bonus: text(effect.bonus) };
    case "abilityScore":
      return { ...form, ability: effect.ability, mode: effect.mode, value: text(effect.value), max: text(effect.max) };
    case "defense":
      return { ...form, mode: effect.mode, value: effect.value };
    case "speed":
      return { ...form, mode: effect.mode, value: text(effect.value) };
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

/**
 * The effect as the form describes it, unchecked: a value left blank is left out, so the shared
 * validator reports it as required.
 */
export function formToEffect(form: EffectForm): ItemEffect {
  const requires = form.requires || undefined;
  const effect = ((): Record<string, unknown> => {
    switch (form.kind) {
      case "armorClass":
        return { kind: form.mode, to: "ac", ...armorFields(form) };
      case "attack":
        return { kind: form.kind, attackBonus: number(form.attackBonus), damageBonus: number(form.damageBonus) };
      case "saves":
      case "abilityChecks":
      case "spellAttack":
      case "spellDc":
        return { kind: form.kind, bonus: number(form.bonus) };
      case "abilityScore":
        return { kind: form.kind, ability: form.ability, mode: form.mode, value: number(form.value), max: form.mode === "bonus" ? number(form.max) : undefined };
      case "defense":
        return { kind: form.kind, mode: form.mode, value: form.value.trim() };
      case "speed":
        return { kind: form.kind, mode: form.mode.trim(), value: number(form.value) };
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
  return compact({ ...effect, requires, wielder: form.wielder }) as unknown as ItemEffect;
}

/**
 * The draft's effects with `effect` at `index` (appended when `index` is the list's length), as the
 * shared validator stores them, or its issues for that effect (paths under `details.effects.N`).
 */
export function placeEffect(
  draft: ItemDraft, effect: ItemEffect, index: number,
): { ok: true; effects: ItemEffect[] } | { ok: false; issues: WriteIssue[] } {
  const effects = [...(draft.effects ?? [])];
  effects.splice(index, index < effects.length ? 1 : 0, effect);
  const result = validateItemInput(draftToInput({ ...draft, effects }), itemVocabulary());
  const at = `details.effects.${index}`;
  const issues = result.ok ? [] : result.issues.filter(issue =>
    issue.path === "details.effects" || issue.path === at || issue.path.startsWith(`${at}.`));
  if (issues.length > 0) return { ok: false, issues };
  // Another field's issue does not block the effect; the stored shape (codes, lower-case movement) does apply.
  return { ok: true, effects: result.ok ? result.value.details.effects ?? effects : effects };
}

/** An effect's field from its validator path: `details.effects.2.cost.amount` → `cost.amount`. */
export const effectIssueField = (path: string): string => path.split(".").slice(3).join(".");
