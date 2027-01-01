import type { SpeedChange } from "shared/domain/dnd5e/statChange.js";
import { grantSpeed, pace, scaleSpeed } from "./effectRules.js";

const climb = grantSpeed("climb", "walk");
const swim = grantSpeed("swim", "walk");
const burrow = grantSpeed("burrow", "walk");

/** Standing grants beyond the fixed distances of wornSpeeds. Activated movement stays on the use. */
export const itemSpeeds: ReadonlyMap<string, (SpeedChange & { requires?: "carried" })[]> = new Map<string, (SpeedChange & { requires?: "carried" })[]>([
  ["named:wayfarer's boots|bgg", [pace(10, "walk")]],
  ["named:pennant of the vind rune|skt", [pace(5)]],
  ["named:bracers of celerity|pabtso", [pace(10)]],
  ["named:cloak of arachnida|xdmg", [climb]],
  ["named:slippers of spider climbing|xdmg", [climb]],
  ["named:silken spite (dormant)|egw", [climb]],
  ["named:silken spite (awakened)|egw", [climb]],
  ["named:silken spite (exalted)|egw", [climb]],
  ["named:life-staff of the web lair|wow", [climb]],
  ["named:verminshroud (exalted)|egw", [climb]],
  ["named:delver's claws|bgg", [burrow]],
  ["named:grovelthrash (awakened)|egw", [burrow]],
  ["named:grovelthrash (exalted)|egw", [burrow]],
  ["family:mariner's armor|xdmg", [swim]],
  ["named:dekella, bident of thassa|mot", [{ ...grantSpeed("swim", 60), when: "Piety 10+" }]],
  ["named:ornithopter of flying|wbtw", [{ ...grantSpeed("fly", 30), when: "riding" }]],
  ["named:fish suit|aag", [{ ...swim, when: "under water" }, { ...grantSpeed("fly", "walk"), when: "without gravity" }]],
  ["named:ring of elemental command (air)|xdmg", [grantSpeed("fly", "walk", true)]],
  ["named:ring of elemental command (water)|xdmg", [grantSpeed("swim", 60)]],
  ["named:ascendant scaled ornament|ftd", [grantSpeed("fly", "walk", true)]],
  ["named:calimemnon crystal|fraif", [grantSpeed("fly", 30, true)]],
  ["named:doomhammer|wow", [{ ...scaleSpeed(2), when: "while you rage" }]],
  ["named:horseshoes of speed|xdmg", [{ ...pace(30), when: "the horse wearing all four" }]],
  ["named:shield of the tortoise|bmt", [scaleSpeed(0.5)]],
  ["named:loadstone|tftyp", [{ ...pace(-5), requires: "carried", when: "cursed" }]],
]);
