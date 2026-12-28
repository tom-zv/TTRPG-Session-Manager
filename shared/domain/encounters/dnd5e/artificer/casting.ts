import { activeGear } from "../pcDruid/projection.js";
import type { ArtificerAction, ArtificerBenefit, ArtificerCast, RollEffect } from "shared/DTO/pcSheets/artificer.js";
import type { PcSheet, PcSpellView } from "shared/DTO/pcSheets/types.js";
import { spellRolls } from "./spellRolls.js";
import { pcSpellMarks } from "../pcSpellGrants.js";
import { requireAction, type ActionPlan, type Workshop } from "./draft.js";
import { ARTISAN_TOOLS } from "../pcTools.js";
import { transformedTool, artificerCasting, artificerOf, artificerState, focusEligible, initiateFocus, planName, signed, wornArcaneArmor, type Artificer } from "./rules.js";

const ALCHEMIST = "Alchemist's Supplies";
const TINKER = "Tinker's Tools";
const held = (tool: string) => `held:${planName(tool)}`;

export function castingTools(sheet: PcSheet, spell: PcSpellView) {
  const owner = artificerOf(sheet.build);
  if (!owner) return;
  const state = artificerState(sheet, owner);
  const conduit = state.companions?.some(ally => ally.kind === "companion" && ally.hp > 0 && ally.modifications?.includes("Arcane Conduit"));
  const source = sheet.build.spellSources.find(entry => entry.id === spell.sourceId);
  const artificer = source?.classId === owner.id && !sheet.build.features.some(row => row.id === source.featureId && row.category === "feat");
  const initiate = !artificer && source?.ability === "int" && initiateFocus(sheet.build);
  if (!artificer && !conduit && !initiate) return;
  const name = planName(spell.name);
  const freeOnly = spell.binding?.kind === "limited" ? !spell.binding.withSlot : !!spell.freeUsePoolId && spell.withSlot === false;
  const atlas = artificer && owner.has("Superior Atlas") && freeOnly && name === "find the path";
  const alchemy = artificer && owner.specialist === "Alchemist" && freeOnly && (name === "lesser restoration" || name === "tasha's bubbling cauldron");
  const revival = artificer && owner.has("Refined Reanimation") && freeOnly && name === "raise dead";
  const noMaterial = atlas || revival || (alchemy && name === "tasha's bubbling cauldron");
  const trained = ARTISAN_TOOLS.filter(tool => sheet.build.training.tools.some(entry => planName(entry) === planName(tool)));
  const tools = alchemy ? [ALCHEMIST] : [...new Set([TINKER, ...revival ? [] : ["Thieves' Tools"], ...trained])];
  const objects = activeGear(sheet).filter(row => focusEligible(row, sheet.build, owner, state)
    && (!(alchemy || revival) || tools.some(name => planName(name) === planName(transformedTool(row, state) ?? row.rules?.name ?? row.name))));
  const focuses = !artificer ? [
    { key: "other", label: "Usual spell components" },
    ...initiate ? [{ key: held(initiate), label: `${initiate} · Artificer Initiate` }] : [],
  ]
    : atlas ? [{ key: "map", label: "Your magical map · no components" }] : [
      ...objects.map(row => ({ key: row.rowId, label: [row.name, transformedTool(row, state)].filter(Boolean).join(" · ") })),
      ...tools.filter(name => !objects.some(row => planName(name) === planName(row.rules?.name ?? row.name)))
        .map(name => ({ key: held(name), label: `${name} · in hand` })),
    ];
  return { owner, focuses, noMaterial, conduit, artificer, atlas, alchemy };
}

export function withCastingTools(sheet: PcSheet, input: ArtificerCast | undefined, plan: ActionPlan, preview: boolean): ActionPlan {
  if ("ok" in plan || !plan.cast || (!input && preview)) return plan;
  const { sourceId, spellId } = plan.cast;
  const spell = sheet.calculated.spells.find(row => row.id === spellId && row.sourceId === sourceId);
  const allowed = spell && castingTools(sheet, spell);
  // EFA 8, 22. The payment preview precedes choosing a focus. Unerring Path waives all components.
  if (!input && !allowed?.artificer) return plan;
  const cast: ArtificerCast | undefined = input ?? (allowed?.atlas ? { focus: "map" } : undefined);
  if (!cast) return { ok: false, issue: { kind: "conflict", reason: "eligibility", message: "Choose your Artificer spellcasting focus." } };
  const chosen = allowed?.focuses.find(row => row.key === cast.focus);
  if (!spell || !allowed || !chosen || (cast.conduit && !allowed.conduit)) {
    return { ok: false, issue: { kind: "conflict", reason: "eligibility", message: "Check the focus and companion for this spell." } };
  }
  const play = plan.change.play ?? sheet.play;
  const state = artificerState({ ...sheet, play }, allowed.owner);
  const at = cast.conduit ? " · from your companion’s space using your own senses" : "";
  const last = `${spell.name} · ${chosen.label}${at}.`;
  const artificer = { ...state, cast: { spellId, sourceId, focus: cast.focus, revision: sheet.revisions.play + 1 }, last: plan.change.play?.artificer?.last !== sheet.play.artificer?.last
    ? plan.change.play?.artificer?.last ?? last : last };
  return { ...plan, change: { ...plan.change, play: { ...play, artificer } } };
}

export interface RollBenefit {
  key: ArtificerBenefit;
  trigger: string;
  amount?: number;
  dice?: { count: number; sides: number };
  once?: "cast" | "turn";
  effects?: RollEffect[];
  conditional?: boolean;
  ownTurn?: true;
  within120?: true;
}

/** Damage type, targets, range and whether a hit occurred are facts known to the player when the roll is resolved. */
export function rollBenefits(sheet: PcSheet, owner: Artificer) {
  const { int, bonus } = artificerCasting(sheet, owner);
  const state = artificerState(sheet, owner);
  const cast = state.cast;
  const spell = cast && sheet.calculated.spells.find(row => row.id === cast.spellId && (!cast.sourceId || row.sourceId === cast.sourceId));
  const rolls = spell && spellRolls(spell);
  const focus = sheet.inventory.items.find(row => row.rowId === cast?.focus);
  const casting = spell && castingTools(sheet, spell);
  const own = spell && casting?.artificer;
  const list: RollBenefit[] = [];
  if (rolls?.savant.length && casting && cast && casting.focuses.some(entry => entry.key === cast.focus) && owner.has("Alchemical Savant") && (cast.focus === held(ALCHEMIST)
    || planName((focus && transformedTool(focus, state)) ?? focus?.rules?.name ?? focus?.name ?? "") === planName(ALCHEMIST))) {
    list.push({ key: "Alchemical Savant", once: "cast", amount: bonus, effects: rolls.savant, conditional: rolls.conditional,
      trigger: `${rolls.trigger} · ${rolls.savant.join(" or ")}` });
  }
  if (own && rolls?.elements.length && owner.has("Chemical Mastery")) {
    list.push({ key: "Alchemical Eruption", once: "turn", dice: { count: 2, sides: 8 },
      effects: rolls.elements, conditional: rolls.conditional, ownTurn: true,
      trigger: `${rolls.trigger} · Add Force against one target taking ${rolls.elements.join(" or ")}` });
  }
  if (own && rolls?.hurts && owner.has("Arcane Firearm") && cast?.focus && cast.focus === state.firearm) {
    list.push({ key: "Arcane Firearm", once: "cast", dice: { count: 1, sides: 8 }, effects: ["Spell damage"], conditional: rolls.conditional,
      trigger: `${rolls.trigger} · One damage roll` });
  }
  if (own && casting?.conduit && rolls) {
    const jolt = cast?.jolt && planName(spell.name) === "spare the dying";
    const effects: RollEffect[] = jolt ? ["Necromancy damage"] : rolls.conduit;
    if (effects.length) list.push({ key: "Arcane Conduit", once: "turn", amount: int, effects, within120: true,
      conditional: !jolt && rolls.conditional, trigger: `${jolt ? "Jolt to Life" : rolls.trigger} · ${effects.join(" or ")}` });
  }
  if (owner.has("Guided Precision")) {
    const listed = spell && rolls?.hurts && pcSpellMarks(owner.entry.subclass).some(mark => mark.id === spell.id);
    list.push({ key: "Guided Precision", once: "turn", amount: int,
      effects: listed ? ["Spell damage", "Faerie Fire hit"] : ["Faerie Fire hit"], conditional: true, trigger:
      `${listed ? spell.name + " damage, or " : ""}a hit against a target of your Faerie Fire` });
  }
  if (owner.model === "Infiltrator" && wornArcaneArmor(owner, state, activeGear(sheet))) {
    list.push({ key: "Lightning Launcher", once: "turn", ownTurn: true, dice: { count: 1, sides: 6 }, trigger: "Extra Lightning on one launcher hit on your turn" });
  }
  if (state.effects?.includes("Boldness")) list.push({ key: "Boldness", dice: { count: 1, sides: 4 }, trigger: "An attack roll or saving throw" });
  if (state.maps?.includes("You")) list.push({ key: "Awareness", dice: { count: 1, sides: 4 }, trigger: "Your Initiative while carrying a map" });
  return list.filter(rule => rule.once === "turn" ? !state.turnBonuses?.includes(rule.key) :
    rule.once !== "cast" || !cast?.benefits?.includes(rule.key));
}

export function applyRoll(draft: Workshop, action: Extract<ArtificerAction, { type: "bonus" }>) {
  const { state } = draft;
  const benefit = rollBenefits(draft.sheet, draft.owner).find(row => row.key === action.benefit);
  requireAction(benefit, "That benefit is unavailable or already used.");
  const { dice, key, once, effects } = benefit;
  const effect = action.effect ?? (!benefit.conditional && effects?.length === 1 ? effects[0] : undefined);
  requireAction(effects ? effect && effects.includes(effect) : !effect, "Choose the roll that qualified for this bonus.");
  requireAction(benefit.ownTurn === action.ownTurn, "This bonus requires your own turn.");
  requireAction(benefit.within120 === action.within120, "Your companion must be within 120 feet.");
  const value = dice ? action.dice : benefit.amount;
  requireAction(value !== undefined && (dice ? value >= dice.count && value <= dice.count * dice.sides : action.dice === undefined),
    "Check the additional dice for this benefit.");
  if (once === "turn") state.turnBonuses = [...state.turnBonuses ?? [], key];
  if (once === "cast" && state.cast) state.cast = { ...state.cast, benefits: [...state.cast.benefits ?? [], key] };
  state.last = `${key} · ${action.roll} ${signed(value)} = ${action.roll + value}.` + (effect ? ` ${effect}.` : "");
}
