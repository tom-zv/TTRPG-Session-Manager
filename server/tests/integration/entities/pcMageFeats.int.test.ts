import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { mageFeats } from "shared/domain/encounters/dnd5e/pcWarcraft/identity.js";
import { pinnedData } from "../../support/pinnedPcCatalog.js";
import { hasWizard, wizardWorld } from "../../support/wizard.js";

test.skipIf(!hasWizard)("each imported Warcraft Mage feat marks the character who takes it", async () => {
  const made = await wizardWorld(["Fire Bolt"]);
  let sheet = await made.start(12, ["Fire Bolt"]);
  const names = ["Clearcasting", "Fingers of Frost", "Hot Streak"];
  const feats = (JSON.parse(readFileSync(join(pinnedData, "feats.json"), "utf8")) as { feat: { name: string; source: string }[] })
    .feat.filter(row => names.includes(row.name) && row.source === "WoW");
  await made.load({ feats });
  const taken = [];
  for (const name of names) {
    sheet = await made.saved([made.asks(sheet, await made.option("feat", name))]);
    taken.push(mageFeats(sheet.build));
  }
  expect(taken).toEqual([
    { clearcasting: true, frost: false, streak: false },
    { clearcasting: true, frost: true, streak: false },
    { clearcasting: true, frost: true, streak: true },
  ]);
});
