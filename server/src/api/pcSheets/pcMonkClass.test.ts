import { expect, test } from "vitest";
import type { PcCatalogOptionIdentity } from "shared/DTO/pcCatalog/types.js";
import type { PcClass, PcClassId } from "shared/DTO/pcSheets/types.js";
import { repeatedMonk } from "./pcMonkClass.js";

test("an old pair remains editable, a new link is checked, and a name alone never identifies a Monk", async () => {
  const entry = (id: string, catalogId?: number): PcClass =>
    ({ id: id as PcClassId, level: 1, hitDie: 8, origin: { name: "Monk", catalogId, choices: [] } });
  const read = async (id: number): Promise<PcCatalogOptionIdentity> => ({
    id, name: "Monk", source: id === 1 ? "XPHB" : "WoW", kind: "class", origin: id === 3 ? "homebrew" : "imported",
  });
  const one = entry("a", 1), two = entry("b", 2), old = [one, two];
  expect(await repeatedMonk([{ ...one, level: 2 }, two], old, read)).toBeUndefined();
  expect(await repeatedMonk([two], old, read)).toBeUndefined();
  expect(await repeatedMonk([one, entry("b")], [one], read)).toBeUndefined();
  expect(await repeatedMonk([one, entry("b", 3)], [one], read)).toBeUndefined();
  expect(await repeatedMonk([two, one], [one], read)).toBe(0);
  expect(await repeatedMonk(old, [one, entry("b", 3)], read)).toBe(1);
});
