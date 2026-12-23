import { useState } from "react";
import { screen, within } from "@testing-library/react";
import { beforeEach, expect, test } from "vitest";
import type { PcAcquireRequest, PcBuild } from "shared/DTO/pcSheets/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { usePcSheetAdapter } from "../adapter.js";
import { PcCatalogAdapterContext, usePcCatalogAdapter } from "../catalogAdapter.js";
import { RUNE_IDS, runeguardCatalog } from "../testSupport/acquireFixtures.js";
import { catalogOption, createFakeCatalog } from "../testSupport/catalogFixtures.js";
import { emptyCaster } from "../testSupport/fixtures.js";
import { renderSheet } from "../testSupport/renderSheet.js";
import { changedAcquisitions, NO_ANSWERS } from "./acquireDraft.js";
import { AcquirePlanList } from "./AcquirePlanList.js";
import { useAcquirePreview } from "./useAcquirePreview.js";

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
});

const before: PcBuild = { ...emptyCaster.build, classes: [], startingClassId: undefined };
/** The build editor's draft once Runeguard is added at level 1. */
const after: PcBuild = {
  ...before, startingClassId: RUNE_IDS.classId,
  classes: [{ id: RUNE_IDS.classId, origin: { name: "Runeguard", book: "IRONVALE", catalogId: RUNE_IDS.runeguard, choices: [] }, level: 1, hitDie: 12 }],
};

function Preview({ sent }: { sent: (requests: PcAcquireRequest[]) => void }) {
  const { sheet } = usePcSheetAdapter();
  const catalog = usePcCatalogAdapter();
  const [answers, setAnswers] = useState(NO_ANSWERS);
  const { preview } = useAcquirePreview(catalog, { build: after, entity: sheet.entity, previous: before }, changedAcquisitions(before, after), answers);
  sent(preview.requests);
  return <AcquirePlanList preview={preview} answers={answers} onAnswers={setAnswers} />;
}

function renderPreview() {
  let requests: PcAcquireRequest[] = [];
  const catalog = createFakeCatalog({ options: runeguardCatalog() });
  renderSheet(
    <PcCatalogAdapterContext.Provider value={catalog.adapter}><Preview sent={next => { requests = next; }} /></PcCatalogAdapterContext.Provider>,
    { sheet: emptyCaster },
  );
  return { requests: () => requests };
}

const key = (kind: string, detail: string) => `${RUNE_IDS.runeguard}:${kind}:${detail}`;

/** A line of the plain list, by its name: what it adds, with its detail. */
const line = (plan: ReturnType<typeof within>, name: RegExp) => plan.getByText(name).closest("li");

test("adding a caster class lists its Hit Die, saves, rules, spell source, uses and first feature as taken, with no tick boxes", async () => {
  const { requests } = renderPreview();
  const plan = within(await screen.findByRole("region", { name: "What Runeguard adds" }));

  // What the class grants is taken: a plain list, nothing to tick on the happy path.
  expect(plan.queryByRole("checkbox")).not.toBeInTheDocument();
  // The Hit Die is the class's own, so it is part of what is added rather than a choice.
  expect(line(plan, /Hit Die d12/)).toBeInTheDocument();
  expect(line(plan, /Runeguard rules/)).toHaveTextContent(/Half caster · WIS · prepares spells/);
  for (const name of [/CON saving throws/, /WIS saving throws/, /Runeguard spells/, /Rune Charges/, /Rune Sight/]) {
    expect(line(plan, name)).toBeInTheDocument();
  }
  expect(line(plan, /Rune Charges/)).toHaveTextContent(/2 uses · Runeguard level × 2/);
  // Rune Ward comes at level 3.
  expect(plan.queryByText(/Rune Ward/)).not.toBeInTheDocument();
  // Rune Sight adds nothing of its own, so it gets no section of its own beside its line.
  expect(screen.queryByRole("region", { name: "What Rune Sight adds" })).not.toBeInTheDocument();

  expect(requests()).toEqual([{
    optionId: RUNE_IDS.runeguard, classId: RUNE_IDS.classId,
    keys: [
      key("classRules", "class"), key("save", "con"), key("save", "wis"),
      key("feature", String(RUNE_IDS.runeSight)), key("spellSource", "class"), key("pool", "rune-charges"),
    ],
  }]);
});

test("what a level adds reads as a plain list: nothing offers to leave a line out", async () => {
  const { requests } = renderPreview();
  const plan = within(await screen.findByRole("region", { name: "What Runeguard adds" }));
  expect(plan.queryByRole("button", { name: /Leave something out|Done/ })).not.toBeInTheDocument();
  expect(plan.queryByRole("checkbox")).not.toBeInTheDocument();
  expect(requests()[0].keys).toContain(key("pool", "rune-charges"));
});

test("a background taken whose printed feat is not available says so in place of 'Nothing new'", async () => {
  const spacer = catalogOption({ id: 94, kind: "background", name: "Wildspacer", source: "AAG", origin: "imported", unavailableFeat: true });
  const taken: PcBuild = { ...before, background: { name: spacer.name, catalogId: spacer.id, choices: [] } };
  function Taken() {
    const { sheet } = usePcSheetAdapter();
    const { preview } = useAcquirePreview(usePcCatalogAdapter(), { build: taken, entity: sheet.entity, previous: before }, [{ optionId: spacer.id }], NO_ANSWERS);
    return <AcquirePlanList preview={preview} answers={NO_ANSWERS} onAnswers={() => {}} />;
  }
  renderSheet(<PcCatalogAdapterContext.Provider value={createFakeCatalog({ options: [spacer] }).adapter}><Taken /></PcCatalogAdapterContext.Provider>, { sheet: emptyCaster });
  const plan = within(await screen.findByRole("region", { name: "What Wildspacer adds" }));
  expect(plan.getByText("Choose a feat: none of its options is available here")).toBeVisible();
  expect(plan.queryByText("Nothing new.")).not.toBeInTheDocument();
});
