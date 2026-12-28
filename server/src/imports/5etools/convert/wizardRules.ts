import type { PcCatalogMetadata } from "shared/DTO/pcCatalog/types.js";
import type { WizardFeature, WizardRule, WizardTradition } from "shared/domain/encounters/dnd5e/pcWizard/features.js";

// The Mage uses the revised Wizard's class features and Evoker features, with a different class list.
const rules = new Map<string, WizardRule>([
  ["class:wizard|xphb", "wizard"], ["class:mage|wow", "mage"], ["subclass:evoker|mage|wow|wow", "evoker"],
  ["classFeature:ritual adept|wizard|xphb|1|xphb", "ritualAdept"],
  ["classFeature:memorize spell|wizard|xphb|5|xphb", "memorize"],
  ["classFeature:spell mastery|wizard|xphb|18|xphb", "mastery"],
  ["classFeature:signature spells|wizard|xphb|20|xphb", "signatures"],
]);

function tradition(name: WizardTradition, book: string, entries: [number, string, WizardFeature][]) {
  rules.set(`subclass:${name}|wizard|xphb|${book}`, name);
  // The XPHB subclass wrapper refers back to the original printing of these features.
  const base = ["xge", "egw", "tce"].includes(book) ? "phb" : "xphb";
  for (const [level, title, rule] of entries) {
    rules.set(`subclassFeature:${title}|wizard|${base}|${name}|${book}|${level}|${book}`, rule);
  }
}

tradition("abjurer", "xphb", [
  [3, "arcane ward", "ward"], [6, "projected ward", "projectedWard"], [10, "spell breaker", "spellBreaker"], [14, "spell resistance", "spellResistance"],
]);
tradition("diviner", "xphb", [
  [3, "portent", "portent"], [6, "expert divination", "expertDivination"], [10, "the third eye", "thirdEye"], [14, "greater portent", "greaterPortent"],
]);
tradition("evoker", "xphb", [
  [3, "potent cantrip", "potentCantrip"], [6, "sculpt spells", "sculpt"], [10, "empowered evocation", "empoweredEvocation"], [14, "overchannel", "overchannel"],
]);
tradition("illusionist", "xphb", [
  [3, "improved illusions", "improvedIllusions"], [6, "phantasmal creatures", "phantasmal"], [10, "illusory self", "illusorySelf"], [14, "illusory reality", "reality"],
]);
tradition("bladesinger", "frhof", [
  [3, "bladesong", "bladesong"], [6, "extra attack", "bladeAttack"], [10, "song of defense", "defense"], [14, "song of victory", "victory"],
]);
tradition("conjurer", "au", [
  [3, "benign transposition", "teleport"], [6, "distant transposition", "distant"], [6, "durable summons", "durable"],
  [10, "focused conjuration", "focused"], [14, "splintered summons", "splinter"],
]);
tradition("enchanter", "au", [
  [3, "hypnotic presence", "hypnotic"], [6, "split enchantment", "split"], [10, "instinctive charm", "charm"], [14, "alter memories", "memories"],
]);
tradition("necromancer", "au", [
  [3, "necromancy spellbook", "undeadBook"], [6, "grave power", "gravePower"], [6, "undead thralls", "thralls"],
  [10, "harvest undead", "harvest"], [14, "death's master", "deathsMaster"],
]);
tradition("transmuter", "au", [
  [3, "transmuter's stone", "stone"], [3, "wondrous alteration", "alteration"], [6, "empowered transmutation", "empoweredTransmutation"],
  [10, "potent stone", "potentStone"], [10, "shape-shifter", "shapeShifter"], [14, "master transmuter", "masterTransmuter"],
]);
tradition("war", "xge", [
  [2, "arcane deflection", "deflection"], [6, "power surge", "surge"], [10, "durable magic", "durableMagic"], [14, "deflecting shroud", "shroud"],
]);
tradition("chronurgy", "egw", [
  [2, "chronal shift", "chronalShift"], [6, "momentary stasis", "stasis"], [10, "arcane abeyance", "abeyance"], [14, "convergent future", "future"],
]);
tradition("graviturgy", "egw", [
  [2, "adjust density", "density"], [6, "gravity well", "well"], [10, "violent attraction", "attraction"], [14, "event horizon", "horizon"],
]);
tradition("scribes", "tce", [
  [2, "wizardly quill", "quill"], [2, "awakened spellbook", "awakened"], [6, "manifest mind", "mind"],
  [10, "master scrivener", "scrivener"], [14, "one with the word", "word"],
]);

export function wizardRules(key: string, metadata: PcCatalogMetadata) {
  const rule = rules.get(key);
  if (rule) metadata.wizardRule = rule;
}
