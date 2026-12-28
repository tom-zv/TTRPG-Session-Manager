import { spellDetails } from "./spellRolls.js";
import type { ArtificerAction, ArtificerSpell } from "shared/DTO/pcSheets/artificer.js";
import type { PcBuild, PcPoolId, PcSheet, PcSpell } from "shared/DTO/pcSheets/types.js";
import { classCasting } from "../pcClassRules.js";
import { pcSpellMarks, pcSpellPlaces } from "../pcSpellGrants.js";
import { requireAction, type Workshop } from "./draft.js";
import { artificerOf, planName, storageEligible, type Artificer } from "./rules.js";

export function ordinaryCantrips(build: PcBuild, owner: Artificer) {
  const place = pcSpellPlaces(build, owner.entry);
  return build.spellSources.filter(source => source.classId === owner.id && !source.featureId)
    .flatMap(source => source.spells.filter(spell => place(spell) === "cantrip" && !spell.binding && !spell.freeUsePoolId
      && spell.availability !== "alwaysPrepared" && planName(spell.name) !== "mending"));
}


export function ordinaryPreparations(sheet: PcSheet, owner: Artificer) {
  const own = new Set(sheet.build.spellSources.filter(source => source.classId === owner.id && !source.featureId).map(source => source.id));
  return sheet.calculated.spells.filter(spell => own.has(spell.sourceId) && spell.canPrepare && spell.prepared
    && !spell.binding && !spell.freeUsePoolId && spell.spellId !== undefined && !spell.inSpellbook);
}

/** Preserve the local copy and change the catalog ID on its level record. Otherwise the next save discards the exchanged spell. */
function replaceSpell(build: PcBuild, owner: Artificer, old: PcSpell, replacement: ArtificerSpell) {
  const grant = pcSpellMarks(owner.entry.origin).find(mark => mark.line === "level" && mark.id === old.id);
  const rows = build.levels?.filter(record => record.classId === owner.id) ?? [];
  const record = grant ? rows[grant.level - 1] : rows.find(row => old.spellId && row.spells.includes(old.spellId));
  const { name, source, level, ritual } = replacement;
  return {
    ...build,
    ...(record && { levels: build.levels?.map(row => row !== record ? row :
      { ...row, spells: row.spells.map(id => id === old.spellId ? replacement.id : id) }) }),
    spellSources: build.spellSources.map(entry => entry.classId !== owner.id || entry.featureId ? entry : {
      ...entry, spells: entry.spells.map(spell => spell.id !== old.id ? spell : {
        id: old.id, spellId: replacement.id, name, source, level, availability: old.availability, ritual, ...spellDetails(replacement),
      }),
    }),
  };
}

function prepare(draft: Workshop, changes: Extract<ArtificerAction, { type: "prepare" }>["changes"]) {
  draft.requireLongRest();
  const { sheet, owner } = draft;
  const held = ordinaryPreparations(sheet, owner);
  const casting = classCasting(owner.entry);
  const source = sheet.build.spellSources.find(row => row.classId === owner.id && !row.featureId);
  const limit = sheet.calculated.spellPreparation.find(row => row.sourceId === source?.id)?.limit;
  requireAction(owner.has("Spellcasting") && sheet.context.capabilities.editBuild && changes.length && held.length <= (limit ?? 0)
    && new Set(changes.map(row => row.from)).size === changes.length, "Replace each prepared Artificer spell at most once.");
  const known = new Set(sheet.build.spellSources.filter(source => source.classId === owner.id)
    .flatMap(source => source.spells.filter(spell => spell.withSlot !== false).map(spell => planName(spell.name))));
  let build = sheet.build;
  const names = [];
  for (const change of changes) {
    const old = held.find(spell => spell.id === change.from);
    const next = draft.options.artificer?.preparations?.find(spell => spell.id === change.spellId);
    requireAction(old && next && next.level > 0 && next.level <= casting.maxSpellLevel && !known.has(planName(next.name)),
      "Choose a new, eligible Artificer spell for each ordinary preparation. Use Spells for ones already on the sheet.");
    build = replaceSpell(build, owner, old, next);
    known.add(planName(next.name));
    names.push(next.name);
  }
  draft.build = build;
  draft.state.last = `Prepared ${names.join(", ")}.`;
}

export function needsAtlas(sheet: PcSheet, poolId: PcPoolId) {
  const owner = artificerOf(sheet.build);
  if (owner?.specialist !== "Cartographer" || sheet.play.artificer?.maps?.includes("You")) return false;
  return owner.feature("Superior Atlas")?.poolIds?.includes(poolId) ||
    sheet.build.pools.some(pool => pool.id === poolId && pool.source.name === "Superior Atlas" && pool.source.book === "EFA");
}

export function spellAction(
  draft: Workshop, action: Extract<ArtificerAction, { type: "store" | "useStored" | "nextTurn" | "swapCantrip" | "prepare" }>,
) {
  const { sheet, state, owner } = draft;
  const build = sheet.build;
  if (action.type === "prepare") return prepare(draft, action.changes);
  if (action.type === "swapCantrip") {
    draft.requireLongRest(state.cantripChanged);
    const old = ordinaryCantrips(build, owner).find(spell => spell.id === action.from);
    const next = draft.options.artificer?.spells.find(spell => spell.id === action.spellId && spell.level === 0);
    requireAction(sheet.context.capabilities.editBuild && owner.has("Spellcasting") && old && next, "Choose one of your Artificer cantrips and a new one.");
    requireAction(planName(next.name) !== "mending" && !build.spellSources.some(source =>
      source.classId === owner.id && source.spells.some(spell => planName(spell.name) === planName(next.name))),
    "You already know this Artificer cantrip.");
    draft.build = replaceSpell(build, owner, old, next);
    state.cantripChanged = true;
    state.last = `Replaced ${old.name} with ${next.name}.`;
    return;
  }

  const pool = draft.pool("spell-storing-item");
  if (action.type === "store") {
    draft.requireLongRest(state.storedToday);
    const row = draft.row(action.rowId);
    requireAction(storageEligible(row, build, owner, state), "Choose a weapon or an eligible Artificer focus.");
    const spell = draft.options.artificer?.spells.find(spell => spell.id === action.spellId && spell.level >= 1 && spell.level <= 3);
    requireAction(spell, "Choose a level 1–3 Artificer spell with a casting time of one action and no consumed component.");
    const { name, level, source, concentration, details } = spell;
    state.stored = { rowId: row.rowId, spell: { name, level, source, concentration, details } };
    state.storedToday = true;
    draft.setSpent(pool, 0);
    state.last = `Stored ${name} in ${row.name} · ${pool.capacity} uses.`;
    return;
  }
  const stored = state.stored;
  requireAction(stored, "Store a spell in a carried item first.");
  if (action.type === "nextTurn") {
    requireAction(stored.usedThisTurn, "The stored spell is ready.");
    state.stored = { ...stored, usedThisTurn: undefined };
    state.last = "The holder’s turn has begun. The stored spell is ready.";
    return;
  }
  requireAction(!stored.usedThisTurn, "Wait until the start of the holder’s next turn.");
  draft.use("spell-storing-item");
  const remaining = pool.capacity - draft.count(pool);
  if (remaining) state.stored = { ...stored, usedThisTurn: true };
  else delete state.stored;
  state.last = `${stored.spell.name} · ${remaining} uses left.${stored.spell.concentration ? " The holder concentrates." : ""}`;
}
