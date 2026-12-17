import { isRecord } from "./primitives.js";
import type { UpstreamRecord } from "./copy.js";

// These features grant every listed ability. Decisions about using them happen during play.
// Each child UID shares the owner's class, subclass printing and level.
const lists: Readonly<Record<string, { path: string; children: string[] }>> = {
  "subclassFeature:blade flourish|bard|phb|swords|xge|3|xge": { path: "3", children: ["Defensive Flourish", "Slashing Flourish", "Mobile Flourish"] },
  "subclassFeature:genie's vessel|warlock|phb|genie|tce|1|tce": { path: "5", children: ["Bottled Respite", "Genie's Wrath"] },
  "subclassFeature:illidari knowledge|demon hunter|wow|demon hunter|wow|11|wow": { path: "2", children: ["Disrupt", "Warglaive Mastery"] },
  "subclassFeature:path of the kensei|monk|phb|kensei|xge|3|xge": { path: "3", children: ["Agile Parry", "Kensei's Shot"] },
  "subclassFeature:psionic power|fighter|phb|psi warrior|tce|3|tce": { path: "6", children: ["Protective Field", "Psionic Strike", "Telekinetic Movement"] },
  "subclassFeature:psionic power|rogue|phb|soulknife|tce|3|tce": { path: "6", children: ["Psi-Bolstered Knack", "Psychic Whispers"] },
  "subclassFeature:soul blades|rogue|phb|soulknife|tce|9|tce": { path: "3", children: ["Homing Strikes", "Psychic Teleportation"] },
  "subclassFeature:soul fragments|demon hunter|wow|demon hunter|wow|3|wow": { path: "4-entries-2", children: ["Double Jump", "Soul Cleave"] },
  "subclassFeature:telekinetic adept|fighter|phb|psi warrior|tce|7|tce": { path: "3", children: ["Psi-Powered Leap", "Telekinetic Thrust"] },
  "subclassFeature:tipsy sway|monk|phb|drunken master|xge|6|xge": { path: "2", children: ["Leap to Your Feet", "Redirect Attack"] },
  "subclassFeature:tipsy sway|monk|xphb|mystic brews|wow|6|wow": { path: "2", children: ["Leap to Your Feet", "Redirect Attack"] },
};

export function grantsAllFeatures(owner: string, path: string, entry: UpstreamRecord): boolean {
  const list = lists[owner];
  if (!list || list.path !== path || !Array.isArray(entry.entries) || entry.entries.length !== list.children.length) return false;
  if (Object.keys(entry).some(key => !["type", "entries", "style"].includes(key))) return false;
  // The final source in the catalog key is implicit in these upstream UIDs.
  const suffix = owner.slice(owner.indexOf("|"), owner.lastIndexOf("|"));
  return entry.entries.every((child, index) => isRecord(child) && Object.keys(child).length === 2
    && child.type === "refSubclassFeature" && typeof child.subclassFeature === "string"
    && child.subclassFeature.toLowerCase() === list.children[index].toLowerCase() + suffix);
}
