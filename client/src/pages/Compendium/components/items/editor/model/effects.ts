import { asDraft, CHANGE_HOSTS, remember, startChange, type ChangeDraft, type ChangeMemory } from "shared/domain/dnd5e/changeForm.js";
import {
  ITEM_EFFECT_REQUIREMENTS,
  validateItemInput,
  type ItemEffect,
  type ItemSpellTiming,
  type ItemEffectRequirement,
} from "shared/domain/dnd5e/item.js";
import type { WriteIssue } from "shared/domain/writeValidation.js";
import { itemVocabulary } from "../../../../api/query/libraryVocabulary.js";
import { EFFECT_REQUIREMENT_TEXT } from "../../itemFormat.js";
import { draftToInput, type ItemDraft } from "./itemDraft.js";

// One item effect as its editor holds it. A change to a number is its stored row. An ability score and a
// spell are an item's alone: text for every value, so switching the kind keeps what was typed.
// `formToEffects` builds what the shared validator checks.

export type EffectFormKind = "change" | "abilityScore" | "spell";

export type EffectForm = {
  kind: EffectFormKind;
  row: ChangeDraft;
  memory: ChangeMemory;
  /** A new attack bonus that its damage gets too: a row for each roll. */
  damageToo: boolean;
  /** Who it works for. Not edited here, only kept; the effect's words show it. */
  wielder?: ItemEffect["wielder"];
  /** Each copy has one of its damage types for good. Kept in the same way, for as long as there are types to choose from. */
  fixed?: true;
  /** Ability score: set or bonus. */
  mode: string;
  value: string;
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

export const EFFECT_KIND_OPTIONS: readonly { value: EffectFormKind; label: string }[] = [
  { value: "change", label: "Changes a number or a defense" }, { value: "abilityScore", label: "Ability score" }, { value: "spell", label: "Spell" },
];

export const REQUIREMENT_OPTIONS = ITEM_EFFECT_REQUIREMENTS.map(value => ({ value, label: EFFECT_REQUIREMENT_TEXT[value] }));

export const SCORE_MODES = [{ value: "bonus", label: "bonus" }, { value: "set", label: "set to" }];

const blankRow = startChange("ac", CHANGE_HOSTS.carried);
export const blankEffectForm = (kind: EffectFormKind = "change"): EffectForm => ({
  kind,
  row: blankRow,
  memory: remember(blankRow, true),
  damageToo: false,
  mode: "bonus",
  value: "",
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

const text = (value: number | undefined) => (value === undefined ? "" : String(value));

export function effectToForm({ requires, wielder, fixed, ...effect }: ItemEffect): EffectForm {
  const limits = { requires: requires ?? "", wielder, fixed } as const;
  switch (effect.kind) {
    case "abilityScore":
      return { ...blankEffectForm("abilityScore"), ...limits, ability: effect.ability, mode: effect.mode, value: text(effect.value), max: text(effect.max) };
    case "spell": {
      const form = blankEffectForm("spell");
      return {
        ...form,
        ...limits,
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
    default:
      return { ...blankEffectForm(), ...limits, row: asDraft(effect), memory: remember(asDraft(effect)) };
  }
}

// Blank is absent; anything else is a number, NaN when it does not parse, so the validator names it.
const number = (value: string) => (value.trim() === "" ? undefined : Number(value.trim().replace(/^\+/, "")));

const compact = <T extends object>(value: T): T =>
  Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T;

/**
 * The effects as the form describes them, unchecked: a value left blank is left out, so the shared
 * validator reports it as required.
 */
export function formToEffects(form: EffectForm): ItemEffect[] {
  const limits = { requires: form.requires || undefined, wielder: form.wielder };
  const effects = ((): Record<string, unknown>[] => {
    switch (form.kind) {
      case "change":
        return form.damageToo && form.row.to === "attack" ? [form.row, { ...form.row, to: "damage" }] : [form.row];
      case "abilityScore":
        return [{ kind: form.kind, ability: form.ability, mode: form.mode, value: number(form.value), max: form.mode === "bonus" ? number(form.max) : undefined }];
      case "spell": {
        const cost = form.cost === "charges"
          ? { kind: "charges", amount: number(form.costAmount) }
          : form.cost === "perRest"
            ? { kind: "perRest", uses: number(form.costUses), rest: form.costRest }
            : { kind: "atWill" };
        const name = form.spellName.trim();
        const source = form.spellSource.trim() || undefined;
        return [{ kind: form.kind, spellId: form.spellId, name, source, level: number(form.level), saveDc: number(form.saveDc), attackBonus: number(form.spellAttack),
          timing: form.timing || undefined, noConcentration: form.noConcentration || undefined, note: form.note.trim() || undefined, cost: compact(cost) }];
      }
    }
  })();
  return effects.map(effect => compact({ ...effect, ...limits, fixed: "types" in effect ? form.fixed : undefined }) as unknown as ItemEffect);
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
