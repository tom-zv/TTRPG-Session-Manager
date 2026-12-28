import type { PcAbility, PcSheet, PcSkill } from "shared/DTO/pcSheets/types.js";
import { GAMING_SETS, MUSICAL_INSTRUMENTS } from "../pcTools.js";
import { itemBonuses, itemBonusTotal, projectItemEffects } from "../pcItemEffects.js";
import { pcItemPicks } from "../pcItemPicks.js";
import { artificerState, planName, transformedTool, type Artificer } from "./rules.js";

type Use = [task: string, dc: number];
const tool = (ability: PcAbility, ...uses: Use[]) => ({ ability, uses });

// 2024 Player’s Handbook pp. 220–221, including the subclass tools. The GM decides whether a skill also applies.
const checks = new Map(Object.entries({
  "Alchemist's Supplies": tool("int", ["Identify a substance", 15], ["Light a fire", 15]),
  "Brewer's Supplies": tool("int", ["Detect a poisoned drink", 15], ["Identify alcohol", 10]),
  "Calligrapher's Supplies": tool("dex", ["Protect writing from forgery", 15]),
  "Carpenter's Tools": tool("str", ["Seal or pry open a door or container", 20]),
  "Cartographer's Tools": tool("wis", ["Map a small area", 15]),
  "Cobbler's Tools": tool("dex", ["Adapt shoes for Advantage on the next Acrobatics check", 10]),
  "Cook's Utensils": tool("wis", ["Improve flavor", 10], ["Detect spoilage or poison", 15]),
  "Glassblower's Tools": tool("int", ["Identify contents from the past day", 15]),
  "Jeweler's Tools": tool("int", ["Appraise a gem", 15]),
  "Leatherworker's Tools": tool("dex", ["Decorate leather", 10]),
  "Mason's Tools": tool("str", ["Cut a hole or mark stone", 10]),
  "Painter's Supplies": tool("wis", ["Depict a subject you have seen", 10]),
  "Potter's Tools": tool("int", ["Identify contents from the past day", 15]),
  "Smith's Tools": tool("str", ["Force open a door or container", 20]),
  "Tinker's Tools": tool("dex", ["Assemble a Tiny scrap object for 1 minute", 20]),
  "Weaver's Tools": tool("dex", ["Repair clothing or sew a Tiny design", 10]),
  "Woodcarver's Tools": tool("dex", ["Decorate wood", 10]),
  "Disguise Kit": tool("cha", ["Apply makeup", 10]),
  "Forgery Kit": tool("dex", ["Copy up to ten words of handwriting", 15], ["Copy a wax seal", 20]),
  "Herbalism Kit": tool("int", ["Identify a plant", 10]),
  "Navigator's Tools": tool("wis", ["Plan a route", 10], ["Navigate by the stars", 15]),
  "Poisoner's Kit": tool("int", ["Find poison on an object", 10]),
  "Thieves' Tools": tool("dex", ["Open a lock", 15], ["Disarm a trap", 15]),
}));
for (const set of GAMING_SETS) checks.set(set, tool("wis", ["Spot cheating", 10], ["Win a game", 20]));
for (const instrument of MUSICAL_INSTRUMENTS) checks.set(instrument, tool("cha", ["Play a familiar tune", 10], ["Improvise", 15]));

export function trainedTools(sheet: PcSheet, owner: Artificer) {
  const state = artificerState(sheet, owner);
  const names = new Set([...sheet.build.training.tools, ...sheet.inventory.items.flatMap(row => transformedTool(row, state) ?? [])].map(planName));
  return [...checks].flatMap(([name, info]) => names.has(planName(name)) ? [{ name, ...info }] : []);
}

export function checkTerms(sheet: PcSheet, tool: { name: string; ability: PcAbility }, skill?: PcSkill) {
  const { build, calculated, inventory } = sheet;
  const extra = skill && calculated.skills[skill];
  const advantage = extra?.rank === "proficient" || extra?.rank === "expertise";
  const expert = !!build.toolExpertise?.some(name => planName(name) === planName(tool.name)) || extra?.rank === "expertise";
  const proficiency = calculated.proficiency * (expert ? 2 : 1);
  const modifier = calculated.abilities[tool.ability].modifier;
  const { modifiers } = projectItemEffects(inventory.items, pcItemPicks(build, inventory.items),
    { classes: build.classes, story: { alignment: build.story.alignment ?? sheet.entity.alignment } });
  const other = (extra?.adjustment ?? 0) + (extra?.granted ?? 0) + itemBonusTotal(itemBonuses(modifiers, "abilityChecks"));
  return { modifier, proficiency, advantage, expert, other, bonus: modifier + proficiency + other };
}
