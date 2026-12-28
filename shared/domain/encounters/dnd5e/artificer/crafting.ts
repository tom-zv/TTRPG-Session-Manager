import type { ArtificerAction, ArtificerItem, ArtificerState } from "shared/DTO/pcSheets/artificer.js";
import type { PcCoin, PcPurse, PcSheet, PcSpellId } from "shared/DTO/pcSheets/types.js";
import { PC_COIN_VALUES, PC_LIMITS } from "../pcSheet.js";
import { requireAction, type Workshop } from "./draft.js";
import { artificerState, transformedTool, isArmor, isWeapon, planName, type Artificer } from "./rules.js";

// XPHB pp. 220–221, 233 and XDMG pp. 220–221. Hours are work time, not elapsed real time.
const SCROLLS = [[1, 15], [1, 25], [3, 100], [5, 150], [10, 1000], [25, 1500], [40, 10000], [50, 12500], [60, 15000], [120, 50000]];
const MAGIC: ReadonlyMap<string, [number, number]> = new Map([
  ["common", [5, 50]], ["uncommon", [10, 200]], ["rare", [50, 2000]], ["very rare", [125, 20000]], ["legendary", [250, 100000]],
]);

const ALCHEMY = "Alchemist's Supplies";
const HERBS = "Herbalism Kit";
const CALLIGRAPHY = "Calligrapher's Supplies";
const LEATHER = "Leatherworker's Tools";
const SMITH = "Smith's Tools";
const TINKER = "Tinker's Tools";
const WEAVER = "Weaver's Tools";
const WOOD = "Woodcarver's Tools";
const LISTS: Record<string, string[]> = {
  [ALCHEMY]: ["Acid", "Alchemist's Fire", "Component Pouch", "Oil", "Paper", "Perfume"],
  "Brewer's Supplies": ["Antitoxin"],
  [CALLIGRAPHY]: ["Ink"],
  "Carpenter's Tools": ["Club", "Greatclub", "Quarterstaff", "Barrel", "Chest", "Ladder", "Pole", "Portable Ram", "Torch"],
  "Cartographer's Tools": ["Map"],
  "Cobbler's Tools": ["Climber's Kit"],
  "Cook's Utensils": ["Rations"],
  "Glassblower's Tools": ["Glass Bottle", "Magnifying Glass", "Spyglass", "Vial"],
  "Jeweler's Tools": ["Arcane Focus", "Holy Symbol"],
  [LEATHER]: ["Sling", "Whip", "Hide Armor", "Leather Armor", "Studded Leather Armor", "Backpack", "Crossbow Bolt Case",
    "Map or Scroll Case", "Parchment", "Pouch", "Quiver", "Waterskin"],
  "Mason's Tools": ["Block and Tackle"],
  "Painter's Supplies": ["Druidic Focus", "Holy Symbol"],
  "Potter's Tools": ["Jug", "Lamp"],
  [SMITH]: ["Ball Bearings", "Bucket", "Caltrops", "Chain", "Crowbar", "Firearm Bullets", "Grappling Hook", "Iron Pot", "Iron Spikes", "Sling Bullets"],
  [TINKER]: ["Musket", "Pistol", "Bell", "Bullseye Lantern", "Flask", "Hooded Lantern", "Hunting Trap", "Lock", "Manacles", "Mirror",
    "Shovel", "Signal Whistle", "Tinderbox"],
  [WEAVER]: ["Padded Armor", "Basket", "Bedroll", "Blanket", "Fine Clothes", "Net", "Robe", "Rope", "Sack", "String", "Tent", "Traveler's Clothes"],
  [WOOD]: ["Club", "Greatclub", "Quarterstaff", "Arcane Focus", "Arrows", "Bolts", "Druidic Focus", "Ink Pen", "Needles"],
  "Disguise Kit": ["Costume"],
  [HERBS]: ["Antitoxin", "Candle", "Healer's Kit", "Potion of Healing"],
  "Poisoner's Kit": ["Basic Poison"],
};

const healingPotion = (item: ArtificerItem) => item.category === "potion" && item.name === "Potion of Healing";
function suitableTools(item: ArtificerItem): string[] {
  const magic = item.rarity !== "none";
  const name = item.baseName ?? item.name;
  const match = Object.keys(LISTS).filter(tool => LISTS[tool].some(entry => planName(entry) === planName(name)));
  if (magic) {
    switch (item.category) {
      case "potion": return healingPotion(item) ? [HERBS] : [ALCHEMY, HERBS];
      case "ring": return ["Jeweler's Tools"];
      case "rod": case "staff": case "wand": return [WOOD];
      case "scroll": return [CALLIGRAPHY];
      case "wondrous item": return [TINKER, ...match];
    }
    if (["Club", "Greatclub", "Quarterstaff"].includes(name)) return [WOOD];
  }
  if (match.length) return match;
  if (isArmor(item.category)) return item.category === "light armor" ? [LEATHER, WEAVER] : [SMITH];
  if (item.category === "melee weapon") return [SMITH];
  if (item.category === "ranged weapon") return [WOOD];
  return [];
}

type Project = NonNullable<ArtificerState["project"]>;

export interface Recipe {
  name: string;
  hours: number;
  costCp: number;
  tools: string[];
  missing?: string;
  accelerated: boolean;
  assigned?: boolean;
}

export function scribingSpells(sheet: PcSheet) {
  return sheet.calculated.spells.filter(spell => spell.eligible && spell.prepared && spell.spellId !== undefined && !!SCROLLS[spell.level]);
}

export function recipe(
  sheet: PcSheet, owner: Artificer, item: ArtificerItem | undefined, scroll: PcSpellId | undefined, assistants: number, supplied: boolean,
): Recipe | undefined {
  const state = artificerState(sheet, owner);
  const trained = [...new Set([...sheet.build.training.tools, ...sheet.inventory.items.flatMap(row => transformedTool(row, state) ?? [])])];
  const arcana = ["proficient", "expertise"].includes(sheet.calculated.skills.arcana.rank);
  const specialty = owner.has("Tools of the Trade") ? owner.specialist : undefined;
  if (scroll) {
    const spell = scribingSpells(sheet).find(spell => spell.id === scroll);
    if (!spell || assistants || item || supplied) return undefined;
    const [days, gold] = SCROLLS[spell.level];
    const accelerated = specialty === "Cartographer";
    return { name: `Spell Scroll · ${spell.name}`, hours: days * (accelerated ? 4 : 8), costCp: gold * 100, accelerated,
      tools: [...arcana ? ["Arcana"] : [], ...trained.filter(tool => planName(tool) === planName(CALLIGRAPHY))] };
  }
  if (!item || (supplied && !item.baseId) || (item.category === "scroll" && /^spell scroll/i.test(item.name))) return undefined;
  const required = suitableTools(item);
  const tools = trained.filter(tool => !required.length || required.some(entry => planName(entry) === planName(tool)));
  const info = { name: item.name, tools, assigned: !required.length };
  if (healingPotion(item)) {
    if (assistants || supplied) return undefined;
    return { ...info, hours: 8, costCp: 2500, accelerated: false };
  }
  const magic = item.rarity !== "none";
  const accelerated = (specialty === "Alchemist" && magic && item.category === "potion")
    || (specialty === "Armorer" && isArmor(item.category))
    || (specialty === "Artillerist" && magic && item.category === "wand")
    || (specialty === "Battle Smith" && isWeapon(item.category));
  const hours = (days: number) => days * (accelerated ? 4 : 8) / (1 + assistants);
  if (!magic) {
    if (supplied || !item.valueCp) return undefined;
    return { ...info, hours: hours(Math.ceil(item.valueCp / 1000)), costCp: Math.floor(item.valueCp / 2), accelerated };
  }
  const price = MAGIC.get(item.rarity);
  if (!price) return undefined;
  const [days, gold] = price;
  const factor = item.consumable ? 0.5 : 1;
  const costCp = gold * 100 * factor + (supplied ? 0 : Math.ceil(item.baseCostCp ?? 0));
  const prepared = new Set(sheet.calculated.spells.filter(spell => spell.prepared && spell.eligible).map(spell => planName(spell.name)));
  const needed = item.casts?.filter(name => name && !prepared.has(planName(name)));
  const missing = !arcana ? "Arcana proficiency required." : needed?.length ? `Prepare ${needed.join(", ")} each day.` : undefined;
  return { ...info, hours: hours(days * factor), costCp, accelerated, missing };
}

/** Spend from existing denominations first. Break one larger coin only if the exact combination falls short. */
export function payMaterials(coins: PcPurse, cost: number): PcPurse | undefined {
  const next = { ...coins };
  const high: PcCoin[] = ["pp", "gp", "ep", "sp", "cp"];
  const move = (coin: PcCoin, quantity: number) => {
    next[coin] -= quantity;
    cost -= quantity * PC_COIN_VALUES[coin];
  };
  for (const coin of high) move(coin, Math.min(next[coin], Math.floor(cost / PC_COIN_VALUES[coin])));
  if (cost > 0) {
    const larger = [...high].reverse().find(coin => next[coin] && PC_COIN_VALUES[coin] > cost);
    if (!larger) return undefined;
    move(larger, 1);
    for (const coin of high) move(coin, Math.ceil(cost / PC_COIN_VALUES[coin]));
  }
  return cost === 0 && high.every(coin => next[coin] <= PC_LIMITS.amount) ? next : undefined;
}

function checkProject(draft: Workshop, project: Pick<Project, "itemId" | "scroll" | "tool" | "assistants" | "supplied">) {
  const { itemId, scroll, tool, assistants, supplied } = project;
  const item = draft.options.artificer?.items.find(row => row.id === itemId);
  const details = recipe(draft.sheet, draft.owner, item, scroll, assistants, !!supplied);
  requireAction(details && !(scroll && itemId), "Choose a visible craftable item or a prepared spell for a scroll.");
  requireAction(!details.missing, details.missing ?? "Missing prerequisites.");
  requireAction(details.tools.includes(tool), "Hold the required tool and check its proficiency.");
  return details;
}

export function craftAction(draft: Workshop, action: Extract<ArtificerAction, { type: "craft" | "work" | "abandon" }>) {
  const { state, play } = draft;
  if (action.type === "craft") {
    requireAction(!state.project, "Finish or abandon your current project first.");
    const { itemId, scroll, assistants, tool, useBase } = action;
    const terms = { itemId, scroll, assistants, tool, ...(useBase ? { supplied: true as const } : {}) };
    const { name, costCp, hours } = checkProject(draft, terms);
    const coins = payMaterials(play.coins, costCp);
    requireAction(coins, "Your purse cannot cover these materials.", "stock");
    if (useBase) {
      const item = draft.options.artificer?.items.find(row => row.id === itemId);
      const row = draft.row(useBase);
      requireAction(!row.copy && !row.equipped && item?.baseId && row.itemId === item.baseId, "Choose a spare, nonmagical base item.");
      if (row.quantity === 1) draft.remove(useBase);
      else draft.items = draft.items.map(entry => entry === row ? { ...row, quantity: row.quantity - 1 } : entry);
    }
    play.coins = coins;
    state.project = { ...terms, name, hours, costCp, worked: 0 };
    state.last = `Started ${name} · Paid ${costCp / 100} GP for materials.`;
    return;
  }
  const project = state.project;
  requireAction(project, "No project is in progress.");
  if (action.type === "abandon") {
    delete state.project;
    state.last = `${project.name} abandoned. Materials were already spent.`;
    return;
  }
  const details = checkProject(draft, project);
  requireAction(details.name === project.name && details.hours === project.hours && details.costCp === project.costCp,
    "This project’s required materials or crafting time changed. Review your equipment and training.");
  const worked = Math.min(project.hours, project.worked + action.hours);
  if (worked < project.hours) {
    state.project = { ...project, worked };
    state.last = `Recorded ${action.hours} hours on ${project.name}.`;
    return;
  }
  const spell = project.scroll && draft.sheet.calculated.spells.find(spell => spell.id === project.scroll);
  const row = spell ? { category: "scroll", notes: `Level ${spell.level} · ${spell.source} · DC ${spell.dc} · spell attack ${spell.attack} · creator level ${draft.sheet.calculated.level}` }
    : { itemId: project.itemId };
  draft.add({ name: project.name, ...row });
  delete state.project;
  state.last = `${project.name} completed and added to Gear.`;
}
