import { one, type ClassUses } from "./shared.js";

export const monk: ClassUses = {
  "classFeature:stunning strike|monk|xphb|5|xphb": [{
    key: "stun", name: "Stunning Strike", cost: { pool: "focus-points", amount: 1 }, limit: "turn", note: "After a hit with a Monk weapon or an Unarmed Strike.",
    steps: [{ targets: one, test: { kind: "save", ability: "con" }, results: [
      { on: "landed", kind: "effect", variant: "stunned" }, { on: "resisted", kind: "effect", variant: "slowed" }] }],
    effect: { duration: { kind: "nextTurn", anchor: "source", boundary: "start" }, variants: [
      { key: "stunned", name: "Stunned", rules: { conditions: [{ name: "stunned" }] } },
      { key: "slowed", name: "Slowed", rules: { reminders: [{ context: "active", text: "Half Speed. The next attack roll against it has Advantage." }] } }] },
  }],
  // The older one does nothing on a success and lasts through the Monk's next turn.
  "classFeature:stunning strike|monk|phb|5|phb": [{
    key: "stun", name: "Stunning Strike", cost: { pool: "ki-points", amount: 1 }, note: "After a hit with a melee weapon attack.",
    steps: [{ targets: one, test: { kind: "save", ability: "con" }, results: [{ on: "landed", kind: "effect" }] }],
    effect: { duration: { kind: "nextTurn", anchor: "source", boundary: "end" }, conditions: [{ name: "stunned" }] },
  }],
};
