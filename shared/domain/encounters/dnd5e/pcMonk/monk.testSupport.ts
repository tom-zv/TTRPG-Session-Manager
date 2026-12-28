import type { PcBuild, PcClassId, PcFeature, PcManualPoolId, PcPlayState, PcPoolDefinition, PcRest, PcSheet, PcSheetCommandKind } from "shared/DTO/pcSheets/types.js";
import { entity } from "../pcAcquire/fixtures.testSupport.js";
import { initialPcBuild, initialPcPlayState, projectPcSheet, type PcSheetInput } from "../pcSheet.js";
import { PC_MONK_MARK, type PcMonkGrant, type PcMonkRule } from "./grants.js";
import type { PcMonkCommand } from "shared/DTO/pcSheets/monk.js";
import { applyPcSheetCommand } from "../pcResources.js";
import { validatePcSheetCommand } from "../pcSheetValidation.js";

export const classId = "monk" as PcClassId;
export const focusId = "focus-points" as PcManualPoolId;
export const marked = (rule: PcMonkRule, ...marks: string[]) => ({ name: rule, applied: [PC_MONK_MARK + rule, ...marks] });

export const feature = (id: PcMonkGrant, patch: Partial<PcFeature> = {}): PcFeature => ({
  id: id as PcFeature["id"], name: id, category: "class", classId, choices: [], paragraphs: [],
  source: id === "martialArts" ? marked(id, "effect.weapon=monk2024", "effect.unarmed=monk2024", "effect.armor=monk") : marked(id),
  ...patch,
});

export const counter = (name: string, amount: number): PcPoolDefinition => ({
  id: name as PcManualPoolId, resourceKey: name, label: name, capacity: amount, source: { name },
  scaling: { kind: "fixed", amount, classId }, recovery: [{ on: "long", kind: "all" }],
});

export function held(level: number, path?: PcMonkRule, grants: (PcMonkGrant | PcFeature)[] = [], patch: Partial<PcBuild> = {}): PcBuild {
  const build = initialPcBuild(entity);
  return {
    ...build,
    classes: [{ id: classId, origin: marked("monk"), level, hitDie: 8, ...(path ? { subclass: marked(path) } : {}),
      rules: { unarmoredMovementByLevel: [0, 10, 10, 10, 10, 15, 15, 15, 15, 20, 20, 20, 20, 25, 25, 25, 25, 30, 30, 30] } }],
    features: [feature("martialArts"), feature("dexterous"), feature("unarmed"), ...(level >= 2 ? [feature("focus")] : []),
      ...grants.map(grant => typeof grant === "string" ? feature(grant) : grant)],
    pools: level >= 2 ? [{ ...counter(focusId, level), recovery: [{ on: "short", kind: "all" }, { on: "long", kind: "all" }] }] : [],
    training: { ...build.training, weapons: ["Simple", "Scimitar", "Shortsword", "Hand Crossbow"] },
    ...patch,
  };
}

export function sheetOf(build: PcBuild, input: Partial<PcSheetInput> = {}, commands: PcSheetCommandKind[] = ["rest", "monk"]): PcSheet {
  return projectPcSheet({
    entity: { ...entity, abilityScores: { ...entity.abilityScores, str: 8, dex: 18 } },
    build, context: { campaignId: 3, authority: { kind: "persistent" }, capabilities: { editBuild: true, commands, liveActions: false } },
    ...input,
  });
}
export const play = (values: Partial<PcPlayState>) => ({ ...initialPcPlayState(), ...values });

type Parameters = Omit<PcMonkCommand, "kind" | "action" | "option">;
export function attempt(sheet: PcSheet, action: string, option: string, values: Parameters = {}, reaction = false) {
  const input = validatePcSheetCommand({ kind: "monk", expected: sheet.revisions, action, option, ...values });
  if (!input.ok) throw new Error(JSON.stringify(input.issues));
  return applyPcSheetCommand(sheet, input.value, reaction ? { reaction: true } : {});
}

export function use(sheet: PcSheet, action: string, option: string, values: Parameters = {}, reaction = false) {
  const result = attempt(sheet, action, option, values, reaction);
  return changed(sheet, result);
}

export function rest(sheet: PcSheet, rest: PcRest) {
  const input = validatePcSheetCommand({ kind: "rest", expected: { build: sheet.revisions.build, play: sheet.revisions.play }, rest });
  if (!input.ok) throw new Error(JSON.stringify(input.issues));
  return changed(sheet, applyPcSheetCommand(sheet, input.value));
}

export function changed(sheet: PcSheet, result: ReturnType<typeof applyPcSheetCommand>) {
  if (!result.ok) throw new Error(JSON.stringify(result.issue));
  return projectPcSheet({
    entity: sheet.entity, build: result.change.build ?? sheet.build, inventory: result.change.items ?? sheet.inventory.items,
    context: sheet.context, play: result.change.play ?? sheet.play, revisions: result.revisions,
    currentHp: result.change.currentHp ?? sheet.vitals.currentHp,
  });
}

export function brewer(level: number) {
  const build = held(level, "brews", ["step", "patient", "brewTechnique", "leap", "redirect", "brew", "heightened", "wizened", "masterBrewer", "frenzy"]);
  build.pools.push(counter("mystic-brew", 1), {
    ...counter("refreshing-dip", 0),
    scaling: { kind: "formula", by: "classLevel", classId: build.classes[0].id, factor: 0.5, ability: "wis" },
    // An existing character may still have the first imported recovery rules.
    recovery: [{ on: "short", kind: "all" }, { on: "long", kind: "all" }],
  });
  return build;
}
