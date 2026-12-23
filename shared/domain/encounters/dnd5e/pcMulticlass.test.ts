import { describe, expect, test } from "vitest";
import type { PcAbility } from "../../../DTO/pcSheets/types.js";
import { unmetMulticlassRequirements, type PcMulticlassClass } from "./pcMulticlass.js";

const scores = (changed: Partial<Record<PcAbility, number>> = {}) => ({ str: 12, dex: 12, con: 12, int: 15, wis: 12, cha: 12, ...changed });
const wizard: PcMulticlassClass = { catalogId: 1, name: "Wizard", requirements: [{ int: 13 }] };
const barbarian: PcMulticlassClass = { catalogId: 2, name: "Barbarian", requirements: [{ str: 13 }] };
const fighter: PcMulticlassClass = { catalogId: 3, name: "Fighter", requirements: [{ str: 13 }, { dex: 13 }] };
const paladin: PcMulticlassClass = { catalogId: 4, name: "Paladin", requirements: [{ str: 13, cha: 13 }] };
const custom: PcMulticlassClass = { name: "Gloomblade" };

describe("multiclass requirements", () => {
  test.each([
    ["one ability", {}, [wizard], barbarian, [["Barbarian", [{ str: 13 }]]]],
    ["met at exactly 13", { str: 13 }, [wizard], barbarian, []],
    ["either ability: neither", {}, [wizard], fighter, [["Fighter", [{ str: 13 }, { dex: 13 }]]]],
    ["either ability: the second", { dex: 13 }, [wizard], fighter, []],
    ["both abilities: one short", { str: 16 }, [wizard], paladin, [["Paladin", [{ cha: 13 }]]]],
    ["both abilities: both short", {}, [wizard], paladin, [["Paladin", [{ str: 13, cha: 13 }]]]],
    ["a current class fails too", { int: 12, str: 13 }, [wizard], barbarian, [["Wizard", [{ int: 13 }]]]],
    ["the new class before the current ones", { int: 12 }, [wizard], barbarian, [["Barbarian", [{ str: 13 }]], ["Wizard", [{ int: 13 }]]]],
    ["a typed current class is unknown", {}, [custom], barbarian, [["Barbarian", [{ str: 13 }]]]],
    ["a typed new class is unknown", { int: 12 }, [wizard], custom, [["Wizard", [{ int: 13 }]]]],
    ["a first class asks nothing", {}, [], barbarian, []],
    ["a further level asks nothing", { int: 8 }, [wizard], wizard, []],
    ["any other class", { int: 12 }, [wizard, custom], undefined, [["Wizard", [{ int: 13 }]]]],
  ])("%s", (_, changed, held, incoming, expected) => {
    expect(unmetMulticlassRequirements(scores(changed), held, incoming).map(({ name, unmet }) => [name, unmet])).toEqual(expected);
  });
});
