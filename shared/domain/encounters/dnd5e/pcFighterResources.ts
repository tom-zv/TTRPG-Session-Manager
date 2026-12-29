import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import { PC_EFFECT_MARK, type PcBuild, type PcClass, type PcOrigin, type PcPoolDefinition, type PcPoolId, type PcSheet, type PcSpellView } from "shared/DTO/pcSheets/types.js";
import { PC_SPELL_POOL, pcSpellMarks } from "./pcSpellGrants.js";

export const FIGHTER_USE_MARK = PC_EFFECT_MARK + "fighterUse=";

export const FIGHTER_USES = ["archer", "ammunition", "master", "superiority", "enemy", "relentless",
  "psi", "psiTce", "psiDice", "psiDiceTce", "psiUse", "psiUseTce", "telekinesis", "telekinesisTce",
  "soulknife", "soulknifeTce", "soulknifeDice", "soulknifeDiceTce", "soulknifeUse", "soulknifeUseTce",
  "shaman", "totem", "berserker", "intimidating", "zealot", "zealous"] as const;
export type FighterUse = typeof FIGHTER_USES[number];

export function fighterUseMarks(option: PcCatalogOptionDetail): string[] {
  const rule = option.metadata.fighterUse;
  return rule && option.origin === "imported" ? [FIGHTER_USE_MARK + rule] : [];
}

const holds = (origin: PcOrigin | undefined, rule: FighterUse) => origin?.applied?.includes(FIGHTER_USE_MARK + rule);
const has = (build: PcBuild, owner: PcClass, rule: FighterUse) =>
  build.features.some(feature => feature.classId === owner.id && holds(feature.source, rule));

/** Resolve the original grant, never a detached counter or a borrower of the same dice. */
function counter(build: PcBuild, owner: PcClass, rule: FighterUse, key: string): PcPoolDefinition | undefined {
  const matches = build.pools.filter(pool => pool.resourceKey === key && pool.scaling?.classId === owner.id
    && build.features.some(feature => feature.classId === owner.id && holds(feature.source, rule)
      && feature.poolIds?.includes(pool.id) && feature.source.catalogId === pool.source.catalogId));
  return matches.length === 1 ? matches[0] : undefined;
}

/** The class's own column, never a manual counter or another class's of the same name. */
function classCounter(build: PcBuild, owner: PcClass, key: string): PcPoolDefinition | undefined {
  const matches = build.pools.filter(pool => pool.resourceKey === key && pool.scaling?.classId === owner.id
    && pool.source.catalogId !== undefined && pool.source.catalogId === owner.origin.catalogId);
  return matches.length === 1 ? matches[0] : undefined;
}

export function pcRelentless(build: PcBuild, poolId: PcPoolId): boolean {
  return build.classes.some(owner => owner.level >= 15 && holds(owner.subclass, "master") && has(build, owner, "relentless")
    && counter(build, owner, "superiority", "superiority-dice")?.id === poolId);
}

export interface FighterExchange {
  payerId: PcPoolId;
  amount: 1 | 3;
  cost: string;
  repeat?: true;
}

const psionicPowers = new Map<string, number>([["telekinetic-movement", 3], ["psi-powered-leap", 7], ["bulwark-of-force", 15]]);

// WoW p. 58, XPHB pp. 54 and 57: one Rage, no action, restores the use for later. The Shaman's class grants its totem.
const rageUses = new Map<string, { level: number; owner: FighterUse; use: FighterUse }>([
  ["primal-knowledge-totem", { level: 3, owner: "shaman", use: "totem" }],
  ["intimidating-presence", { level: 14, owner: "berserker", use: "intimidating" }],
  ["zealous-presence", { level: 10, owner: "zealot", use: "zealous" }],
]);

function psiDice(build: PcBuild, owner: PcClass) {
  const tce = holds(owner.subclass, "psiTce");
  if (owner.level < 3 || !(tce || holds(owner.subclass, "psi"))) return;
  return counter(build, owner, tce ? "psiDiceTce" : "psiDice", "psionic-energy-dice");
}

/** A marked TCE allowance with no matching dice must not fall through to an ordinary spend. */
export function pcRegainDie(build: PcBuild, allowanceId: PcPoolId) {
  const allowance = build.pools.find(pool => pool.id === allowanceId && pool.resourceKey === "regain-psionic-die");
  if (!allowance) return;
  const owner = build.classes.find(entry => entry.id === allowance.scaling?.classId);
  if (!owner) return;
  const rule = holds(owner.subclass, "soulknifeTce") ? "soulknifeDiceTce" : holds(owner.subclass, "psiTce") ? "psiDiceTce" : undefined;
  if (!rule || counter(build, owner, rule, "regain-psionic-die")?.id !== allowanceId) return;
  const dice = counter(build, owner, rule, "psionic-energy-dice");
  return owner.level >= 3 && dice && dice.source.catalogId === allowance.source.catalogId ? dice.id : null;
}

/** The subclass owns the spell's free cast. Telekinetic Master doesn't have a second counter. */
function telekinesisOwner(build: PcBuild, pool: PcPoolDefinition, spellId?: PcSpellView["id"]) {
  if (!pool.id.startsWith(PC_SPELL_POOL)) return;
  return build.classes.find(owner => owner.level >= 18 && owner.subclass && owner.subclass.catalogId === pool.source.catalogId
    && has(build, owner, holds(owner.subclass, "psiTce") ? "telekinesisTce" : "telekinesis")
    && pcSpellMarks(owner.subclass).some(mark => mark.level === 18 && (!spellId || mark.id === spellId) && build.spellSources.some(source =>
      source.spells.some(spell => spell.id === mark.id && spell.freeUsePoolId === pool.id))));
}

/** TCE pays for another casting, through the same cast planner as the free use. */
export function pcTelekinesisDie(sheet: PcSheet, spell: PcSpellView) {
  if (!spell.freeUsePoolId || spell.binding) return;
  if (!sheet.calculated.pools.find(entry => entry.id === spell.freeUsePoolId)?.spent) return;
  const pool = sheet.build.pools.find(entry => entry.id === spell.freeUsePoolId);
  const owner = pool && telekinesisOwner(sheet.build, pool, spell.id);
  if (owner && holds(owner.subclass, "psiTce")) return psiDice(sheet.build, owner)?.id;
}

/** The pressed counter chooses the feature. Only its own class can supply the payment. */
export function pcFighterExchange(build: PcBuild, poolId: PcPoolId): FighterExchange | undefined {
  const pool = build.pools.find(entry => entry.id === poolId);
  if (!pool) return;
  const owner = pool.scaling ? build.classes.find(entry => entry.id === pool.scaling?.classId) : telekinesisOwner(build, pool);
  if (!owner) return;
  if (owner.level >= 7 && holds(owner.subclass, "archer") && counter(build, owner, "ammunition", "magical-ammunition")?.id === poolId) {
    const wind = classCounter(build, owner, "second-wind");
    if (wind) return { payerId: wind.id, amount: 1, cost: "Second Wind" };
  }
  if (owner.level >= 7 && holds(owner.subclass, "master") && counter(build, owner, "enemy", "know-your-enemy")?.id === poolId) {
    const dice = counter(build, owner, "superiority", "superiority-dice");
    if (dice) return { payerId: dice.id, amount: 1, cost: "Superiority Die" };
  }
  const key = pool.resourceKey;
  const rage = key && rageUses.get(key);
  if (key && rage) {
    const granted = rage.owner === "shaman" ? owner.origin : owner.subclass;
    if (owner.level < rage.level || !holds(granted, rage.owner) || counter(build, owner, rage.use, key)?.id !== poolId) return;
    const rages = classCounter(build, owner, "rages");
    return rages && { payerId: rages.id, amount: 1, cost: "Rage" };
  }
  if (key === "psychic-veil" || key === "rend-mind") {
    const tce = holds(owner.subclass, "soulknifeTce");
    if (!tce && !holds(owner.subclass, "soulknife")) return;
    const rend = key === "rend-mind";
    if (owner.level < (rend ? 17 : 13) || counter(build, owner, tce ? "soulknifeUseTce" : "soulknifeUse", key)?.id !== poolId) return;
    const dice = counter(build, owner, tce ? "soulknifeDiceTce" : "soulknifeDice", "psionic-energy-dice");
    if (!dice) return;
    return { payerId: dice.id, amount: rend ? 3 : 1, cost: rend ? "Psionic Energy Dice" : "Psionic Energy Die", ...(tce && { repeat: true }) };
  }
  const tce = holds(owner.subclass, "psiTce");
  const level = key && psionicPowers.get(key);
  if ((key && level && owner.level >= level && counter(build, owner, tce ? "psiUseTce" : "psiUse", key)?.id === poolId)
    || (!pool.scaling && !tce)) {
    const dice = psiDice(build, owner);
    if (dice) return { payerId: dice.id, amount: 1, cost: "Psionic Energy Die", ...(tce && { repeat: true }) };
  }
}
