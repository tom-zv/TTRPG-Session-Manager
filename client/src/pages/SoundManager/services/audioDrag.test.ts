import { expect, it } from "vitest";
import { readDrag } from "src/utils/dragPayload.js";
import { audioFiles, audioMacros, dragFile, droppedItems, type AudioDrag } from "./audioDrag.js";

const file = dragFile({ id: 7, name: "Rain", audioType: "ambience" });
const folder: AudioDrag = { source: { kind: "library", folderId: 3 }, items: [file] };

it("keeps the folder identity and distinguishes a macro from a file with the same id", () => {
  expect(audioFiles.parse(JSON.stringify(folder))).toEqual(folder);
  const macro = { source: { kind: "library" }, items: [{ kind: "macro", id: 7, name: "Storm" }] };
  const parsed = audioMacros.parse(JSON.stringify(macro));
  expect(parsed).toEqual(macro);
  expect(droppedItems(parsed!)).toMatchObject([{ type: "macro", id: 7 }]);
  expect(audioFiles.parse(JSON.stringify(macro))).toBeNull();
  expect(audioMacros.parse(JSON.stringify(folder))).toBeNull();
});

it("rejects foreign formats, malformed items and invalid sources before a membership write", () => {
  expect(readDrag({ types: ["application/json"], getData: () => JSON.stringify(folder) }, [audioFiles])).toBeNull();
  expect(audioFiles.parse("{")).toBeNull();
  for (const items of [file, [null], [file, file], [{ ...file, kind: "folder" }], [{ ...file, id: "7" }]]) {
    expect(audioFiles.parse(JSON.stringify({ ...folder, items }))).toBeNull();
  }
  for (const source of [null, { kind: "library", folderId: -1 }, { kind: "collection", type: "playlist", id: 3 }]) {
    expect(audioFiles.parse(JSON.stringify({ ...folder, source }))).toBeNull();
  }
});
