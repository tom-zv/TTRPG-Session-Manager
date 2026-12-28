import { expect, test } from "vitest";
import type { PcCatalogOptionIdentity } from "shared/DTO/pcCatalog/types.js";
import type { PcClass, PcClassId } from "shared/DTO/pcSheets/types.js";
import { repeatedClass } from "./pcClassPrintings.js";

test("retained Artificer duplicates, removing either row and custom namesakes stay editable", async () => {
  const track = (id: string, catalogId?: number): PcClass =>
    ({ id: id as PcClassId, level: 1, hitDie: 8, origin: { name: "Artificer", catalogId, choices: [] } });
  const read = async (id: number): Promise<PcCatalogOptionIdentity> => ({
    id, kind: "class", name: "Artificer", source: id === 2 ? "TCE" : "EFA", origin: id === 3 ? "homebrew" : "imported",
  });
  const revised = track("now", 1);
  const legacy = track("older", 2);
  const old = [revised, legacy];
  expect(await repeatedClass([{ ...legacy, level: 2 }, revised], old, read)).toBeUndefined();
  expect(await repeatedClass([legacy], old, read)).toBeUndefined();
  expect(await repeatedClass([revised], old, read)).toBeUndefined();
  expect(await repeatedClass([legacy, track("custom", 3)], [legacy], read)).toBeUndefined();
  expect(await repeatedClass([legacy, track("typed")], [legacy], read)).toBeUndefined();
  expect(await repeatedClass([revised, legacy], [legacy], read)).toMatchObject({ index: 0 });
  // A previously marked class still has its identity after losing the link.
  const held = track("unlinked");
  held.origin.book = "ERLW";
  held.origin.applied = ["effect.artificer=printed"];
  expect(await repeatedClass([held, revised], [held], read)).toMatchObject({ index: 1 });
});
