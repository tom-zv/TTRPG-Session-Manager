import { spellDetails } from "./spellRolls.js";
import type { ArtificerAction, ArtificerItem, ArtificerState } from "shared/DTO/pcSheets/artificer.js";
import type { PcBuild, PcInventoryRow, PcPlayState, PcSpell, PcSpellId } from "shared/DTO/pcSheets/types.js";
import { ARTISAN_TOOLS } from "../pcTools.js";
import { requireAction, type Workshop } from "./draft.js";
import { planName } from "./rules.js";

type ToolAction = Extract<ArtificerAction, { type: "shapeTool" | "borrowCantrip" | "toolTime" }>;

export function magicTool(item?: Pick<ArtificerItem, "name" | "source">) {
  if (item?.source === "EFA" && item.name === "Manifold Tool") return "Manifold Tool";
  if (item?.source === "TCE" && /^\+[123] All-Purpose Tool$/.test(item.name)) return "All-Purpose Tool";
}

/** The server also supplies a visible official printing for every form change and new grant. */
export function activeMagicTool(row: PcInventoryRow) {
  return row.copy?.attuned && row.itemId && !row.item?.hidden ? magicTool(row.item) : undefined;
}

export function toolUse(state: ArtificerState, row: PcInventoryRow) {
  return state.toolUses?.find(use => use.rowId === row.rowId && use.itemId === row.itemId);
}

export function toolAction(draft: Workshop, action: ToolAction) {
  const { state, sheet, owner } = draft;
  const { rowId } = action;
  const row = draft.row(rowId);
  const use = toolUse(state, row);
  if (action.type === "toolTime") {
    requireAction(use?.grant && action.hours > 0 && action.hours <= use.grant.hours, "Check the hours remaining on this cantrip.");
    const hours = use.grant.hours - action.hours;
    const grant = use.grant;
    state.toolUses = state.toolUses?.map(entry => entry !== use ? entry : {
      ...entry, grant: hours > 0 ? { ...grant, hours } : undefined,
    });
    state.last = hours ? `${grant.spell.name} · ${hours} h left.` : `${grant.spell.name} expired. The tool recharges at dawn.`;
    return;
  }
  const item = draft.options.artificer?.items.find(entry => entry.id === row.itemId);
  const kind = magicTool(item);
  requireAction(item && kind && row.copy?.attuned, "Choose a visible, attuned magic tool.");
  const copy = { rowId, itemId: item.id };
  if (action.type === "shapeTool") {
    requireAction(ARTISAN_TOOLS.includes(action.form), "Choose a type of artisan’s tools.");
    state.toolForms = [...state.toolForms?.filter(entry => entry.rowId !== rowId) ?? [], { ...copy, form: action.form }];
    state.last = `${item.name} · ${action.form}. You’re proficient while using this copy.`;
    return;
  }
  requireAction(kind === "All-Purpose Tool" && !use, "This tool has no cantrip use remaining before dawn.", "resource");
  const spell = draft.options.artificer?.toolCantrips?.find(entry => entry.id === action.spellId);
  requireAction(spell && !spell.level && sheet.build.spellSources.some(source => source.classId === owner.id && !source.featureId)
    && !sheet.calculated.spells.some(known => known.level === 0 && planName(known.name) === planName(spell.name)),
  "Choose a cantrip on a class list that you don’t already know.");
  // This snapshot has no catalog link to leak after a printing is hidden. Only the local cast needs a stable identity.
  let index = 1;
  while (sheet.calculated.spells.some(known => known.id === "tool-cantrip-" + index)) index++;
  const known: PcSpell = {
    id: ("tool-cantrip-" + index) as PcSpellId, name: spell.name, source: spell.source, level: 0,
    availability: "learned", atWill: true, withSlot: false, ...spellDetails(spell),
  };
  state.toolUses = [...state.toolUses ?? [], { ...copy, grant: { spell: known, hours: 8 } }];
  state.last = `${spell.name} · cast from Spells for 8 hours. This tool recharges at dawn.`;
}

/** Project into the class's ordinary cast pipeline only. Never persist a new learned or level-up choice. */
export function withToolCantrips(build: PcBuild, play: PcPlayState, items: readonly PcInventoryRow[]): PcBuild {
  const state = play.artificer;
  if (!state?.toolUses?.length) return build;
  const source = build.spellSources.find(source => source.classId === state.classId && !source.featureId);
  if (!source) return build;
  const granted = state.toolUses.flatMap(({ rowId, itemId, grant }) => {
    if (!grant || !items.some(row => row.rowId === rowId && row.itemId === itemId && row.copy?.attuned && !row.item?.hidden && (row.item || row.rules))) return [];
    if (build.spellSources.some(entry => entry.spells.some(row => row.id === grant.spell.id))) return [];
    return [{ ...grant.spell, toolHours: grant.hours }];
  });
  if (!granted.length) return build;
  return { ...build, spellSources: build.spellSources.map(entry => entry !== source ? entry : {
    ...entry, spells: [...entry.spells, ...granted],
  }) };
}
