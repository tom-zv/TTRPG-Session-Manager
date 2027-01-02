import { describe, expect, test } from "vitest";
import type { PcBuild, PcClassId, PcFeatureId, PcManualPoolId, PcSpellId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { entity } from "./pcAcquire/fixtures.testSupport.js";
import { castCandidates, pcCastPaymentAmount } from "./pcCastCandidates.js";
import { PSIONIC_SORCERY_MARK, psionicSorceryCast } from "./pcPsionicSorcery.js";
import { applyPcSheetCommand, calculatePcSheetPreview, previewPcSheetCommand } from "./pcResources.js";
import { initialPcBuild, initialPcPlayState, projectPcSheet } from "./pcSheet.js";
import { pcSpellKey, pcSpellMark } from "./pcSpellGrants.js";

const CLASS_ID = "class-sorc" as PcClassId;
const SOURCE_ID = "source-sorc" as PcSpellSourceId;
const POINTS_ID = "pool-points" as PcManualPoolId;

function sorcererSheet(level: number, withFeature = true) {
  const choiceKey = "spells-1-known-3-1";
  const exchangedId = "spell-exchanged" as PcSpellId;
  const cantripId = "spell-mind-sliver" as PcSpellId;
  const departedId = "spell-departed" as PcSpellId;
  const ordinaryId = "spell-ordinary" as PcSpellId;
  const line = pcSpellKey(`200:spell:choice.${choiceKey}.701`, "spells-1", undefined, undefined);
  const cantripLine = pcSpellKey("200:spell:grant.ms", "spells-1", undefined, undefined);
  const build: PcBuild = {
    ...initialPcBuild(entity),
    classes: [{
      id: CLASS_ID, level, hitDie: 6,
      origin: { name: "Sorcerer", catalogId: 100, choices: [] },
      rules: { spellcasting: { ability: "cha", progression: "full", preparation: "known", countByLevel: [2, 3, 4, 5, 6, 7] } },
      subclass: {
        name: "Aberrant Mind", catalogId: 200,
        choices: [{ key: choiceKey, selections: [{ key: "pick-1", label: "Suggestion", spellId: 701 }] }],
        applied: [
          pcSpellMark(exchangedId, line, 3, "classLevel", choiceKey),
          pcSpellMark(cantripId, cantripLine, 1, "classLevel"),
        ],
      },
    }],
    features: withFeature ? [{
      id: "feature-ps" as PcFeatureId, name: "Psionic Sorcery", category: "subclass", classId: CLASS_ID,
      source: { name: "Psionic Sorcery", catalogId: 201, applied: [PSIONIC_SORCERY_MARK] }, choices: [], paragraphs: [],
    }] : [],
    pools: [{
      id: POINTS_ID, label: "Sorcery Points", resourceKey: "sorcery-points", capacity: 0,
      scaling: { kind: "formula", by: "classLevel", factor: 1, classId: CLASS_ID },
      source: { name: "Sorcerer", catalogId: 100 }, recovery: [{ on: "long", kind: "all" }],
    }],
    spellSources: [{
      id: SOURCE_ID, classId: CLASS_ID, origin: { name: "Sorcerer", catalogId: 100 },
      spells: [
        { id: exchangedId, name: "Suggestion", level: 2, spellId: 701, availability: "learned" },
        { id: cantripId, name: "Mind Sliver", level: 0, spellId: 700, availability: "learned" },
        { id: departedId, name: "Calm Emotions", level: 2, spellId: 702, availability: "learned" },
        { id: ordinaryId, name: "Shield", level: 1, spellId: 703, availability: "learned" },
      ],
    }],
  };
  return {
    sheet: projectPcSheet({
      entity, build, play: initialPcPlayState(), currentHp: 30, revisions: { build: 1, play: 1, inventory: 1 },
      context: {
        campaignId: 1, authority: { kind: "persistent" },
        capabilities: { editBuild: true, liveActions: true, commands: ["cast", "spendPool"] },
      },
    }),
    ids: { exchangedId, cantripId, departedId, ordinaryId },
  };
}

describe("Psionic Sorcery dynamic spell payment", () => {
  test("pays Sorcery Points equal to the spell level for an exchanged Psionic Spell, and refuses departed, cantrip and ordinary spells", () => {
    const { sheet, ids } = sorcererSheet(6);
    const spellOf = (id: PcSpellId) => sheet.calculated.spells.find(entry => entry.id === id)!;

    expect(psionicSorceryCast(sheet.build, spellOf(ids.exchangedId))).toEqual({ poolId: POINTS_ID, amount: 2 });
    expect(pcCastPaymentAmount(spellOf(ids.exchangedId), { kind: "resource", poolId: POINTS_ID })).toBe(2);
    expect(pcCastPaymentAmount(spellOf(ids.exchangedId), { kind: "slot", poolId: "slot:2" as never })).toBe(1);
    expect(pcCastPaymentAmount(spellOf(ids.exchangedId), { kind: "atWill" })).toBe(0);
    expect(castCandidates(sheet, spellOf(ids.exchangedId))).toContainEqual({
      payment: { kind: "resource", poolId: POINTS_ID }, label: "2 of Sorcery Points",
    });

    const cast = applyPcSheetCommand(sheet, {
      kind: "cast", sourceId: SOURCE_ID, spellId: ids.exchangedId,
      payment: { kind: "resource", poolId: POINTS_ID }, expected: { build: 1, play: 1 },
    });
    expect(cast).toMatchObject({ ok: true, change: { play: { spent: { [POINTS_ID]: 2 } } } });

    // Departed spell, Mind Sliver cantrip, and ordinary Sorcerer spell cannot use Sorcery Points.
    for (const id of [ids.departedId, ids.cantripId, ids.ordinaryId]) {
      expect(psionicSorceryCast(sheet.build, spellOf(id))).toBeUndefined();
      const refused = applyPcSheetCommand(sheet, {
        kind: "cast", sourceId: SOURCE_ID, spellId: id,
        payment: { kind: "resource", poolId: POINTS_ID }, expected: { build: 1, play: 1 },
      });
      expect(refused.ok).toBe(false);
    }
  });

  test("requires Sorcerer level 6+, the Psionic Sorcery mark, and enough unspent Sorcery Points", () => {
    const level5 = sorcererSheet(5);
    expect(psionicSorceryCast(level5.sheet.build, level5.sheet.calculated.spells[0])).toBeUndefined();

    const noFeature = sorcererSheet(6, false);
    expect(psionicSorceryCast(noFeature.sheet.build, noFeature.sheet.calculated.spells[0])).toBeUndefined();

    const { sheet, ids } = sorcererSheet(6);
    const projected = projectPcSheet({
      entity: sheet.entity, build: sheet.build, play: { ...sheet.play, spent: { [POINTS_ID]: 5 } }, currentHp: 30,
      revisions: sheet.revisions, context: sheet.context,
    });
    const refused = applyPcSheetCommand(projected, {
      kind: "cast", sourceId: SOURCE_ID, spellId: ids.exchangedId,
      payment: { kind: "resource", poolId: POINTS_ID }, expected: { build: 1, play: 1 },
    });
    expect(refused.ok).toBe(false);
  });

  test("SL-R5: retains server-projected psionicPoolId on a player sheet when a held Psionic Spell is hidden and its choice spellId is redacted", () => {
    const { sheet, ids } = sorcererSheet(7);
    // Simulate pcSheetView redaction of a hidden Psionic Spell: the choice loses spellId, while the projected spell keeps psionicPoolId.
    const redacted = {
      ...sheet,
      build: {
        ...sheet.build,
        classes: sheet.build.classes.map(entry => ({
          ...entry,
          subclass: entry.subclass && {
            ...entry.subclass,
            choices: (entry.subclass.choices ?? []).map(choice => ({
              ...choice,
              selections: choice.selections.map(({ spellId: _omitted, ...rest }) => rest),
            })),
          },
        })),
      },
    };
    const previewed = calculatePcSheetPreview(redacted).spells.find(entry => entry.id === ids.exchangedId)!;
    expect(previewed.psionicPoolId).toBe(POINTS_ID);
    expect(castCandidates(redacted, previewed)).toContainEqual({
      payment: { kind: "resource", poolId: POINTS_ID }, label: "2 of Sorcery Points",
    });
    const planned = previewPcSheetCommand(redacted, {
      kind: "cast", sourceId: SOURCE_ID, spellId: ids.exchangedId,
      payment: { kind: "resource", poolId: POINTS_ID }, expected: { build: 1, play: 1 },
    });
    expect(planned).toMatchObject({ ok: true, change: { play: { spent: { [POINTS_ID]: 2 } } } });
  });
});
