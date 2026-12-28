import type { DeathKnightAction, EbonRune, PaladinState, Runeforging } from "shared/DTO/pcSheets/paladin.js";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { pcTotalLevel } from "../pcLevels.js";
import { attackWeapons, PALADIN_WEAPONS, weaponKey } from "./armory.js";
import { paladinMagic } from "./casting.js";
import { healingOutcome, healingRecipient } from "./healing.js";
import type { Paladin } from "./traits.js";
import { refuse, use, type PaladinPlan, type PaladinUse } from "./use.js";

export function runeWeapons(sheet: PcSheet, paladin: Paladin) {
  const held = attackWeapons(sheet, paladin).filter(row => !row.unarmed && !row.ranged);
  return [
    ...held.map(({ id, name }) => ({ id, name })),
    ...PALADIN_WEAPONS.filter(row => !row.ranged && !held.some(weapon => weapon.kind === row.name))
      .map(row => ({ id: weaponKey(row), name: row.name })),
  ];
}

export const runicEffect = (state: PaladinState, rune: EbonRune) =>
  !!state.forging?.inscribed && (state.forging.inscribed.rune === rune || !!state.effects?.horsemen);
export const wieldedRune = (state: PaladinState) => state.forging?.inscribed?.wielded ? state.forging.inscribed : undefined;

function coil(context: PaladinUse, action: Extract<DeathKnightAction, { kind: "deathCoil" }>): PaladinPlan {
  const { sheet, paladin, state } = context;
  const { dice, roll, result } = action;
  const { bonus, dc } = paladinMagic(sheet, paladin);
  if (dice < 1 || dice > bonus || roll < dice || roll > dice * 8) return refuse(`Spend 1–${bonus} Death Coil dice and enter the total rolled on them.`);
  const target = healingRecipient(state, action.target);
  if (!target || !action.visible || (target.kind === "other" && target.feet > 60)) return refuse("Choose a creature you see within 60 ft.");
  const improved = !!paladin.traits.improvedCoil;
  const cost = { pool: "coil", amount: dice } as const;
  const diceLine = `${dice}d8 · ${roll}`;
  if (result === "healed") {
    const undead = action.target.kind === "steed" ? state.steed?.type === "Undead" : target.kind !== "other" || action.undead;
    if (!undead) return refuse("Death Coil can heal only an Undead creature.");
    const outcome = healingOutcome(context, { target, hp: roll + (improved ? paladin.entry.level : 0) }, "pulse");
    if ("ok" in outcome) return outcome;
    if (action.target.kind === "steed" && state.steed) state.steed = { ...state.steed, hp: state.steed.hp + outcome.restored };
    if (target.kind === "board") outcome.lines.push("Apply the healing on the encounter board.");
    return use(context, { rule: "coil", cost, ...outcome, lines: [diceLine, ...outcome.lines] });
  }
  if (action.target.kind !== "other") return refuse("Name the creature making the Constitution save.");
  const damage = (result === "saved" ? Math.floor(roll / 2) : roll) + (improved ? bonus : 0);
  const lines = [diceLine, `${action.target.name} · CON DC ${dc} ${result} · ${damage} necrotic`];
  if (wieldedRune(state)?.rune === "Unholy") lines.push("Ignore necrotic resistance");
  return use(context, { rule: "coil", cost, lines });
}

function forge(context: PaladinUse, forging: Runeforging, lines: string[], hp: number, temporary?: "keep" | "replace"): PaladinPlan {
  const { sheet, state } = context;
  const personal = sheet.context.authority.kind === "persistent";
  if (Boolean(hp && personal && sheet.play.tempHp) !== !!temporary) {
    return refuse("Choose whether to take the Blood rune's temporary HP or keep your current ones.");
  }
  let play = sheet.play;
  if (hp) {
    if (personal && temporary !== "keep") play = { ...play, tempHp: hp };
    lines.push(temporary === "keep" ? `Kept ${play.tempHp} temporary HP`
      : `${hp} temporary HP${personal ? "" : " · apply on the encounter board"}`);
  }
  state.forging = forging;
  const result = use(context, { rule: "runeforging", lines, play });
  if (!("ok" in result) && temporary === "replace") result.change.replacedTempHp = true;
  return result;
}

export function deathKnightAction(context: PaladinUse, action: DeathKnightAction): PaladinPlan {
  if (action.kind === "deathCoil") return coil(context, action);
  const { sheet, paladin, state } = context;
  const forging = { ...state.forging };
  const prior = forging.inscribed;
  const hp = Math.max(0, sheet.calculated.abilities.cha.modifier + paladin.entry.level);
  if (action.kind === "restBlood") {
    const offer = forging.bloodOffer;
    if (!offer || prior?.rune !== "Blood") return refuse("There is no Blood rune benefit to resolve.");
    delete forging.bloodOffer;
    return forge(context, forging, ["Blood · Long Rest"], offer, action.temporary);
  }
  if (action.kind === "blood") {
    if (wieldedRune(state)?.rune !== "Blood" || !action.reducedToZero) {
      return refuse("Reduce an enemy to 0 HP while wielding your Blood rune weapon.");
    }
    return forge(context, forging, [`Blood · ${action.enemy} reduced to 0 HP`], hp, action.temporary);
  }
  if (action.kind === "wield") {
    if (!prior || prior.wielded === action.wielded) return refuse("Select a different grip for your inscribed weapon.");
    forging.inscribed = { ...prior, wielded: action.wielded };
    return forge(context, forging, [`${prior.rune} · ${action.wielded ? "weapon drawn" : "weapon stowed"}`], 0);
  }
  const weapon = runeWeapons(sheet, paladin).find(row => row.id === action.weapon);
  if (!weapon || !action.held) return refuse("Choose a melee weapon you are holding.");
  const replace = prior && prior.rune !== action.rune;
  const move = !prior || prior.weapon !== action.weapon;
  if (!replace && !move) return refuse("This weapon already bears that rune.");
  if (move && !forging.transfer) return refuse("Finish a Long Rest to inscribe or transfer a rune.");
  if (replace) {
    const level = pcTotalLevel(sheet.build);
    if (forging.replaceAt !== level) return refuse("Gain a level to replace your rune.");
    forging.history = [...forging.history ?? [], { level, was: prior }];
    delete forging.replaceAt;
    delete forging.bloodOffer;
  }
  if (move) delete forging.transfer;
  forging.inscribed = { rune: action.rune, weapon: weapon.id, wielded: true };
  const benefit = (!prior || replace) && action.rune === "Blood" ? hp : 0;
  return forge(context, forging, [`${weapon.name} · ${action.rune} inscribed`], benefit, action.temporary);
}
