import { describe, expect, test } from "vitest";
import type { DnD5eEntity, DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { CombatEventSource } from "shared/DTO/combatStats.js";
import { entity } from "shared/domain/encounters/dnd5e/testSupport.js";
import { quickSheetEligibility, type QuickSheetEligibilityInput } from "./quickSheetEligibility.js";

const PLAYER = 2;

const details = (templateId: number, name: string, role: DnD5eEntityDetails["role"], controllerUserIds: number[]): DnD5eEntityDetails => ({
  templateId, name, role, controllerUserIds, createdAt: "2026-01-01T00:00:00.000Z", source: "homebrew", imported: false,
  locallyEdited: false, ac: 15, hp: 40, speeds: { walk: 30 }, size: "medium", alignment: "neutral",
  abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
});

const onBoard = (instanceId: number, template: DnD5eEntityDetails, overrides: Partial<DnD5eEntity> = {}): DnD5eEntity => ({
  ...template, ...entity({ instanceId, templateId: template.templateId, maxHp: 40, currentHp: 40 }), ...overrides,
});

const neris = details(100, "Neris Voss", "pc", [PLAYER]);
const bram = details(101, "Bram", "pc", [PLAYER]);
const cora = details(102, "Cora", "pc", [7]);
const familiar = details(103, "Ember", "npc", [PLAYER]);
const goblin = details(104, "Goblin", "creature", []);

const combatant = (instanceId: number): CombatEventSource => ({ kind: "combatant", instanceId });

const player = (overrides: Partial<QuickSheetEligibilityInput>): ReturnType<typeof quickSheetEligibility> => quickSheetEligibility({
  viewer: { userId: PLAYER, isGm: false },
  isGm: false,
  visibleEntities: [],
  actionSource: { kind: "unknown" },
  authorizedTemplateIds: new Set([neris.templateId, bram.templateId]),
  isHistory: false,
  ...overrides,
});
const ids = (result: ReturnType<typeof quickSheetEligibility>) => result.openable.map(candidate => candidate.instanceId);

describe("quick sheet eligibility", () => {
  test("a player with one authorized PC on the board opens that instance", () => {
    const result = player({ visibleEntities: [onBoard(0, goblin), onBoard(1, neris)], authorizedTemplateIds: new Set([neris.templateId]) });
    expect(ids(result)).toEqual([1]);
    expect(result.defaultInstanceId).toBe(1);
  });

  test("with two eligible PCs the action-source combatant is the default, otherwise the first in board order", () => {
    const visibleEntities = [onBoard(0, neris), onBoard(1, bram)];
    expect(player({ visibleEntities, actionSource: combatant(1) })).toMatchObject({ defaultInstanceId: 1 });
    expect(ids(player({ visibleEntities, actionSource: combatant(1) }))).toEqual([0, 1]);
    expect(player({ visibleEntities, actionSource: { kind: "unknown" } }).defaultInstanceId).toBe(0);
    // A source that is not one of the player's eligible PCs falls back to the first.
    expect(player({ visibleEntities: [...visibleEntities, onBoard(2, familiar)], actionSource: combatant(2) }).defaultInstanceId).toBe(0);
  });

  test("P18-C2 · a GM's default is the action source's PC, else the first: no in-play, acting or remembered preference", () => {
    const gm = (overrides: Partial<QuickSheetEligibilityInput>) => quickSheetEligibility({
      viewer: { userId: 1, isGm: true }, isGm: true, visibleEntities: [], actionSource: { kind: "unknown" },
      authorizedTemplateIds: undefined, isHistory: false, ...overrides,
    });
    const visibleEntities = [onBoard(0, neris, { inGrave: true }), onBoard(1, bram), onBoard(2, goblin)];
    // A monster is selected and acting: the first PC opens even though it is in the Grave and the second is alive.
    expect(gm({ visibleEntities, actionSource: combatant(2), activeIds: [2] }).defaultInstanceId).toBe(0);
    // The action source's PC wins over the PC that is acting.
    expect(gm({ visibleEntities, actionSource: combatant(0), activeIds: [1], lastChosenId: 1 }).defaultInstanceId).toBe(0);
    expect(gm({ visibleEntities, actionSource: combatant(1), activeIds: [0] }).defaultInstanceId).toBe(1);
    // No source: the Grave-first fallback is the first PC in board order.
    expect(gm({ visibleEntities, actionSource: { kind: "unknown" } }).defaultInstanceId).toBe(0);
  });

  test("the default is the last eligible choice, then the sole acting PC, then the first in play before a Grave entry", () => {
    const visibleEntities = [onBoard(0, neris, { inGrave: true }), onBoard(1, bram), onBoard(2, neris)];
    const pick = (overrides: Partial<QuickSheetEligibilityInput>) => player({ visibleEntities, ...overrides }).defaultInstanceId;
    expect(pick({ lastChosenId: 2, activeIds: [1] })).toBe(2);
    expect(pick({ lastChosenId: 9, activeIds: [2] })).toBe(2);
    // Two acting PCs are not a sole actor; roster order with the Grave entry last decides.
    expect(pick({ activeIds: [1, 2] })).toBe(1);
    expect(pick({ activeIds: [] })).toBe(1);
    expect(player({ visibleEntities: [onBoard(0, neris, { inGrave: true })] }).defaultInstanceId).toBe(0);
  });

  test("a controlled PC missing from the authorized My Characters list is excluded, as is an unloaded list", () => {
    const visibleEntities = [onBoard(0, neris), onBoard(1, bram)];
    expect(ids(player({ visibleEntities, authorizedTemplateIds: new Set([bram.templateId]) }))).toEqual([1]);
    expect(player({ visibleEntities, authorizedTemplateIds: undefined })).toEqual({ openable: [], defaultInstanceId: undefined });
  });

  test("another player's PC, a hidden PC and a controlled NPC are excluded for a player", () => {
    const result = player({
      visibleEntities: [onBoard(0, cora), onBoard(1, familiar), onBoard(2, goblin)],
      authorizedTemplateIds: new Set([cora.templateId, familiar.templateId]),
    });
    expect(result).toEqual({ openable: [], defaultInstanceId: undefined });
    // The board passes only what the viewer is shown; a hidden PC never reaches eligibility.
    const visible = [onBoard(0, neris, { hidden: true }), onBoard(1, bram)].filter(candidate => !candidate.hidden);
    expect(ids(player({ visibleEntities: visible }))).toEqual([1]);
  });

  test("duplicate copies of one PC are separate openable instances of the same template", () => {
    const result = player({ visibleEntities: [onBoard(0, neris), onBoard(3, neris)], actionSource: combatant(3) });
    expect(result.openable.map(candidate => [candidate.instanceId, candidate.templateId])).toEqual([[0, 100], [3, 100]]);
    expect(result.defaultInstanceId).toBe(3);
  });

  test("a parked PC cannot supply a sheet or default even when its binding survives", () => {
    const visibleEntities = [onBoard(0, neris, { inReserve: true }), onBoard(1, bram)];
    const input = { visibleEntities, actionSource: combatant(0) };
    for (const result of [player(input), player({ ...input, isGm: true, viewer: { userId: 1, isGm: true } })]) {
      expect(ids(result)).toEqual([1]);
      expect(result.defaultInstanceId).toBe(1);
    }
  });

  test("a history board opens nothing, for a player or a GM", () => {
    const visibleEntities = [onBoard(0, neris)];
    expect(player({ visibleEntities, isHistory: true })).toEqual({ openable: [], defaultInstanceId: undefined });
    expect(quickSheetEligibility({
      viewer: { userId: 1, isGm: true }, isGm: true, visibleEntities, actionSource: combatant(0), authorizedTemplateIds: undefined, isHistory: true,
    })).toEqual({ openable: [], defaultInstanceId: undefined });
  });

  test("a GM opens every visible PC, whoever controls it, without a My Characters list", () => {
    const result = quickSheetEligibility({
      viewer: { userId: 1, isGm: true },
      isGm: true,
      visibleEntities: [onBoard(0, goblin), onBoard(1, cora), onBoard(2, neris, { hidden: true }), onBoard(3, familiar)],
      actionSource: { kind: "environment" },
      authorizedTemplateIds: undefined,
      isHistory: false,
    });
    expect(ids(result)).toEqual([1, 2]);
    expect(result.defaultInstanceId).toBe(1);
  });
});
