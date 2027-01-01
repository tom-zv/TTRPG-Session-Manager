import type { PcBuild, PcClassId, PcFeature, PcManualPoolId, PcPlayState, PcSheetCommandKind } from "shared/DTO/pcSheets/types.js";
import type { WizardBeast, WizardState } from "shared/DTO/pcSheets/wizard.js";
import { entity } from "../pcAcquire/fixtures.testSupport.js";
import { initialPcBuild, initialPcPlayState, projectPcSheet, type PcSheetInput } from "../pcSheet.js";
import { WIZARD_MARK, type WizardFeature, type WizardTradition } from "./features.js";

export const classId = "arcane" as PcClassId;
const marked = (name: string) => ({ name, applied: [WIZARD_MARK + name] });
export function wizardBuild(tradition: WizardTradition, ...features: (WizardFeature | [WizardFeature, string, number])[]): PcBuild {
  const build = initialPcBuild(entity);
  build.classes = [{ id: classId, origin: marked("wizard"), rulesClass: "wizard", hitDie: 6, level: 14, subclass: marked(tradition) }];
  for (const grant of features) {
    const name = typeof grant === "string" ? grant : grant[0];
    const source = marked(name);
    const feature: PcFeature = {
      id: name as PcFeature["id"], classId, source, name, category: "class", choices: [], paragraphs: [],
    };
    if (typeof grant !== "string") {
      const [, resourceKey, amount] = grant;
      const id = resourceKey as PcManualPoolId;
      feature.poolIds = [id];
      build.pools.push({ id, source, label: name, resourceKey, capacity: amount, scaling: { kind: "fixed", classId, amount },
        recovery: [{ on: "long", kind: "all" }] });
    }
    build.features.push(feature);
  }
  return build;
}

export const wizardPlay = (state: Partial<WizardState>, overrides?: Partial<PcPlayState>): PcPlayState =>
  ({ ...initialPcPlayState(), wizards: [{ classId, ...state }], ...overrides });

export const wizardSheet = (build: PcBuild, play: PcPlayState, input: Partial<PcSheetInput> = {},
  commands: PcSheetCommandKind[] = ["cast", "wizard", "damage", "rest"]) => projectPcSheet({
  entity: { ...entity, ac: 12, abilityScores: { ...entity.abilityScores, int: 18, str: 8, wis: 12 } },
  build, play, context: { campaignId: 3, authority: { kind: "persistent" }, capabilities: { editBuild: true, commands, liveActions: false } },
  ...input,
});

export const wolf: WizardBeast = {
  name: "Wolf", source: "XMM", cr: 0.25, ac: 12, hp: 11, size: "medium", speeds: { walk: 40 },
  abilityScores: { str: 14, dex: 15, con: 12, int: 3, wis: 12, cha: 6 },
};
