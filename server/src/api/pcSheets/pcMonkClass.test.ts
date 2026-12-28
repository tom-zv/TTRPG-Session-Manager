import { expect, test } from "vitest";
import type { PcCatalogOptionIdentity } from "shared/DTO/pcCatalog/types.js";
import type { PcClass, PcClassId } from "shared/DTO/pcSheets/types.js";
import { repeatedClass } from "./pcClassPrintings.js";

test("an old pair remains editable, a new link is checked, and a name alone never identifies a Monk", async () => {
  const entry = (id: string, catalogId?: number): PcClass =>
    ({ id: id as PcClassId, level: 1, hitDie: 8, origin: { name: "Monk", catalogId, choices: [] } });
  const read = async (id: number): Promise<PcCatalogOptionIdentity> => ({
    id, name: "Monk", source: id === 1 ? "XPHB" : "WoW", kind: "class", origin: id === 3 ? "homebrew" : "imported",
  });
  const one = entry("a", 1), two = entry("b", 2), old = [one, two];
  expect(await repeatedClass([{ ...one, level: 2 }, two], old, read)).toBeUndefined();
  expect(await repeatedClass([two], old, read)).toBeUndefined();
  expect(await repeatedClass([one, entry("b")], [one], read)).toBeUndefined();
  expect(await repeatedClass([one, entry("b", 3)], [one], read)).toBeUndefined();
  expect(await repeatedClass([two, one], [one], read)).toMatchObject({ index: 0 });
  expect(await repeatedClass(old, [one, entry("b", 3)], read)).toMatchObject({ index: 1 });
});
