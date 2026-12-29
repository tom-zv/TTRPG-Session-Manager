import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { PcAttackId, PcBuild, PcSheet, PcSpellId } from "shared/DTO/pcSheets/types.js";
import { pcUseEntries } from "shared/domain/encounters/dnd5e/useAction/entries.js";
import { CLERIC, mira, WIND, WIZARD } from "shared/domain/encounters/dnd5e/useAction/fixtures.testSupport.js";
import type { UseEntry } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { PcSheetAdapterContext, type PcSheetAdapter } from "../adapter.js";
import { PlayTab } from "../play/PlayTab.js";
import { SpellsTab } from "../spells/SpellsTab.js";
import { renderSheet } from "../testSupport/renderSheet.js";

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
});

const CURE = `spell:${CLERIC}:cure`;

function render(ui: ReactNode, sheet: PcSheet, host: Partial<PcSheetAdapter>) {
  return renderSheet(adapter => <PcSheetAdapterContext.Provider value={{ ...adapter, ...host }}>{ui}</PcSheetAdapterContext.Provider>, { sheet });
}

const entryOf = (sheet: PcSheet, key: string) => pcUseEntries(sheet).find(entry => entry.key === key)!;
const launches = (name: string | RegExp = /^Use in encounter/) => screen.queryAllByRole("button", { name });
/** Cure Wounds beside a spell nothing has reviewed, both chosen for Actions. */
const chosenActions = (build: PcBuild) => {
  const [cure] = build.spellSources[0].spells;
  build.spellSources[0].spells.push({ ...cure, id: "light" as PcSpellId, spellId: 999, name: "Guiding Bolt" });
  build.playChoices = { actions: { [CURE]: true, [`spell:${CLERIC}:light`]: true } };
};

describe("Using a sheet entry in an encounter", () => {
  test("a supported Play row hands the host its exact entry and leaves the sheet alone", async () => {
    const sheet = mira({ build: chosenActions });
    const launch = vi.fn<(entry: UseEntry) => void>();
    const { recorder } = render(<PlayTab layout="wide" />, sheet, { useInEncounter: launch });
    const actions = within(screen.getByRole("region", { name: "Actions" }));

    expect(actions.getByRole("button", { name: "Cast Guiding Bolt" })).toBeInTheDocument();
    expect(actions.getAllByRole("button", { name: /^Use in encounter/ })).toHaveLength(1);
    actions.getByRole("button", { name: "Use in encounter: Cure Wounds" }).focus();
    await userEvent.keyboard("{Enter}");

    expect(launch.mock.calls).toEqual([[entryOf(sheet, CURE)]]);
    expect(recorder.runs).toEqual([]);
    expect(recorder.saves).toEqual([]);
  });

  test("a spell attack's row hands over the spell behind it under the row's own key", async () => {
    const id = "ray-attack" as PcAttackId;
    const sheet = mira({ build: build => {
      build.attacks.push({ id, name: "Sickening ray", timing: "action", roll: { kind: "spell", sourceId: CLERIC, spellId: "ray" as PcSpellId, roll: "attack" }, damage: [] });
    } });
    const launch = vi.fn<(entry: UseEntry) => void>();
    render(<PlayTab layout="wide" />, sheet, { useInEncounter: launch });

    await userEvent.click(screen.getByRole("button", { name: "Use in encounter: Sickening ray" }));

    expect(launch.mock.calls).toEqual([[entryOf(sheet, id)]]);
  });

  test("each copy of a spell on Spells hands over its own grant", async () => {
    const sheet = mira();
    const launch = vi.fn<(entry: UseEntry) => void>();
    render(<SpellsTab layout="wide" />, sheet, { useInEncounter: launch });
    const copy = within(screen.getByRole("region", { name: "Wizard" }));

    await userEvent.click(copy.getByRole("button", { name: "Use in encounter: Cure Wounds" }));

    expect(launch.mock.calls).toEqual([[entryOf(sheet, `spell:${WIZARD}:cure-2`)]]);
  });

  test("Second Wind without a timing is used from its feature preview, which closes", async () => {
    const sheet = mira();
    const launch = vi.fn<(entry: UseEntry) => void>();
    render(<PlayTab layout="wide" />, sheet, { useInEncounter: launch });
    expect(launches()).toEqual([]);

    await userEvent.click(screen.getByRole("button", { name: "Second Wind" }));
    await userEvent.click(screen.getByRole("button", { name: "Use in encounter: Second Wind" }));

    expect(launch.mock.calls).toEqual([[entryOf(sheet, WIND)]]);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  test("a timed Second Wind is used from its action row", async () => {
    const sheet = mira({ build: build => { build.features[0].timing = "bonus action"; } });
    const launch = vi.fn<(entry: UseEntry) => void>();
    render(<PlayTab layout="wide" />, sheet, { useInEncounter: launch });

    await userEvent.click(screen.getByRole("button", { name: "Use in encounter: Second Wind" }));

    expect(launch.mock.calls).toEqual([[entryOf(sheet, WIND)]]);
  });

  test.each([
    ["without a host that takes it", {}],
    ["for a character in the Grave", { useInEncounter: () => {}, inGrave: true }],
  ] satisfies [string, Partial<PcSheetAdapter>][])("the sheet offers nothing %s", (_, host) => {
    const sheet = mira({ build: chosenActions });
    render(<><PlayTab layout="wide" /><SpellsTab layout="wide" /></>, sheet, host);

    expect(screen.getAllByText("Cure Wounds").length).toBeGreaterThan(0);
    expect(launches()).toEqual([]);
  });
});
