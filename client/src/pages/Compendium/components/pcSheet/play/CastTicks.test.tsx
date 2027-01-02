import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { PcBuild, PcClassId, PcFeature, PcManualPoolId, PcSheet, PcSheetCommand, PcSpellId, PcSpellSourceId, PcSpellView } from "shared/DTO/pcSheets/types.js";
import type { Spell } from "shared/domain/dnd5e/spell.js";
import { normalizeEffects } from "shared/domain/encounters/dnd5e/combat/legacyConditions.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { PSIONIC_SORCERY_MARK } from "shared/domain/encounters/dnd5e/pcPsionicSorcery.js";
import { pcSpellKey, pcSpellMark } from "shared/domain/encounters/dnd5e/pcSpellGrants.js";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import type { UseActionRequest } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { useCombatTargets } from "src/pages/EncounterManager/hooks/useCombatTargets.js";
import type { Board } from "src/pages/EncounterManager/components/dnd5e/Shared/Effects/useEffectPicker.js";
import { UseForm } from "src/pages/EncounterManager/components/dnd5e/Shared/UseAction/UseForm.js";
import { newDraft, type UsePick } from "src/pages/EncounterManager/components/dnd5e/Shared/UseAction/useDraft.js";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import { http } from "msw";
import { WIZARD_MARK } from "shared/domain/encounters/dnd5e/pcWizard/features.js";
import { server } from "src/test/msw/server.js";
import { json } from "src/test/msw/handlers.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { PcSheetAdapterContext, type PcSheetAdapter } from "../adapter.js";
import { nerisVoss, reprojectSheet } from "../testSupport/fixtures.js";
import { applyLocally, renderSheet, saveLocally } from "../testSupport/renderSheet.js";
import { PcCommandScope } from "../useCommand.js";
import { CastPopover } from "./CastPopover.js";

vi.mock("src/pages/EncounterManager/api/dnd5e/encounters/query/useProposals.js", () => ({
  useSendProposal: () => async () => ({ ok: true }),
}));
vi.mock("src/pages/EncounterManager/api/dnd5e/encounters/query/useDamagePreview.js", () => ({
  useDamagePreview: () => ({ status: "idle", refresh: () => {} }),
}));
vi.mock("src/pages/Compendium/api/query/usePcSheet.js", () => ({ usePcSheet: () => ({ data: undefined }) }));

beforeEach(installLayoutApis);
afterEach(cleanup);

const CLASS_ID = "sorc" as PcClassId;
const SOURCE_ID = "sorc-spells" as PcSpellSourceId;
const POINTS_ID = "sorcery-points" as PcManualPoolId;
const HUNGER_ID = "hunger" as PcSpellId;
const COUNTER_ID = "counter" as PcSpellId;
const QUICK_ID = "quickened" as PcFeature["id"];

function aberrantMindSheet(pointsLeft = 4): PcSheet {
  const hungerKey = "spells-1-known-5-1";
  const counterKey = "spells-1-known-5-2";
  const hungerLine = pcSpellKey(`200:spell:choice.${hungerKey}.701`, "spells-1", undefined, undefined);
  const counterLine = pcSpellKey(`200:spell:choice.${counterKey}.702`, "spells-1", undefined, undefined);
  const build: PcBuild = {
    ...nerisVoss.build,
    classes: [{
      id: CLASS_ID, level: 6, hitDie: 6,
      origin: { name: "Sorcerer", catalogId: 100, choices: [] },
      subclass: {
        name: "Aberrant Mind", catalogId: 200,
        choices: [
          { key: hungerKey, selections: [{ key: "pick-1", label: "Hunger of Hadar", spellId: 701 }] },
          { key: counterKey, selections: [{ key: "pick-1", label: "Counterspell", spellId: 702 }] },
        ],
        applied: [
          pcSpellMark(HUNGER_ID, hungerLine, 5, "classLevel", hungerKey),
          pcSpellMark(COUNTER_ID, counterLine, 5, "classLevel", counterKey),
        ],
      },
      rules: { spellcasting: { ability: "cha", progression: "full", preparation: "known", countByLevel: [2, 3, 4, 5, 6, 7] } },
    }],
    features: [
      {
        id: "psionic" as PcFeature["id"], name: "Psionic Sorcery", category: "subclass", classId: CLASS_ID,
        source: { name: "Psionic Sorcery", catalogId: 201, applied: [PSIONIC_SORCERY_MARK] }, choices: [], paragraphs: [],
      },
      {
        id: QUICK_ID, name: "Quickened Spell", category: "class", classId: CLASS_ID,
        source: { name: "Quickened Spell", catalogId: 202, applied: ["cast.quickened=2"] }, choices: [], paragraphs: [],
      },
    ],
    pools: [{
      id: POINTS_ID, label: "Sorcery Points", resourceKey: "sorcery-points", capacity: 0,
      scaling: { kind: "formula", by: "classLevel", factor: 1, classId: CLASS_ID },
      source: { name: "Sorcerer", catalogId: 100 }, recovery: [{ on: "long", kind: "all" }],
    }],
    spellSources: [{
      id: SOURCE_ID, classId: CLASS_ID, origin: { name: "Sorcerer", catalogId: 100 },
      spells: [
        { id: HUNGER_ID, name: "Hunger of Hadar", level: 3, spellId: 701, availability: "alwaysPrepared" },
        { id: COUNTER_ID, name: "Counterspell", level: 3, spellId: 702, availability: "alwaysPrepared" },
      ],
    }],
  };
  const base = reprojectSheet(nerisVoss, {
    build,
    play: {
      ...nerisVoss.play,
      spent: { [POINTS_ID]: 6 - pointsLeft, "slot:3": 3 },
    },
  });
  return {
    ...base,
    featureCatalog: {
      202: {
        kind: "optionalFeature", revision: 1, origin: "imported",
        uses: [{ key: "quick", name: "Quickened Spell", onCast: { group: "metamagic", takes: "bonus action" }, cost: { pool: "sorcery-points", amount: 2 }, limit: "turn", steps: [] }],
      },
    },
    calculated: {
      ...base.calculated,
      spells: base.calculated.spells.map(row =>
        row.id === HUNGER_ID ? { ...row, details: HUNGER_DETAILS }
          : row.id === COUNTER_ID ? { ...row, details: COUNTER_DETAILS }
            : row),
    },
  };
}

const HUNGER_DETAILS: NonNullable<PcSpellView["details"]> = {
  castingTime: "1 action", range: "150 feet", duration: "1 minute", concentration: true, components: "V, S, M", paragraphs: ["Cold void."],
};
const COUNTER_DETAILS: NonNullable<PcSpellView["details"]> = {
  castingTime: "1 reaction", range: "60 feet", duration: "Instantaneous", components: "S", paragraphs: ["Interrupt a spell."],
};

const HUNGER_SPELL: Spell = {
  id: 701, name: "Hunger of Hadar", source: "XPHB", level: 3, school: "conjuration", ritual: false, concentration: true,
  castingTime: "1 action", castingUnit: "action", components: { v: true, s: true, m: true }, classes: ["Warlock"],
  damageTypes: ["cold"], saves: ["dex"], aliases: [], range: "150 feet", materialConsumed: false, duration: "1 minute",
  description: "Cold void.", conditions: [], cast: { steps: [] }, revision: 1, locallyEdited: false,
};

describe("Psionic Sorcery cast pricing (SL-R2)", () => {
  test("sheet CastPopover reserves all 3 Sorcery Points for a level 3 Psionic Spell, disabling Quickened Spell (2) with 4 points left", async () => {
    const sheet = aberrantMindSheet(4);
    const anchor = document.createElement("button");
    document.body.appendChild(anchor);
    renderSheet(<CastPopover anchor={anchor} sourceId={SOURCE_ID} spellId={HUNGER_ID} onClose={() => {}} />, { sheet });

    const quick = await screen.findByRole("checkbox", { name: /Quickened Spell/i });
    expect(quick).toBeDisabled();
    expect(screen.getByText("Needs 2 · 1 left")).toBeInTheDocument();
    anchor.remove();
  });

  test("spent reaction priceOf deducts all 3 Sorcery Points (4 → 1) for a level 3 Psionic Spell", async () => {
    const withDetails = aberrantMindSheet(4);
    const anchor = document.createElement("button");
    document.body.appendChild(anchor);
    const adapter: PcSheetAdapter = {
      sheet: withDetails,
      context: withDetails.context,
      role: "owner",
      run: async (command: PcSheetCommand) => applyLocally(withDetails, command),
      saveBuild: async change => saveLocally(withDetails, change),
      refresh: async () => {},
      reactions: {
        name: "Neris Voss",
        spent: true,
        used: () => "Opportunity attack",
        seen: { start: 1, count: 1 },
        locked: false,
        use: async () => ({ kind: "ok", sheet: withDetails }),
      },
    };
    renderWithProviders(
      <PcSheetAdapterContext.Provider value={adapter}>
        <PcCommandScope>
          <CastPopover anchor={anchor} sourceId={SOURCE_ID} spellId={COUNTER_ID} onClose={() => {}} />
        </PcCommandScope>
      </PcSheetAdapterContext.Provider>,
      { user: testUser() },
    );

    expect(await screen.findByText("Sorcery Points · 4 → 1")).toBeInTheDocument();
    anchor.remove();
  });

  test("fight UseForm reserves all 3 Sorcery Points for a level 3 Psionic Spell, disabling Quickened Spell (2) with 4 points left", async () => {
    const sheet = aberrantMindSheet(4);
    const RUN = "11111111-1111-4111-8111-111111111111";
    const members = [1, 2].map(id => ({
      ...nerisVoss.entity, ...entity({ instanceId: id, templateId: id, maxHp: 40, currentHp: 20 }),
      name: `Member ${id}`, role: id === 1 ? "pc" : "creature", affiliation: id === 1 ? "party" : "enemy",
      controllerRevision: 0, controllerUserIds: [1], actions: [],
    }) as unknown as DnD5eEntity);
    const encounter = state(3, { id: 7, version: 1, entityStates: members });
    const roster = rosterState(encounter);
    const effects = normalizeEffects(roster);
    const pick: UsePick = { kind: "spell", sourceId: SOURCE_ID, entryId: HUNGER_ID };

    function Harness() {
      const targets = useCombatTargets({
        player: { turnName: "" },
        scope: "board", phase: "running", members, seen: { version: 1, play: 1 }, actionSource: { kind: "unknown" }, heading: { current: null },
        actions: { combat: { useAction: async (_request: UseActionRequest) => {} } } as never,
      });
      const board = {
        viewer: { userId: 1, isGm: false, campaignId: 1 }, encounterId: 7, reads: { run: RUN }, members, effects,
        impliedConditions: true, hpDisplay: () => "exact",
      } as unknown as Board;
      if (!targets.draft) return <button type="button" onClick={() => targets.beginUse({ ids: [], use: { ...newDraft(), pick, actor: { instanceId: 1, templateId: 1, controllerRevision: 0 } } })}>Open</button>;
      return <UseForm board={board} targets={targets} actor={members[0]} pick={pick} sheet={sheet} records={{ spell: HUNGER_SPELL }} />;
    }

    renderSheet(<Harness />, { sheet });
    fireEvent.click(screen.getByRole("button", { name: "Open" }));

    const quick = await screen.findByRole("checkbox", { name: /Quickened Spell/i });
    expect(quick).toBeDisabled();
    expect(screen.getByText("Needs 2 · 1 left")).toBeInTheDocument();
  });
});

describe("Wizard cast options on the sheet (6c)", () => {
  const WIZ_CLASS = "wiz" as PcClassId, WIZ_SOURCE = "wiz-spells" as PcSpellSourceId;
  const HOLD_ID = "hold" as PcSpellId, FIRE_ID = "fire" as PcSpellId;
  const SPLIT_POOL = "split-pool" as PcManualPoolId, FREE_POOL = "free-pool" as PcManualPoolId;

  const HOLD_SPELL: Spell = {
    id: 711, name: "Hold Person", source: "XPHB", level: 2, school: "enchantment", ritual: false, concentration: true,
    castingTime: "1 action", castingUnit: "action", components: { v: true, s: true, m: true }, classes: ["Wizard"],
    damageTypes: [], saves: ["wis"], aliases: [], range: "60 feet", materialConsumed: false, duration: "1 minute",
    description: "Paralyze.", conditions: ["paralyzed"], revision: 1, locallyEdited: false,
    cast: { steps: [{ targets: { who: "creatures", count: { base: 1, perLevel: 1 }, creatureTypes: ["humanoid"] }, test: { kind: "save", ability: "wis" }, results: [{ on: "landed", kind: "effect" }] }], effect: { duration: { kind: "manual" } } },
  };
  const FIRE_SPELL: Spell = {
    id: 712, name: "Fireball", source: "XPHB", level: 3, school: "evocation", ritual: false, concentration: false,
    castingTime: "1 action", castingUnit: "action", components: { v: true, s: true, m: true }, classes: ["Wizard"],
    damageTypes: ["fire"], saves: ["dex"], aliases: [], range: "150 feet", materialConsumed: false, duration: "Instantaneous",
    description: "Boom.", conditions: [], revision: 1, locallyEdited: false,
    cast: { steps: [{ targets: { who: "creatures", count: null }, test: { kind: "save", ability: "dex" }, results: [{ on: "landed", kind: "damage", damageTypes: ["fire"], half: true, amount: { dice: { base: 8, sides: 6, perLevel: 1 } } }] }] },
  };

  function wizardSheet({ freeOnly = false, spentSplit = 0 } = {}): PcSheet {
    const build: PcBuild = {
      ...nerisVoss.build,
      classes: [{
        id: WIZ_CLASS, level: 6, hitDie: 6,
        origin: { name: "Wizard", catalogId: 300, choices: [], applied: [WIZARD_MARK + "wizard"] },
        subclass: { name: "Evoker", catalogId: 301, choices: [], applied: [WIZARD_MARK + "evoker"] },
        rules: { spellcasting: { ability: "int", progression: "full", preparation: "prepared", countByLevel: [4, 5, 6, 7, 9, 10] } },
      }],
      features: [
        { id: "split-f" as PcFeature["id"], name: "Split Enchantment", category: "subclass", classId: WIZ_CLASS, poolIds: [SPLIT_POOL], source: { name: "Split Enchantment", catalogId: 302 }, choices: [], paragraphs: [] },
        { id: "sculpt-f" as PcFeature["id"], name: "Sculpt Spells", category: "subclass", classId: WIZ_CLASS, source: { name: "Sculpt Spells", catalogId: 303, applied: [WIZARD_MARK + "sculpt"] }, choices: [], paragraphs: [] },
      ],
      pools: [
        { id: SPLIT_POOL, label: "Split Enchantment", resourceKey: "split-enchantment", capacity: 2, source: { name: "Split Enchantment", catalogId: 302 }, recovery: [{ on: "long", kind: "all" }] },
        { id: FREE_POOL, label: "Free Hold", capacity: 1, source: { name: "Feat" }, recovery: [{ on: "long", kind: "all" }] },
      ],
      spellSources: [{
        id: WIZ_SOURCE, classId: WIZ_CLASS, origin: { name: "Wizard", catalogId: 300 },
        spells: [
          { id: HOLD_ID, name: "Hold Person", level: 2, spellId: 711, availability: "alwaysPrepared", freeUsePoolId: FREE_POOL, withSlot: !freeOnly,
            magic: { school: "enchantment", castingUnit: "action", damage: [], save: true } },
          { id: FIRE_ID, name: "Fireball", level: 3, spellId: 712, availability: "alwaysPrepared",
            magic: { school: "evocation", castingUnit: "action", damage: ["fire"], save: true } },
        ],
      }],
    };
    const base = reprojectSheet(nerisVoss, { build, play: { ...nerisVoss.play, spent: { [SPLIT_POOL]: spentSplit } } });
    return {
      ...base,
      featureCatalog: {
        302: { kind: "subclassFeature", revision: 1, origin: "imported", uses: [{ key: "split", name: "Split Enchantment", onCast: { school: "enchantment", slot: true, change: "twin" }, cost: { pool: "split-enchantment", amount: 1 }, steps: [] }] },
        303: { kind: "subclassFeature", revision: 1, origin: "imported", uses: [{ key: "sculpt", name: "Sculpt Spells", onCast: { school: "evocation", change: "sculpt" }, steps: [] }] },
      },
    };
  }

  function renderPopover(sheet: PcSheet, spellId: PcSpellId, anchor: HTMLElement) {
    const adapter: PcSheetAdapter = {
      sheet, context: sheet.context, role: "owner",
      run: async (command: PcSheetCommand) => applyLocally(sheet, command),
      saveBuild: async change => saveLocally(sheet, change),
      refresh: async () => {},
    };
    return renderWithProviders(
      <PcSheetAdapterContext.Provider value={adapter}>
        <PcCommandScope>
          <CastPopover anchor={anchor} sourceId={WIZ_SOURCE} spellId={spellId} onClose={() => {}} />
        </PcCommandScope>
      </PcSheetAdapterContext.Provider>,
      { user: testUser() },
    );
  }

  test("free cast does not offer Split Enchantment, switching to a slot does, and Fireball offers Sculpt without repeating its old note", async () => {
    server.use(
      http.get("/api/dnd5e/spells/711", () => json({ spell: HOLD_SPELL })),
      http.get("/api/dnd5e/spells/712", () => json({ spell: FIRE_SPELL })),
    );
    const anchor = document.createElement("button");
    document.body.appendChild(anchor);
    const first = renderPopover(wizardSheet(), HOLD_ID, anchor);
    const payWith = await screen.findByRole("combobox", { name: "Pay with" });
    expect(screen.queryByRole("checkbox", { name: /Split Enchantment/i })).toBeNull();
    fireEvent.change(payWith, { target: { value: "slot:slot:2" } });
    expect(await screen.findByRole("checkbox", { name: /Split Enchantment/i })).toBeEnabled();
    first.unmount();

    const freeOnly = renderPopover(wizardSheet({ freeOnly: true }), HOLD_ID, anchor);
    await screen.findByRole("button", { name: /Free Hold/i });
    expect(screen.queryByRole("checkbox", { name: /Split Enchantment/i })).toBeNull();
    freeOnly.unmount();

    renderPopover(wizardSheet(), FIRE_ID, anchor);
    expect(await screen.findByRole("checkbox", { name: /Sculpt Spells/i })).toBeEnabled();
    expect(screen.queryByText(/protect 4 at base level/i)).toBeNull();
    anchor.remove();
  });

  test("sheet CastPopover hides the one-Metamagic note when live rolls show Innate Sorcery running with Sorcery Incarnate, and warns on three", async () => {
    const base = aberrantMindSheet(6);
    const sorcWithMm: PcSheet = {
      ...base,
      build: {
        ...base.build,
        features: [
          ...base.build.features,
          { id: "incarnate" as PcFeature["id"], name: "Sorcery Incarnate", category: "class", classId: CLASS_ID, source: { name: "Sorcery Incarnate", catalogId: 203 }, choices: [], paragraphs: [] },
        ],
      },
      featureCatalog: {
        202: {
          kind: "optionalFeature", revision: 1, origin: "imported",
          uses: [
            { key: "subtle", name: "Subtle Spell", onCast: { group: "metamagic" }, cost: { pool: "sorcery-points", amount: 1 }, steps: [] },
            { key: "distant", name: "Distant Spell", onCast: { group: "metamagic" }, cost: { pool: "sorcery-points", amount: 1 }, steps: [] },
            { key: "extended", name: "Extended Spell", onCast: { group: "metamagic" }, cost: { pool: "sorcery-points", amount: 1 }, steps: [] },
          ],
        },
        203: { kind: "classFeature", revision: 1, origin: "imported", uses: [{ key: "innate-points", name: "Innate Sorcery", steps: [] }] },
      },
      calculated: {
        ...base.calculated,
        rolls: [...base.calculated.rolls, { id: "effect:innate sorcery", source: "Innate Sorcery", to: "dc", amount: 1, running: true } as never],
      },
    };
    const anchor = document.createElement("button");
    document.body.appendChild(anchor);
    const adapter: PcSheetAdapter = {
      sheet: sorcWithMm, context: sorcWithMm.context, role: "owner",
      run: async (command: PcSheetCommand) => applyLocally(sorcWithMm, command),
      saveBuild: async change => saveLocally(sorcWithMm, change),
      refresh: async () => {},
    };
    renderWithProviders(
      <PcSheetAdapterContext.Provider value={adapter}>
        <PcCommandScope>
          <CastPopover anchor={anchor} sourceId={SOURCE_ID} spellId={HUNGER_ID} onClose={() => {}} />
        </PcCommandScope>
      </PcSheetAdapterContext.Provider>,
      { user: testUser() },
    );

    fireEvent.click(await screen.findByRole("checkbox", { name: /Subtle Spell/i }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Distant Spell/i }));
    expect(screen.queryByText(/Metamagic option/i)).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: /Extended Spell/i }));
    expect(screen.getByText(/up to two Metamagic options/i)).toBeVisible();
    anchor.remove();
  });

  test("Quickened Spell can be ticked and cast from the sheet popover (P6C-R1)", async () => {
    const sheet = aberrantMindSheet(6);
    const sent: PcSheetCommand[] = [];
    const anchor = document.createElement("button");
    document.body.appendChild(anchor);
    const adapter: PcSheetAdapter = {
      sheet, context: sheet.context, role: "owner",
      run: async (command: PcSheetCommand) => {
        sent.push(command);
        return applyLocally(sheet, command);
      },
      saveBuild: async change => saveLocally(sheet, change),
      refresh: async () => {},
    };
    renderWithProviders(
      <PcSheetAdapterContext.Provider value={adapter}>
        <PcCommandScope>
          <CastPopover anchor={anchor} sourceId={SOURCE_ID} spellId={HUNGER_ID} onClose={() => {}} />
        </PcCommandScope>
      </PcSheetAdapterContext.Provider>,
      { user: testUser() },
    );

    const quick = await screen.findByRole("checkbox", { name: /Quickened Spell/i });
    fireEvent.click(quick);
    expect(screen.queryByRole("alert")).toBeNull();
    const castBtn = screen.getByRole("button", { name: /Sorcery Points/i });
    expect(castBtn).toBeEnabled();
    fireEvent.click(castBtn);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      kind: "cast", sourceId: SOURCE_ID, spellId: HUNGER_ID,
      options: [{ featureId: QUICK_ID, use: "quick", option: { id: 202, revision: 1 } }],
    });
    anchor.remove();
  });
});
