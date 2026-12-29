import type { PaladinCast, PaladinState } from "shared/DTO/pcSheets/paladin.js";
import type { PcSheet, PcSheetCommand, PcSpellView } from "shared/DTO/pcSheets/types.js";
import { castPaladinSpell, paladinSpells, revisedSpell } from "./casting.js";
import { sustain } from "./strike.js";
import { ebonSpell } from "./ebonCasting.js";
import { deathKnight, paladinOf } from "./traits.js";
import { refuse, use, type PaladinUse } from "./use.js";

const auras = [
  { name: "Crusader's Mantle", level: 3, rounds: 10, detail: "Add 1d4 radiant damage to hits with weapons and Unarmed Strikes." },
  { name: "Aura of Life", level: 4, rounds: 100, detail: "Resist necrotic damage. Maximum HP cannot be reduced. An ally at 0 HP regains 1 HP at turn start." },
  { name: "Aura of Purity", level: 4, rounds: 100, detail: "Resist poison damage. Advantage on saves against effects involving Blinded, Charmed, Deafened, Frightened, Paralyzed, Poisoned or Stunned." },
  { name: "Circle of Power", level: 5, rounds: 100, detail: "Advantage on saves against spells and magic. Take no damage on a successful save for half." },
] as const;

export const spellAura = (spell: PcSpellView) => auras.find(row => revisedSpell(spell, row.name, row.level));

/** Each of these emanations is centered on its caster, reaches 30 feet independently of Aura Expansion,
 * and needs Concentration. Never count the same benefit twice. */
export function activeSpellAura(state: PaladinState) {
  const active = state.spells?.find(row => row.focus);
  return active && auras.find(row => row.name === active.name);
}

export function castSpellAura(context: PaladinUse, cast: PaladinCast, swift?: boolean) {
  if (swift && !(context.paladin.traits.elder && context.state.effects?.elder)) return refuse("Swift Spells requires Elder Champion.");
  const paid = castPaladinSpell(context, cast, spell => !!spellAura(spell));
  if ("ok" in paid) return paid;
  const aura = spellAura(paid.spell)!;
  const detail = `30 ft. · ${aura.detail}`;
  sustain(context.state, aura.name, { rounds: aura.rounds, focus: true, detail });
  return use(context, { rule: "casting", title: aura.name, timing: swift ? "bonus action" : "action",
    lines: [detail, `Concentration · ${aura.rounds / 10} min`], play: paid.play, cast: paid.cast });
}

/** A normal Cast has every input needed for these self-centered spells. Other sources and custom
 * printings retain their own casting terms. Both routes use the same authoritative slot and action. */
export function paladinAuraCommand(sheet: PcSheet, request: PcSheetCommand): PcSheetCommand {
  if (request.kind !== "cast" && request.kind !== "paladin") return request;
  // A duration only Fey Reinforcements offers stays on the request, for the planner to refuse.
  if (request.kind === "cast" && request.feyMinute) return request;
  const cast = request.kind === "cast" ? request
    : request.action.kind === "swift" && !request.action.devout ? request.action.cast : undefined;
  if (!cast || cast.plantGrowth || (cast.payment.kind !== "slot" && cast.payment.kind !== "freeUse")) return request;
  const paladin = paladinOf(sheet.build);
  if (!paladin?.traits.casting || !sheet.context.capabilities.commands.includes("paladin")) return request;
  const { sourceId, spellId, payment } = cast;
  const spell = paladinSpells(sheet, paladin).find(row => row.sourceId === sourceId && row.id === spellId);
  if (!spell) return request;
  const selected: PaladinCast = { sourceId, spellId, payment,
    ...cast.artificer && { artificer: { revision: sheet.inventory.revision, ...cast.artificer } } };
  if (request.kind === "cast" && deathKnight(paladin.entry) && ebonSpell(spell) === "Vampiric Blood") {
    return { kind: "paladin", expected: request.expected, action: {
      kind: "ebonSpell", cast: selected, targets: [],
    } };
  }
  if (!spellAura(spell)) return request;
  return { kind: "paladin", expected: request.expected, action: {
    kind: "spellAura", cast: selected, ...(request.kind === "paladin" && { swift: true }),
  } };
}
