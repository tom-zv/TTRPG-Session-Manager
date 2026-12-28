import type { ArtificerSpellDetails, RollEffect } from "shared/DTO/pcSheets/artificer.js";
import type { PcSpell } from "shared/DTO/pcSheets/types.js";
import { planName } from "./rules.js";

/** Keep only the server's snapshot fields when copying a printing into a new slot or onto a magic tool. */
export function spellDetails(spell: ArtificerSpellDetails): ArtificerSpellDetails {
  return { details: spell.details, ...("magic" in spell && spell.magic !== undefined && { magic: spell.magic }) };
}

/** Older saves and custom spells do not have imported facts. They need an explicit choice of the qualifying roll. */
function imported(spell: PcSpell) {
  if (!("magic" in spell) || !spell.magic || typeof spell.magic !== "object") return;
  const facts = spell.magic;
  if (!("school" in facts) || typeof facts.school !== "string" || !("damage" in facts) || !Array.isArray(facts.damage)) return;
  return { school: facts.school, damage: facts.damage.filter((type): type is string => typeof type === "string") };
}

// An HP roll is independent of damage tags. Include other Intelligence spells usable via Artificer Initiate.
const HEALING = new Set([
  "arcane vigor", "aura of vitality", "cure wounds", "healing word", "mass cure wounds", "mass healing word", "spirit lantern",
  "conjure celestial", "healing spirit", "regenerate", "simbul's synostodweomer", "soul cage", "wither and bloom",
]);
const NO_ROLL = new Set([
  "aid", "detect magic", "faerie fire", "find the path", "guidance", "homunculus servant", "lesser restoration", "mending",
  "raise dead", "revivify", "spare the dying", "tasha's bubbling cauldron",
]);
const ELEMENTS = ["Acid", "Fire", "Poison"] as const;

export function spellRolls(spell: PcSpell) {
  const name = planName(spell.name);
  const facts = imported(spell);
  const heals = HEALING.has(name);
  // XGE 151 has no catalog damage tags. The roll is the later hit, and matches the incoming type.
  const absorb = name === "absorb elements";
  const lantern = name === "spirit lantern";
  const damage = absorb ? ["acid", "cold", "fire", "lightning", "thunder"]
    : lantern ? ["necrotic"] : facts?.damage ?? (NO_ROLL.has(name) || heals ? [] : undefined);
  const school = absorb ? "abjuration" : lantern ? "necromancy" : facts?.school;
  const elements: RollEffect[] = ELEMENTS.filter(type => !damage || damage.includes(type.toLowerCase())).map(type => `${type} damage` as const);
  const savant: RollEffect[] = heals || !damage ? ["Healing", ...elements] : elements;
  const hurts = !damage || damage.length > 0;
  const conduit: RollEffect[] = !hurts ? [] : !school ? ["Evocation damage", "Necromancy damage"] :
    school === "evocation" ? ["Evocation damage"] : school === "necromancy" ? ["Necromancy damage"] : [];
  return {
    savant, elements, conduit, hurts,
    conditional: !damage || damage.length > 1 || (heals && hurts),
    trigger: absorb ? "First melee hit on your next turn, matching the damage you took" : spell.name,
  };
}
