import { expect, test } from "vitest";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcClass, PcClassId } from "shared/DTO/pcSheets/types.js";
import { pcWithOptionMarks } from "shared/domain/encounters/dnd5e/pcAcquire/marks.js";
import { pcBuildOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { repeatedClass } from "./pcClassPrintings.js";

test.each([["Cleric", "Priest"], ["Sorcerer", "Evoker"], ["Warlock", "Warlock"]])(
  "%s and Warcraft %s exclude each other even when hidden, while an old pair stays editable", async (base, copy) => {
    const option = (id: number, name: string, source: string): PcCatalogOptionDetail => ({
      id, name, source, kind: "class", origin: "imported", revision: 1, choices: [], sections: [], references: [], metadata: {},
    });
    const options = [option(1, base, "XPHB"), option(2, copy, "WoW")];
    const read = async (id: number) => options.find(row => row.id === id) ?? null;
    const [first, second] = options.map((row): PcClass => ({
      id: String(row.id) as PcClassId, level: 1, hitDie: 8, origin: pcBuildOrigin(row),
    }));
    for (const [held, added] of [[first, second], [second, first]]) {
      const pair = [held, added];
      expect(await repeatedClass(pair, [held], read)).toEqual({ name: base, index: 1 });
      const marked = pcWithOptionMarks(held.origin, options[held.origin.catalogId! - 1]);
      const hidden = { ...held, origin: { ...marked, catalogId: undefined } };
      expect(await repeatedClass([hidden, added], [hidden], read)).toEqual({ name: base, index: 1 });
      expect(await repeatedClass([{ ...held, level: 2 }, added], pair, read)).toBeUndefined();
      expect(await repeatedClass([held], pair, read)).toBeUndefined();
    }
    for (const other of [{ origin: "homebrew" }, { kind: "subclass" }, { name: base, source: "PHB" }] as const) {
      const row = { ...options[1], ...other };
      const origin = pcWithOptionMarks(pcBuildOrigin(row), row);
      expect(await repeatedClass([first, { ...second, origin }], [first], async id => id === row.id ? row : read(id))).toBeUndefined();
    }
  },
);
