import type { PaladinCast, PaladinState, PaladinStrike, SmiteRider } from "shared/DTO/pcSheets/paladin.js";
import type { PcPlayState, PcSpellView } from "shared/DTO/pcSheets/types.js";
import { castPaladinSpell, paladinMagic, revisedSpell } from "./casting.js";
import { breakPeace } from "./capstone.js";
import { incapacitated, paladinConditions, paladinPool } from "./state.js";
import { refuse, use, type PaladinPlan, type PaladinUse, type Refusal } from "./use.js";

export const SMITES = {
  "Divine Smite": { level: 1, die: 8, damage: "radiant", object: true },
  "Searing Smite": { level: 1, die: 6, damage: "fire", object: true },
  "Thunderous Smite": { level: 1, die: 6, damage: "thunder", object: true },
  "Wrathful Smite": { level: 1, die: 6, damage: "necrotic", object: false },
  "Shining Smite": { level: 2, die: 6, damage: "radiant", object: false },
  "Blinding Smite": { level: 3, die: 8, damage: "radiant", object: false },
  "Staggering Smite": { level: 4, die: 6, damage: "psychic", object: false },
  "Banishing Smite": { level: 5, die: 10, damage: "force", object: false },
} as const;
export type Smite = keyof typeof SMITES;
const names = Object.keys(SMITES) as Smite[];
export const smiteOf = (spell: PcSpellView) => names.find(name => revisedSpell(spell, name, SMITES[name].level));

export function smiteDice(name: Smite, rank: number, foe: PaladinStrike["foe"], critical: boolean) {
  const extra = name === "Divine Smite" ? 1 + Number(foe === "fiend" || foe === "undead") : Number(name === "Thunderous Smite");
  const count = (name === "Banishing Smite" ? 5 : rank + extra) * (critical ? 2 : 1);
  const { die, damage } = SMITES[name];
  return { count, die, damage, text: `${count}d${die} ${damage}` };
}

function smiteEffect(name: Smite, rank: number, dc: number, object: boolean) {
  switch (name) {
    case "Divine Smite": return;
    case "Searing Smite": return { detail: `${rank}d6 fire at turn start, then Constitution DC ${dc} ends it`, rounds: 10 };
    case "Thunderous Smite": return { detail: `Audible for 300 ft.${object ? "" : ` Strength DC ${dc} or push 10 ft. and knock Prone.`}`, rounds: 0 };
    case "Wrathful Smite": return { detail: `Wisdom DC ${dc} or Frightened, repeat at turn end`, rounds: 10 };
    case "Shining Smite": return { detail: "Bright light 5 ft., advantage to hit, no benefit from Invisible", rounds: 10, focus: true };
    case "Blinding Smite": return { detail: `Blinded, Constitution DC ${dc} at turn end ends it`, rounds: 10 };
    case "Staggering Smite": return { detail: `Wisdom DC ${dc} or Stunned through the end of your next turn`, rounds: 2 };
    case "Banishing Smite": return { detail: `If reduced to 50 HP or less, Charisma DC ${dc} or banished and Incapacitated`, rounds: 10, focus: true };
  }
}

export function sustain(state: PaladinState, name: string, effect: Omit<NonNullable<PaladinState["spells"]>[number], "name">) {
  const others = (state.spells ?? []).filter(spell => !(effect.focus && spell.focus) && spell.name !== name);
  state.spells = [...others.slice(-99), { name, ...effect }];
}

export function divineFavor(context: PaladinUse, payment: PaladinCast): PaladinPlan {
  const paid = castPaladinSpell(context, payment, spell => revisedSpell(spell, "Divine Favor", 1));
  if ("ok" in paid) return paid;
  const detail = "+1d4 radiant on weapon hits for 1 minute";
  sustain(context.state, "Divine Favor", { detail, rounds: 10 });
  return use(context, { rule: "casting", title: "Divine Favor", timing: "bonus action", lines: [detail], play: paid.play, cast: paid.cast });
}

const normalized = (name: string) => name.trim().toLowerCase();

function riderEffect(context: PaladinUse, target: string, rider: SmiteRider, lines: string[], play: PcPlayState): PcPlayState | Refusal {
  const { paladin, sheet, state } = context;
  const { dc } = paladinMagic(sheet, paladin);
  if (!paladin.traits[rider.kind]) return refuse("This oath does not grant that Smite option.");
  if (rider.kind !== "inspiring" && !paladin.traits.elemental) return refuse("Elemental Smite is unavailable.");
  switch (rider.kind) {
    case "inspiring": {
      const total = rider.rolled + paladin.entry.level;
      const allocated = rider.shares.reduce((sum, share) => sum + share.hp, 0);
      const names = new Set(rider.shares.map(share => share.self ? "" : normalized(share.name)));
      if (names.size !== rider.shares.length || rider.shares.some(row => row.feet > 30 || row.self && row.feet !== 0)) {
        return refuse("Choose each recipient once, within 30 ft.");
      }
      if (total !== allocated) return refuse(`Divide exactly ${total} temporary HP among the recipients.`);
      const mine = rider.shares.find(share => share.self);
      const personal = sheet.context.authority.kind === "persistent";
      if (rider.shares.some(share => share.temporary && !(share.self && personal && play.tempHp > 0))) {
        return refuse("Only choose for your own existing temporary HP, outside a live encounter.");
      }
      if (mine && personal && play.tempHp > 0 && !mine.temporary) return refuse("Choose whether to keep or replace your temporary HP.");
      for (const share of rider.shares) {
        if (share.temporary === "keep") lines.push(`You · kept ${play.tempHp} temporary HP instead of taking ${share.hp}`);
        else lines.push(`${share.self ? "You" : share.name} · ${share.hp} temporary HP`);
      }
      if (mine && personal) return mine.temporary === "keep" ? play : { ...play, tempHp: mine.hp };
      if (mine) lines.push("Use the board to apply your temporary HP.");
      break;
    }
    case "dao":
      lines.push(`${target} · Grappled (escape DC ${dc}) and Restrained while grappled`);
      break;
    case "djinni":
      if (!rider.visible || !rider.unoccupied || rider.feet > 30) return refuse("Choose a visible unoccupied space within 30 ft.");
      state.effects = { ...state.effects, djinni: { rounds: 2, detail: "Through the end of your next turn" } };
      lines.push(`Teleport ${rider.feet} ft. · Resist physical damage and ignore Grappled, Prone and Restrained through the end of your next turn`);
      break;
    case "efreeti":
      if (!rider.visible || rider.second.feet > 30 || normalized(rider.second.name) === normalized(target)) {
        return refuse("Choose a different creature you see within 30 ft. of you.");
      }
      lines.push(`${target} and ${rider.second.name} · 2d4 fire each`);
      break;
    case "marid": {
      const names = [target, ...rider.others.map(row => row.name)];
      if (new Set(names.map(normalized)).size !== names.length || rider.others.some(row => row.feet > 10)) {
        return refuse("Choose distinct additional creatures within 10 ft. of you.");
      }
      lines.push(`${names.join(", ")} · Strength DC ${dc} or push 15 ft. away and knock Prone`);
      break;
    }
  }
  return play;
}

/** The weapon hit, its class dice, spell payment, damage and optional Channel cost resolve together. */
export function strike(context: PaladinUse, action: PaladinStrike): PaladinPlan {
  const { sheet, paladin, state } = context;
  const { hit, target, foe, critical, rider, radiant } = action;
  if (incapacitated(paladinConditions(sheet))) return refuse("You cannot attack while Incapacitated.");
  const eligible = hit !== "ranged";
  if (action.fromAttack && (!action.cast || !state.hit || state.hit.hit !== hit || state.hit.critical !== critical
    || state.hit.target !== target || (state.hit.foe === "object") !== (foe === "object"))) {
    return refuse("That attack changed. Select the hit you are resolving.");
  }
  const lines: string[] = [];
  if (!action.fromAttack && paladin.traits.emissary && foe !== "object") {
    if (target === "Current target") return refuse("Name this creature to track Emissary of Redemption until your Long Rest.");
    breakPeace(state, target);
    lines.push(`Emissary of Redemption suspended against ${target}`);
  }
  if (!action.fromAttack && paladin.traits.radiant && eligible) lines.push(`Radiant Strikes · ${critical ? 2 : 1}d8 radiant`);
  if (!action.fromAttack && hit !== "unarmed" && state.spells?.some(spell => spell.name === "Divine Favor")) lines.push(`Divine Favor · ${critical ? 2 : 1}d4 radiant`);
  if (!action.fromAttack && state.spells?.some(spell => spell.focus && spell.name === "Crusader's Mantle")) {
    lines.push(`Crusader's Mantle · ${critical ? 2 : 1}d4 radiant`);
  }
  if (!action.cast) {
    if (rider || radiant !== undefined) return refuse("This effect needs a spell.");
    if (!lines.length) return refuse("No Paladin damage applies to that hit.");
    return use(context, { rule: paladin.traits.radiant && eligible ? "radiant" : "casting", title: `Hit · ${target}`, lines });
  }
  if (!eligible) return refuse("Smite requires a hit with a Melee weapon or an Unarmed Strike.");
  const paid = castPaladinSpell(context, action.cast, spell => !!smiteOf(spell));
  if ("ok" in paid) return paid;
  const { cast, spell } = paid;
  const name = smiteOf(spell)!;
  if (foe === "object" && !SMITES[name].object) return refuse("That Smite requires a creature.");
  const dice = smiteDice(name, cast.castLevel, foe, critical);
  lines.unshift(`${target} · ${dice.text}${critical ? " (critical)" : ""}`);
  const effect = smiteEffect(name, cast.castLevel, cast.dc ?? paladinMagic(sheet, paladin).dc, foe === "object");
  if (effect) {
    lines.push(effect.detail);
    if (effect.rounds) sustain(state, `${name} · ${target}`, effect);
    if (effect.focus) lines.push("Concentration · up to 1 minute");
  }
  let play = paid.play;
  if (rider) {
    if (name !== "Divine Smite") return refuse("The oath rider requires Divine Smite.");
    const result = riderEffect(context, target, rider, lines, play);
    if ("ok" in result) return result;
    play = result;
    if (!context.devout) lines.push("Spent 1 Channel Divinity");
  }
  if (name === "Divine Smite" && paladin.traits.smiteProtection) {
    state.effects = { ...state.effects, smiteProtection: { rounds: 1 } };
    lines.push("Half cover in your aura until your next turn starts");
  }
  const hands = paladinPool(sheet, paladin, "hands");
  if (radiant !== undefined) {
    if (!paladin.traits.infusion || dice.damage !== "radiant" || radiant < dice.count || radiant > dice.count * dice.die) {
      return refuse("Enter only the radiant damage rolled for the spell.");
    }
    const amount = Math.min(radiant, hands?.spent ?? 0);
    if (amount && hands) {
      const restored = context.planPool({ ...sheet, play }, { kind: "restorePool", poolId: hands.id, amount, expected: sheet.revisions });
      if ("ok" in restored) return restored;
      play = restored.change.play ?? play;
      lines.push(`Infusion of Light · restored ${amount} Lay on Hands points`);
    }
  }
  const result = use(context, {
    rule: name === "Divine Smite" && paladin.traits.smite ? "smite" : "casting", title: name, timing: "bonus action",
    lines, play, cast, ...(rider && { cost: { pool: rider.kind } }),
  });
  if (!("ok" in result) && rider?.kind === "inspiring" && rider.shares.some(row => row.temporary === "replace")) {
    result.change.replacedTempHp = true;
  }
  return result;
}
