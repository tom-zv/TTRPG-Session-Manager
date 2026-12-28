import type { CapstoneAction, PaladinCapstone, PaladinState } from "shared/DTO/pcSheets/paladin.js";
import type { PcSheet, PcSpellView } from "shared/DTO/pcSheets/types.js";
import { paladinMagic, revisedSpell } from "./casting.js";
import { incapacitated, paladinConditions, paladinPool } from "./state.js";
import { PALADIN_TRAITS } from "./traits.js";
import { refuse, use, type PaladinPlan, type PaladinUse } from "./use.js";

interface Manifestation {
  rounds: number;
  description: string;
  slot?: "restore" | "activate";
}
export const capstone: Record<PaladinCapstone, Manifestation> = {
  horsemen: { rounds: 100, slot: "restore", description: "Choose any Runic Power or Runic Mastery effect. Spend a level 4 slot to restore Runic Mastery." },
  nimbus: { rounds: 100, slot: "restore", description: "Sunlight in your aura. Advantage on saves a Fiend or Undead forces you to make. Enemies take radiant damage at turn start." },
  legend: { rounds: 100, slot: "restore", description: "Advantage on Charisma checks. Turn a weapon miss into a hit once on your turn, or use a reaction to reroll a failed save." },
  elder: { rounds: 10, slot: "restore", description: "Regain 10 HP at turn start. Cast action spells as bonus actions. Enemies in the aura have disadvantage on saves against your spells and Channel Divinity." },
  angel: { rounds: 100, slot: "restore", description: "Fly 60 ft. and hover. Enemies starting in the aura save against fear. Attacks against those frightened this way have Advantage." },
  scion: { rounds: 100, slot: "restore", description: "Fly 60 ft. and hover. Use Minor Wish as a reaction to turn a failed D20 Test into a success." },
  deliverance: { rounds: 100, slot: "restore", description: "Sunlight fills your aura. Bloodied allies in it regain HP at turn start." },
  exalted: { rounds: 600, description: "Resist nonmagical weapon damage (bludgeoning, piercing, slashing). Advantage on Wisdom saves for you and allies within 30 ft. Those allies also have Advantage on death saves. Ends on death or Incapacitation." },
  invincible: { rounds: 10, description: "Resist all damage. One more attack per Attack action on your turn. Critical on 19–20 with melee weapon attacks." },
  bulwark: { rounds: 10, slot: "activate", description: "Truesight 120 ft. Advantage to hit Aberrations, Celestials, Elementals, Fey and Fiends. A damaging hit can banish a creature." },
  dread: { rounds: 10, description: "Dim bright light within 30 ft. Choose who shares your shadow. Enemies frightened by you take 4d10 psychic damage at turn start. Shadows can attack as a bonus action." },
};

export function levelFiveSlots(sheet: PcSheet) {
  return sheet.calculated.pools.filter(pool => (pool.kind === "slot" || pool.kind === "pact") && pool.slotLevel === 5 && !pool.slotFor && pool.current > 0);
}

function manifest(context: PaladinUse, action: Extract<CapstoneAction, { kind: "capstone" }>): PaladinPlan {
  const { sheet, paladin } = context;
  const { rule, slotId, mode } = action;
  const pool = paladinPool(sheet, paladin, rule);
  if (!pool) return refuse("No use of this oath power is linked to your class.", "resource");
  const { name } = PALADIN_TRAITS[rule];
  const { description, rounds, slot } = capstone[rule];
  const restore = mode === "restore";
  let play = sheet.play;
  if (slotId) {
    if (mode !== slot || pool.current) return refuse("Spend a slot only to regain an expended use of this power.");
    const selected = levelFiveSlots(sheet).find(entry => entry.id === slotId);
    if (!selected) return refuse("An unrestricted level 5 slot is required.", "resource");
    const paid = context.planPool(sheet, { kind: "spendPool", amount: 1, poolId: selected.id, expected: sheet.revisions });
    if ("ok" in paid) return paid;
    play = paid.change.play ?? play;
  }
  if (restore) {
    if (!slotId) return refuse("Choose a level 5 slot to restore this use.");
    return use(context, { rule, play, cost: { pool: rule, restore: true }, timing: "other", title: `Restore ${name}`, lines: ["Regained 1 use · Spent a level 5 slot"] });
  }
  const lines = [`${rounds / 10} min · ${slotId ? "Spent a level 5 slot" : "Once per Long Rest"}`, description];
  return use(context, { rule, play, effect: { rounds, detail: description }, lines, ...(!slotId && { cost: { pool: rule } }) });
}

export function actionSpell(spell: PcSpellView, castingTime?: (spell: PcSpellView) => string | undefined) {
  const timing = castingTime ? castingTime(spell) : spell.details?.castingTime;
  return spell.eligible && spell.prepared && !revisedSpell(spell, "Find Steed", 2) && /^\s*(?:1\s+)?action\b/i.test(timing ?? "");
}

export const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export function peacefulToward(state: PaladinState, name: string) {
  return !state.excluded?.some(entry => sameName(name, entry));
}

export function breakPeace(state: PaladinState, name: string) {
  if (peacefulToward(state, name)) state.excluded = [...state.excluded ?? [], name.trim()];
}

export function capstoneAction(context: PaladinUse, action: CapstoneAction): PaladinPlan {
  const { sheet, state, paladin } = context;
  const { effects } = state;
  switch (action.kind) {
    case "capstone": return manifest(context, action);
    case "swift": {
      const spell = sheet.calculated.spells.find(entry => entry.id === action.cast.spellId && entry.sourceId === action.cast.sourceId);
      if (!effects?.elder || !spell || action.cast.payment.kind === "ritual" || action.cast.plantGrowth === "enrichment" || !spell.prepared ||
        (context.castingTime || spell.details?.castingTime) && !actionSpell(spell, context.castingTime)) {
        return refuse("Choose a prepared spell with a casting time of one action during Elder Champion.");
      }
      const paid = context.planSpell(sheet, { kind: "cast", ...action.cast, expected: sheet.revisions });
      if ("ok" in paid) return paid;
      return use(context, { rule: "elder", title: "Swift Spells", timing: "bonus action", cast: paid.cast, play: paid.change.play,
        lines: [`${spell.name} · Cast as a bonus action`] });
    }
    case "legendHit": {
      if (!effects?.legend || !action.missed || incapacitated(paladinConditions(sheet))) return refuse("Miss with a weapon on your own turn during Living Legend.");
      return use(context, { rule: "legend", title: "Unerring Strike", timing: "other", oncePerTurn: true, lines: ["The missed attack hits. Resolve weapon damage and any Smite."] });
    }
    case "shadow": {
      if (!effects?.dread || action.target.feet > 30) return refuse("Choose a creature within Dread Lord’s 30 ft. aura.");
      const { cha, attack } = paladinMagic(sheet, paladin);
      const damage = `${action.result === "critical" ? 6 : 3}d10 ${cha < 0 ? "−" : "+"} ${Math.abs(cha)} necrotic`;
      return use(context, { rule: "dread", title: "Shadow attack", timing: "bonus action",
        lines: [`${action.target.name} · Melee spell attack ${attack < 0 ? "" : "+"}${attack} · ${action.result === "miss" ? "Miss" : damage}`] });
    }
    case "banish": {
      const { damaged, creature, native, saved } = action;
      if (!effects?.bulwark || !damaged) return refuse("First hit and deal damage to this creature during Mortal Bulwark.");
      if (state.protectedFromBanishment?.some(entry => sameName(entry.name, creature))) return refuse("This creature already saved in the last 24 hours.");
      if (saved) state.protectedFromBanishment = [...state.protectedFromBanishment ?? [], { name: creature.trim(), rounds: 14400 }];
      const outcome = saved ? "Saved · Immune to this banishment for 24 hours" : native ? "Already on its native plane" : "Banished to its native plane";
      return use(context, { rule: "bulwark", timing: "other", title: "Banishment", lines: [`${creature} · Charisma DC ${paladinMagic(sheet, paladin).dc} · ${outcome}`] });
    }
    case "emissary": {
      const { creature, damage, event } = action;
      if (event === "aggression") {
        breakPeace(state, creature);
        return use(context, { rule: "emissary", lines: [`No protection against ${creature} until your Long Rest`] });
      }
      if (damage === undefined || !peacefulToward(state, creature)) return refuse("No protection applies against this creature.");
      const taken = Math.floor(damage / 2);
      const lines = [`Resist ${creature}’s damage · Take ${taken}`];
      if (event === "hit") lines.push(`${creature} · ${Math.floor(taken / 2)} radiant`);
      return use(context, { rule: "emissary", lines });
    }
  }
}
