import { manual, minutes, repeat } from "../../encounterEffects/spellVariants.js";
import { area, effect, held, on, save } from "../spellRule.js";
import { action, bonusAction, charges, day, hour, lasts, part, summons, use, usesOne, type ItemUses } from "./shared.js";

const elemental = [use("Summon", summons(hour))];
const gem = [use("Break", { ...summons(hour), ...usesOne })];
const bag = [use("Pull out a creature", { ...summons(manual, "Acts right after you and obeys you, by a Bonus Action. Gone at the next dawn or at 0 HP."), note: "Three objects between dawns." })];
const figurine = (hours: number, text = "Reverts at 0 Hit Points or by a Magic action while touching it.") => [use("Animate", summons(minutes(hours * 60), text))];
const horn = (note: string) => [use("Blow", { ...summons(hour, "Immune to Charmed and Frightened. Take each off the board at 0 Hit Points."), note: `${note} Once in 7 days.` })];
const HORN = "Without its requirement they attack you; otherwise they are Friendly and obedient.";
const titans = ["animal lord", "blob of annihilation", "colossus", "elemental cataclysm", "empyrean", "kraken", "tarrasque"];

/** What brings a creature to the board. Its stat block is added by hand, and the effect keeps its time. */
export const summoners: ItemUses = {
  "named:baba yaga's dancing broom|xdmg": [use("Animate", summons(manual, "Command it within 30 feet while not Incapacitated. A Bonus Action reverts it and restores its Hit Points. At 0 Hit Points it is destroyed."))],
  "named:bag of tricks, gray|xdmg": bag, "named:bag of tricks, rust|xdmg": bag, "named:bag of tricks, tan|xdmg": bag,
  "named:bowl of commanding water elementals|xdmg": elemental, "named:brazier of commanding fire elementals|xdmg": elemental,
  "named:censer of controlling air elementals|xdmg": elemental, "named:stone of controlling earth elementals|xdmg": elemental,
  ...Object.fromEntries(["blue sapphire", "emerald", "red corundum", "yellow diamond"].map(stone => [`named:elemental gem, ${stone}|xdmg`, gem])),
  "named:efreeti bottle|xdmg": [use("Open", { ...action, note: "The Efreeti appears within 30 feet at the end of this turn. Roll a d10: on a 10 it grants Wish once and is gone.", steps: [held],
    effect: { ...lasts(hour, "Obeys you, then returns to the bottle, whose new stopper can't be removed for 24 hours."),
      variants: [part("Hostile", lasts({ kind: "rounds", count: 5, anchor: "source", boundary: "end" }, "It attacks you. Remove it after five rounds of fighting. The bottle has lost its magic."))] } })],
  "named:figurine of wondrous power, bronze griffon|xdmg": figurine(6), "named:figurine of wondrous power, ebony fly|xdmg": figurine(12),
  "named:figurine of wondrous power, golden lions|xdmg": figurine(1, "Each lion reverts for itself, at 0 Hit Points or when dismissed."),
  "named:figurine of wondrous power, marble elephant|xdmg": figurine(24),
  "named:figurine of wondrous power, onyx dog|xdmg": figurine(6, "Intelligence 8, speaks Common, Blindsight 60 feet. Reverts at 0 Hit Points or by touch with a Magic action."),
  "named:figurine of wondrous power, serpentine owl|xdmg": figurine(8, "Telepathy with you at any range on the same plane. Reverts at 0 Hit Points or by Magic action while touching it."),
  "named:figurine of wondrous power, silver raven|xdmg": figurine(12),
  "named:figurine of wondrous power, obsidian steed|xdmg": [use("Animate", { ...action, note: "Each use has a 10 percent chance that it ignores orders.", steps: [held],
    effect: { ...lasts(day, "Fights only to defend itself. Reverts at 0 Hit Points or by a Magic action while touching it."), variants: [part("Disobedient",
      lasts(day, "Ignores orders, including to revert. Mounting it sends you both to Hades, where it reverts. It still reverts at 0 Hit Points."))] } })],
  "named:figurine of wondrous power, ivory goats|xdmg": [
    use("Goat of Terror", { ...action, dc: 15, steps: [held, on(["trigger"], save(area, "wis", effect("landed", "afraid"), effect("resisted", "immune")))], effect: {
      ...lasts(minutes(180), "Cannot attack. While you ride it, a Hostile creature starting its turn within 30 feet saves. Reverts at 0 Hit Points or by Magic action while touching it."), variants: [
        part("Afraid", { ...lasts(minutes(1), "End on dismount or reversion. Success grants immunity."), conditions: [{ name: "frightened" }], ...repeat("wis") }),
        part("Immune", lasts(day, "Not frightened by this goat again.")),
      ] } }),
    use("Goat of Travail", summons(minutes(180), "Reverts at 0 Hit Points or when dismissed.")),
    use("Goat of Traveling", { ...summons(manual, "Takes another charge for every hour after the first, until it has none, is dismissed or is at 0 Hit Points."), ...charges(1) }),
  ],
  "named:hat of vermin|xdmg": [use("Summon", { ...summons(hour, "Independent of you. Take it off the board at 0 HP."), ...charges(1), note: "A Bat, a Frog or a Rat." })],
  "named:horn of valhalla, brass|xdmg": horn(HORN), "named:horn of valhalla, bronze|xdmg": horn(HORN), "named:horn of valhalla, iron|xdmg": horn(HORN),
  "named:horn of valhalla, silver|xdmg": horn("Two Friendly, obedient Berserkers."),
  "named:pipes of the sewers|xdmg": [
    use("Call a swarm", { ...bonusAction, ...charges(1), note: "While you play them. One Swarm of Rats moves towards you, if enough rats are within half a mile.", steps: [] }),
    use("Sway a swarm", { dc: 15, note: "A Swarm of Rats that comes within 30 feet while you play.", steps: [save(area, "wis", effect("landed"), effect("resisted", "unswayed"))], effect: {
      ...lasts(manual, "Friendly and obedient while you play each round. Starting a turn beyond 30 feet of you ends it, and gives the swarm a day of immunity."),
      variants: [part("Unswayed", lasts(day, "Can't be swayed by these pipes."))] } }),
  ],
  "named:quaal's feather token, bird|xdmg": [use("Toss", { ...summons(manual, "Roc statistics but cannot attack; obeys simple commands. Ends at its daily flight limit, 0 Hit Points or Magic action dismissal."), ...usesOne })],
  "named:ring of djinni summoning|xdmg": [use("Summon", { ...summons(hour, "Obeys you. Take it off the board at 0 Hit Points. If it dies the ring becomes nonmagical."), concentration: true, note: "Once in 24 hours after it departs." })],
  ...Object.fromEntries(titans.map(titan => [`named:scroll of titan summoning (${titan})|xdmg`, [use("Read", { ...summons(manual, "Hostile to all, until 0 HP."), ...usesOne })]])),
  "named:wand of orcus|xdmg": [use("Call Undead", { ...summons(manual, "15 Skeletons and 15 Zombies until destroyed or the next dawn. Orcus may call any Undead, which stay until dismissed."), note: "Once until the next dawn." })],
};
