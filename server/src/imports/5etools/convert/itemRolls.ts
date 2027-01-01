import type { HitPointChange, RollChange } from "shared/domain/dnd5e/statChange.js";
import { maximum, rollBonus } from "./effectRules.js";

/** Hit Points that only the text of an item adds to the maximum. They count as long as the item is worn or attuned. */
export const itemMaximums: ReadonlyMap<string, HitPointChange[]> = new Map([
  ["family:armor of safeguarding|bgg", [maximum(10, false), maximum({ of: "level" }, false)]],
  ["family:berserker axe|dmg", [maximum({ of: "level" }, false)]],
  ["family:berserker axe|xdmg", [maximum({ of: "level" }, false)]],
  ["named:tloques' berserker battleaxe|tftyp", [maximum({ of: "level" }, false)]],
]);

type ItemRoll = RollChange & { requires?: "carried" };
type Limits = NonNullable<RollChange["only"]>;
const save = (ability: NonNullable<Limits["abilities"]>[number]) => rollBonus("save", 1, { only: { abilities: [ability] } });
const skill = (amount: number | string, skills: Limits["skills"], when?: string) =>
  rollBonus("check", amount, { only: { skills }, ...(when && { when }) });
const carried = (row: RollChange): ItemRoll => ({ ...row, requires: "carried" });
const disarm = { when: "against dropping or disarming" };
const able = { when: "while not incapacitated" };

/** Reviewed bonuses the item fields lack. A paid use stays with the item's action. */
export const itemRolls: ReadonlyMap<string, ItemRoll[]> = new Map<string, ItemRoll[]>([
  ["named:chronolometer|ai", [save("int")]],
  ["named:dimensional loop|ai", [save("str")]],
  ["named:rotor of return|ai", [save("con")]],
  ["named:timepiece of travel|ai", [save("dex")]],
  ["named:wheel of stars|ai", [save("wis")]],
  ["named:far gear|ai", [save("cha")]],
  ["named:ioun stone, self-preservation|llk", [save("int")]],
  ["named:orb of skoraeus|bgg", [rollBonus("save", 2, { only: { purpose: "concentration" } })]],
  ["named:statuette of saint markovia|cos", [carried(rollBonus("save", 1, { when: "good aligned carrier" }))]],
  ["named:leather golem armor|llk", [rollBonus("save", 1, { when: "against magic" })]],
  ["named:netherese ring of protection|pabtso", [rollBonus("save", 4, disarm), rollBonus("check", 4, disarm)]],
  ["named:ioun stone of vitality|imr", [rollBonus("save", 1, { only: { purpose: "death" } })]],
  ["named:eyes of deceit|aud", [skill(5, ["deception"])]],
  ["named:gloves of thievery|dmg", [skill(5, ["sleight of hand"])]],
  ["named:gloves of thievery|xdmg", [skill(5, ["sleight of hand"])]],
  ["named:ring of candor|aud", [skill(5, ["insight"])]],
  ["named:gloves of swimming and climbing|dmg", [skill(5, ["athletics"], "to climb or swim")]],
  ["named:gloves of swimming and climbing|xdmg", [skill(5, ["athletics"], "to climb or swim")]],
  ["named:accounting and valuation of all things|coa", [skill(5, ["persuasion"], "to barter")]],
  ["named:finder's goggles|erlw", [skill("1d4", ["insight"])]],
  ["named:uncommon glamerweave|erlw", [rollBonus("check", "1d4", { only: { abilities: ["cha"], skills: ["performance", "persuasion"] }, when: "once until dawn" })]],
  ["named:thespian's playbill|au", [rollBonus("check", { of: "cha" }, { only: { abilities: ["int"] }, when: "Study action" })]],
  ["named:ioun stone, supreme intellect|llk", [rollBonus("check", 1, { only: { abilities: ["int"] } })]],
  ["named:ioun stone, historical knowledge|llk", [skill(1, ["history"], "if already proficient")]],
  ["named:ioun stone, natural knowledge|llk", [skill(1, ["nature"], "if already proficient")]],
  ["named:ioun stone, religious knowledge|llk", [skill(1, ["religion"], "if already proficient")]],
  ["named:map|xphb", [carried(skill(5, ["survival"], "to find your way there"))]],
  ["named:book|xphb", [carried(skill(5, ["arcana", "history", "nature", "religion"], "about its topic"))]],
  ["named:portable ram|phb", [carried(rollBonus("check", 4, { only: { abilities: ["str"] }, when: "to break a door" }))]],
  ["named:portable ram|xphb", [carried(rollBonus("check", 4, { only: { abilities: ["str"] }, when: "to break a door" }))]],
  ["named:rod of lordly might|xdmg", [skill(10, ["athletics"], "as a battering ram, to break through a barrier")]],
  ["named:scorpion armor|toa", [rollBonus("initiative", 5, able)]],
  ["named:shield of the silver dragon|cos", [rollBonus("initiative", 2, able)]],
  ["named:sword of kas|xdmg", [rollBonus("initiative", "1d10")]],
  ["named:sword of kas|dmg", [rollBonus("initiative", "1d10")]],
  ["named:scourge of shadow|coa", [rollBonus("initiative", { of: "cha" })]],
  ["named:spindle of fate|bmt", [rollBonus("initiative", { of: "proficiency" }, { when: "paid with a charge" })]],
  ["named:amulet of the inferno|coa", [rollBonus("dc", 3, { only: { purpose: "spell" } })]],
  ["named:infernal amulet|coa", [rollBonus("dc", 2, { only: { purpose: "spell" } })]],
  ["named:harkon's bite|rhw", [rollBonus("check", 1)]],
  ["named:harkon's bite|vrgr", [rollBonus("check", 1)]],
  ["named:icon of ravenloft|cos", [rollBonus("dc", 2, { when: "Turn Undead" })]],
]);
