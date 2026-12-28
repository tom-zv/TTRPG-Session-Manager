import { useState } from "react";
import { screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { expect, test } from "vitest";
import type { PcSpellId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { classId, held, sheetOf } from "shared/domain/encounters/dnd5e/pcMonk/monk.testSupport.js";
import { pcSpellMark } from "shared/domain/encounters/dnd5e/pcSpellGrants.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import { createFakeCatalog, spellSummary } from "../testSupport/catalogFixtures.js";
import { renderSheet } from "../testSupport/renderSheet.js";
import { mysticExchanges, type MysticDraft } from "./MysticExchanges.js";

test("a Mystic Arts level with no added picks still allows two distinct optional replacements and clearing one", async () => {
  installMatchMedia(380);
  installLayoutApis();
  const build = held(5, "mystic", ["casting"]);
  const entry = build.classes[0];
  const cantrip = "cantrip" as PcSpellId;
  const leveled = "leveled" as PcSpellId;
  entry.origin.applied!.push(pcSpellMark(cantrip, "level", 3, "classLevel"), pcSpellMark(leveled, "level", 3, "classLevel"));
  entry.subclass!.catalogId = 888;
  entry.rules = { subclassSpellcasting: { progression: "third", preparation: "prepared", ability: "wis" } };
  build.spellSources.push({ classId, id: "list" as PcSpellSourceId, origin: entry.subclass!, spells: [
    { id: cantrip, spellId: 1, name: "Fire Bolt", level: 0, availability: "learned" },
    { id: leveled, spellId: 2, name: "Shield", level: 1, availability: "preparable" },
  ] });
  const catalog = createFakeCatalog({ spells: [
    spellSummary(1, "Fire Bolt", 0, ["Sorcerer"]), spellSummary(2, "Shield", 1, ["Sorcerer"]),
    spellSummary(3, "Ray of Frost", 0, ["Sorcerer"]), spellSummary(4, "Sleep", 1, ["Sorcerer"]),
    spellSummary(5, "Hold Person", 2, ["Sorcerer"]), spellSummary(6, "Druidcraft", 0, ["Druid"]),
  ], spellLists: { 888: [1, 2, 3, 4, 5] } });
  function Panel() {
    const [draft, update] = useState<MysticDraft>({});
    const change = mysticExchanges(build, { ...entry, level: 6 }, draft, [], update, false)!;
    return <>{change.decision.workspace}<output aria-label="Changes">{JSON.stringify(change.requests)}</output></>;
  }
  const user = userEvent.setup();
  renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}><Panel /></PcCatalogAdapterContext.Provider>, { sheet: sheetOf(build) });
  await user.selectOptions(screen.getByLabelText("Replace a cantrip"), cantrip);
  expect(screen.queryByRole("checkbox", { name: "Fire Bolt" })).toBeNull();
  expect(screen.queryByRole("checkbox", { name: "Druidcraft" })).toBeNull();
  await user.click(screen.getByRole("checkbox", { name: "Ray of Frost" }));
  await user.selectOptions(screen.getByLabelText("Replace a prepared spell"), leveled);
  expect(screen.queryByRole("checkbox", { name: "Hold Person" })).toBeNull();
  await user.click(screen.getByRole("checkbox", { name: "Sleep" }));
  expect(screen.getByRole("status", { name: "Changes" })).toHaveTextContent('[{"from":"cantrip","spellId":3},{"from":"leveled","spellId":4}]');
  await user.selectOptions(screen.getByLabelText("Replace a cantrip"), "");
  expect(screen.getByRole("status", { name: "Changes" })).toHaveTextContent('[{"from":"leveled","spellId":4}]');
});
