import type { ArtificerAction, ArtificerCopy, ArtificerState } from "shared/DTO/pcSheets/artificer.js";
import type { PcInventoryRow } from "shared/DTO/pcSheets/types.js";
import { requireAction, type Workshop } from "./draft.js";
import { afterFieldEnds } from "./benefits.js";
import { allyStats } from "./companions.js";
import { knownPlans, planFits, withinLimit } from "./plans.js";
import { isArmor, TINKER_ITEMS, type Artificer } from "./rules.js";

type Replica = Extract<ArtificerCopy, { kind: "replica" }>;
type ItemAction = Extract<ArtificerAction, { type: "tinker" | "replicate" | "transmute" | "drain" | "charge" |
  "refuel" | "cheatDeath" | "death" | "day" }>;

export function replicas(items: readonly PcInventoryRow[]) {
  return items.flatMap(row => row.copy?.artificer?.kind === "replica" ? [{ row, ...row.copy.artificer }] : [])
    .sort((a, b) => a.made - b.made);
}

export function deathEffects(owner: Artificer, state: ArtificerState) {
  const effects: string[] = [];
  if (owner.has("Arcane Armor") && state.armor !== null) effects.push("Arcane Armor ends");
  if (state.maps?.length) effects.push("The magical maps vanish");
  if (state.companions?.some(ally => ally.kind === "defender")) effects.push("Your Steel Defender vanishes");
  if (state.companions?.some(ally => ally.kind === "companion")) effects.push("Your Reanimated Companion dies");
  return effects;
}

/** On an Armorer the extra place can only house armor. The oldest copy goes first. */
export function displaced(items: PcInventoryRow[], owner: Artificer, next: { armor: boolean }) {
  const held = replicas(items);
  const lost: PcInventoryRow[] = [];
  while (held.length && !withinLimit([...held, next], owner.limit, owner.extraArmor)) lost.push(held.shift()!.row);
  return lost;
}

function touched(draft: Workshop, rowId: string) {
  const row = draft.row(rowId);
  const copy = row.copy?.artificer;
  requireAction(copy?.kind === "replica", "Choose an item you made with Replicate Magic Item.");
  return { row, copy };
}

function replica(draft: Workshop, action: Extract<ItemAction, { type: "replicate" | "transmute" }>) {
  const { owner, state, sheet } = draft;
  const plan = knownPlans(sheet.build).find(candidate => candidate.key === action.plan && candidate.from <= owner.level);
  const item = draft.options.artificer?.items.find(candidate => candidate.id === action.itemId);
  requireAction(item && plan && planFits(plan, item), "Choose an available printing of a plan you know.");
  const armor = isArmor(item.category);
  let attuned = false;
  let made = sheet.revisions.inventory + 1;
  let days: number | undefined;
  let removed = "";
  if (action.type === "replicate") {
    draft.requireLongRest();
    const today = state.made ?? [];
    requireAction(!today.some(entry => entry.plan === plan.key), "You already created an item with this plan at this rest.");
    state.made = [...today, { plan: plan.key, armor }];
    requireAction(withinLimit(state.made, owner.limit, owner.extraArmor), "No eligible creation remains at this rest.", "resource");
    const lost = displaced(draft.items, owner, { armor });
    for (const row of lost) draft.remove(row.rowId);
    if (lost.length) removed = ` ${lost.map(row => row.name).join(", ")} vanished. Leave any contents in place.`;
    if (action.attune) {
      requireAction(item.attunement && (!item.attunement.prerequisite || action.prerequisiteMet), "Meet the attunement prerequisite first.");
      const worn = draft.items.filter(row => row.copy?.attuned);
      requireAction(worn.length < sheet.calculated.attunement.limit && !worn.some(row =>
        row.itemId === item.id || draft.options.itemRules?.get(row.rowId)?.attunement?.identity === String(item.id)),
      "The attunement limit or duplicate-item rule prevents this attunement.");
      attuned = true;
    }
  } else {
    const { copy, row } = touched(draft, action.rowId);
    requireAction(row.itemId !== item.id, "Transmute into a different item.");
    draft.use("transmute-magic-item");
    draft.remove(row.rowId);
    requireAction(withinLimit([...replicas(draft.items), { armor }], owner.limit, owner.extraArmor), "Your additional Armorer item must be armor.");
    made = copy.made;
    days = copy.days;
    removed = ` Replaced ${row.name}.`;
  }
  const copy: Replica = { kind: "replica", plan: plan.key, made, rarity: item.rarity, armor, ...(days && { days }) };
  draft.add({ name: item.name, itemId: item.id, copy: { artificer: copy, ...(attuned && { attuned: true }) } });
  state.last = `${item.name} added to Gear${attuned ? " and attuned" : ""}.${removed}`;
}

export function gearAction(draft: Workshop, action: ItemAction) {
  const { state, sheet, owner } = draft;
  switch (action.type) {
    case "tinker": {
      requireAction(TINKER_ITEMS.includes(action.item), "Choose a Tinker's Magic item.");
      draft.use("tinker-s-magic");
      const item = draft.options.artificer?.items.find(row => row.name === action.item && row.source === "XPHB");
      draft.add({ name: action.item, ...(item && { itemId: item.id }), copy: { artificer: { kind: "tinker" } } });
      state.last = `${action.item} added to Gear until your next Long Rest.`;
      break;
    }
    case "replicate":
    case "transmute":
      replica(draft, action);
      break;
    case "charge": {
      const { row } = touched(draft, action.rowId);
      const charges = row.copy?.charges;
      requireAction(owner.has("Magic Item Tinker") && charges && charges.current < charges.max, "Choose a replica with missing charges.");
      const current = Math.min(charges.max, charges.current + draft.slot(action.slot));
      const copy = { ...row.copy, charges: { ...charges, current } };
      const capacity = draft.options.itemRules?.get(row.rowId)?.chargeCapacity;
      draft.items = draft.items.map(item => item !== row ? item : { ...item, copy:
        current === capacity && capacity === charges.max ? { ...copy, charges: undefined } : copy });
      const restored = current - charges.current;
      state.last = `${row.name} regained ${restored} charge${restored === 1 ? "" : "s"} · ${current}/${charges.max}.`;
      break;
    }
    case "drain": {
      const { row, copy } = touched(draft, action.rowId);
      requireAction(copy.rarity === "common" || copy.rarity === "uncommon" || copy.rarity === "rare", "Drain a Common, Uncommon or Rare replica.");
      draft.use("drain-magic-item");
      state.drainedSlot = copy.rarity === "common" ? 1 : 2;
      draft.remove(row.rowId);
      state.last = `${row.name} vanished. One level ${state.drainedSlot} slot lasts until your next Long Rest.`;
      break;
    }
    case "refuel": {
      const row = draft.row(action.rowId);
      const ring = draft.options.artificer?.items.find(item => item.id === row.itemId && item.plans.includes("spell-refueling-ring"));
      requireAction(ring && row.equipped && row.copy?.attuned && !state.refueled?.includes(action.rowId), "Wear an attuned Spell-Refueling Ring with its use remaining.");
      const level = draft.slot(action.slot, true);
      state.refueled = [...state.refueled ?? [], action.rowId];
      state.last = `Recovered a level ${level} slot. This ring regains its use at dawn.`;
      break;
    }
    case "cheatDeath": {
      requireAction(owner.has("Soul of Artifice") && (!draft.persistent || sheet.vitals.currentHp === 0) && action.rows.length > 0,
        "Cheat Death requires dropping to 0 HP without dying outright.");
      for (const id of action.rows) {
        const { copy } = touched(draft, id);
        requireAction(copy.rarity === "uncommon" || copy.rarity === "rare", "Choose only Uncommon or Rare replicas.");
        draft.remove(id);
      }
      const hp = action.rows.length * 20;
      state.last = `Disintegrated ${action.rows.length} replicas for ${hp} HP.`;
      draft.heal(hp, true);
      break;
    }
    case "death":
    case "day": {
      const held = replicas(draft.items);
      const effects = action.type === "death" ? deathEffects(owner, state) : [];
      const expiry = new Map<string, number>();
      if (action.type === "death") {
        requireAction(held.length || effects.length, "No creations end on your death.");
        for (const { rowId, days } of action.expiry) expiry.set(rowId, days);
        requireAction(action.expiry.length === held.length && held.every(({ row }) => expiry.has(row.rowId)), "Roll 1d4 days for each replica.");
        delete state.maps;
        if (owner.has("Arcane Armor")) {
          state.armor = null;
          delete state.stature;
          delete state.flight;
          draft.play.tempHp = afterFieldEnds(draft.play);
          delete state.field;
          delete state.fieldOnReset;
        }
        const companion = state.companions?.find(ally => ally.kind === "companion");
        if (companion) effects.push(allyStats(companion, owner, draft.casting).burst!);
        if (state.companions?.some(ally => ally.kind === "defender")) state.builtDefender = true;
        state.companions = state.companions?.filter(ally => ally.kind !== "defender" && ally.kind !== "companion");
        if (held.length) effects.push("Each replica's remaining days are shown in Plans");
      } else {
        requireAction(held.some(row => row.days), "No created items are expiring.");
        effects.push("Advanced replica expiry by one day");
      }
      const vanished: string[] = [];
      if (held.length) draft.items = draft.items.flatMap(row => {
        const copy = row.copy?.artificer;
        if (copy?.kind !== "replica") return [row];
        const days = action.type === "death" ? Math.min(copy.days ?? 4, expiry.get(row.rowId)!) : copy.days && copy.days - 1;
        if (days !== 0) return [{ ...row, copy: { ...row.copy, artificer: { ...copy, days } } }];
        vanished.push(row.name);
        return [];
      });
      if (vanished.length) effects.push(`Vanished · ${vanished.join(", ")}. Leave any contents in place`);
      state.last = effects.join(" · ");
      break;
    }
  }
}
