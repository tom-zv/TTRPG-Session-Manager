import type { MageAction, WarcraftAction } from "shared/DTO/pcSheets/warcraft.js";
import { PC_LIMITS } from "../pcSheet.js";
import type { PcValidationChecks } from "../pcSheetValidation.js";

export function warcraftChecks({ choices, integer, optional, label, confirmed, object, taggedVariant, id }: PcValidationChecks) {
  const faction = choices("kirin", "cenarion", "earthen");
  const simple = (kind: WarcraftAction["kind"]) => object({ kind: choices(kind) });
  const payment = choices("purse", "paid");
  const yes = optional(confirmed);
  const defenses = { immune: yes, resistant: yes, vulnerable: yes };
  const power = taggedVariant<MageAction["kind"]>("kind", {
    damage: object({ kind: choices("damage"), element: choices("force", "fire", "cold"), at: optional(integer(1, PC_LIMITS.revision)),
      amount: integer(), ones: optional(integer(1)), target: optional(label), restrained: yes, burning: optional(integer(1, PC_LIMITS.entries - 1)), ...defenses }),
    tick: object({ kind: choices("tick"), target: label, ...defenses }),
    extinguish: object({ kind: choices("extinguish"), target: label }),
  });
  return taggedVariant<WarcraftAction["kind"]>("kind", {
    mage: object({ kind: choices("mage"), action: power }),
    enable: simple("enable"), disable: simple("disable"), establish: simple("establish"), move: simple("move"),
    score: object({ kind: choices("score"), faction, score: integer() }),
    enroll: object({ kind: choices("enroll"), course: object({ faction, subject: choices("language", "tool", "skill"), name: label }) }),
    train: object({ kind: choices("train"), index: integer(), days: integer(1, 30), fullDays: confirmed }),
    service: object({ kind: choices("service"), service: choices("research", "scriptorium", "apprentices") }),
    item: object({ kind: choices("item"), item: label, price: integer(1), payment }),
    spell: object({ kind: choices("spell"), rank: integer(0, 8), name: label, price: integer(1), payment }),
    mount: object({ kind: choices("mount"), payment }),
    summonElemental: simple("summonElemental"), endEarthenCharm: simple("endEarthenCharm"),
    restoration: object({ kind: choices("restoration"), spell: choices("lesser", "greater"), conditionId: optional(id), exhaustion: optional(confirmed) }),
  });
}
