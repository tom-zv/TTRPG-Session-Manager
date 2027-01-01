import { activeGear } from "../pcDruid/projection.js";
import type { ArtificerCast } from "shared/DTO/pcSheets/artificer.js";
import type { PcSheet, PcSpellView } from "shared/DTO/pcSheets/types.js";
import type { ActionPlan } from "./draft.js";
import { ARTISAN_TOOLS } from "../pcTools.js";
import { transformedTool, artificerOf, artificerState, focusEligible, initiateFocus, planName } from "./rules.js";

const ALCHEMIST = "Alchemist's Supplies";
const TINKER = "Tinker's Tools";
const held = (tool: string) => `held:${planName(tool)}`;

export function castingTools(sheet: PcSheet, spell: PcSpellView) {
  const owner = artificerOf(sheet.build);
  if (!owner) return;
  const state = artificerState(sheet, owner);
  const source = sheet.build.spellSources.find(entry => entry.id === spell.sourceId);
  const artificer = source?.classId === owner.id && !sheet.build.features.some(row => row.id === source.featureId && row.category === "feat");
  const initiate = !artificer && source?.ability === "int" && initiateFocus(sheet.build);
  if (!artificer && !initiate) return;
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
  return { owner, focuses, noMaterial, artificer, atlas, alchemy };
}

/** What a cast asks an Artificer for, on the sheet and in the use form: the focus in hand, the selected one or else the preferred, and what to say about it. */
export function castingFocus(sheet: PcSheet, spell: PcSpellView, selected?: string) {
  const allowed = castingTools(sheet, spell);
  if (!allowed) return;
  const { owner, focuses, atlas, noMaterial, artificer } = allowed;
  const state = sheet.play.artificer;
  const preferred = focuses.find(row => row.key === state?.firearm || row.key === state?.armor ||
    (owner.has("Alchemical Savant") && planName(row.label).startsWith("alchemist's supplies")));
  const chosen = focuses.find(row => row.key === selected) ?? preferred ?? focuses[0];
  return {
    focus: chosen.key, noMaterial,
    /** Absent where there is nothing to choose. */
    choices: (artificer || focuses.length > 1) && !atlas ? focuses : undefined,
    hints: [
      atlas && chosen.label,
      noMaterial && !atlas && "Free cast · Use this focus instead of the spell’s Material components.",
      owner.has("Guided Precision") && planName(spell.name) === "faerie fire" && "Guided Precision · Damage can’t break Concentration on Faerie Fire.",
    ].filter(hint => typeof hint === "string"),
  };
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
  if (!chosen) {
    return { ok: false, issue: { kind: "conflict", reason: "eligibility", message: "Check the focus for this spell." } };
  }
  return plan;
}
