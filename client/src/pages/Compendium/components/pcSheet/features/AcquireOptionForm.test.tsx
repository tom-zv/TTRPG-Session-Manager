import { screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { expect, test } from "vitest";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcFeature, PcFeatureId } from "shared/DTO/pcSheets/types.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import { runeSight, runeguardTamsin } from "../testSupport/acquireFixtures.js";
import { createFakeCatalog } from "../testSupport/catalogFixtures.js";
import { boundNeris, reprojectSheet } from "../testSupport/fixtures.js";
import { renderSheet } from "../testSupport/renderSheet.js";
import { AcquireOptionForm } from "./AcquireOptionForm.js";

test.each([false, true])("Tough adds six once alongside repeated hidden grants, pending only in combat (bound %s)", async bound => {
  const user = userEvent.setup();
  const tough: PcCatalogOptionDetail = { ...runeSight, id: 987, name: "Tough", kind: "feat", metadata: { hitPointBonus: { by: "level", amount: 2 } } };
  const catalog = createFakeCatalog({ options: [tough] });
  const copies = [1, 2].map((id): PcFeature => ({
    id: `hidden-${id}` as PcFeatureId, name: "Hidden grant", category: "feat", choices: [], paragraphs: [],
    source: { name: "Hidden grant", book: "Hidden", applied: ["effect.hp=level:1", "effect.vitalGroup=1"] },
  }));
  const sheet = reprojectSheet(runeguardTamsin, {
    entity: { ...runeguardTamsin.entity, hp: 31 },
    build: { ...runeguardTamsin.build, hpCredit: 3, features: [...runeguardTamsin.build.features, ...copies] },
    ...(bound && { context: boundNeris.context }),
  });
  const { recorder } = renderSheet(
    <PcCatalogAdapterContext.Provider value={catalog.adapter}>
      <AcquireOptionForm detail={tough} onDone={() => {}} onCancel={() => {}} />
    </PcCatalogAdapterContext.Provider>, { sheet },
  );
  const summary = await screen.findByText(/Max HP .*Tough/);
  expect(summary).toHaveTextContent(bound ? "Max HP +6 pending after the encounter (Tough +6)" : "Max HP 31 → 37 (Tough +6)");
  expect(screen.queryAllByText(/Max HP .*→/)).toHaveLength(bound ? 0 : 1);
  await user.click(screen.getByRole("button", { name: "Add to character" }));
  expect(recorder.saves[0].confirmedMaximum).toEqual(bound ? { maximum: 31, credit: 3 } : { maximum: 37, credit: 9 });
});
