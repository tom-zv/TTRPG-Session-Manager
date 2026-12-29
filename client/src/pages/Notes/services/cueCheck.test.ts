import { expect, test, vi } from "vitest";
import { SessionChangedError } from "src/api/campaignsApi.js";
import type { AudioCollection, AudioFile } from "src/pages/SoundManager/types/AudioItem.js";
import { checkCues, type CueReads, type CueScope } from "./cueCheck.js";

const selected = { id: 1, name: "Red Keep" };
const scope = { selected, campaigns: [selected, { id: 2, name: "Storm King" }], hasArchived: false };
const cue = (effects: string) => `%%ttrpg Arrival :: ${effects}%%`;
const rain: AudioFile = { type: "file", id: 41, name: "Heavy rain", active: false, audioType: "ambience", duration: 1 };
const storm: AudioCollection = { type: "collection", id: 5, name: "Storm", audioType: "ambience", items: [rain] };
function library() {
  return {
    collections: vi.fn<CueReads["collections"]>(async () => []),
    sounds: vi.fn<CueReads["sounds"]>(async () => [rain]),
    encounters: vi.fn<CueReads["encounters"]>(async () => []),
  };
}

test("counts a broken pair once, keeps source order and skips code, embeds and references", async () => {
  const reads = library();
  const text = ["![[Other]]", "%%ttrpg[%%Fly%%ttrpg] :: spell:Fly%%", "`" + cue("playlist:1") + "`",
    "%%ttrpg-shelf Bell :: sfx:42%%", "%%ttrpg[%%%%ttrpg] :: sfx:41%%", cue("sfx:bad")].join("\r\n");
  expect(await checkCues(text, scope, reads)).toMatchObject([
    { line: 4, label: "Bell", form: "shelf", kind: "fails", messages: ["Sound #42 is no longer in the library"] },
    { line: 5, messages: ["Link text is empty"] },
    { line: 6, messages: ["sfx: 'bad' is not a valid id"] },
  ]);
  expect(reads.collections).not.toHaveBeenCalled();
  expect(reads.encounters).not.toHaveBeenCalled();
});

test("checks collection contents and translates zero-based tracks only for display", async () => {
  const reads = library();
  reads.collections.mockImplementation(async type => [
    { ...storm, audioType: type, name: "Tavern", items: [rain, rain] },
    { ...storm, audioType: type, id: 6, name: "Empty", items: [] },
  ]);
  const text = ["playlist:3; macro:3; ambience:3", "playlist:5@1; macro:5", "playlist:5@7", "playlist:6; macro:6",
    "ambience:6", "ambience:5", "ambience:5@41"].map(cue).join("\n");
  expect(await checkCues(text, scope, reads)).toMatchObject([
    { messages: ["Playlist #3 is no longer in the library", "Macro #3 is no longer in the library", "Ambience #3 is no longer in the library"] },
    { messages: ["Tavern has 2 tracks, and this cue starts at track 8"] },
    { messages: ["Empty has no tracks", "Empty has no sounds"] },
    { kind: "silent", messages: ["Empty starts, but it has no layers"] },
    { kind: "silent", messages: ["Tavern starts, but every layer is off"] },
  ]);
  expect(reads.collections).toHaveBeenCalledTimes(3);
  expect(reads.sounds).not.toHaveBeenCalled();
});

test("shares the sound list for missing layers and keeps confirmed failures when it fails", async () => {
  const reads = library();
  reads.collections.mockResolvedValue([{ ...storm, items: [] }]);
  const text = cue("ambience:5@41,42; sfx:41");
  expect(await checkCues(text, scope, reads)).toMatchObject([
    { messages: ['"Heavy rain" is no longer in Storm', "sound #42 is no longer in Storm"] },
  ]);
  expect(reads.sounds).toHaveBeenCalledOnce();
  reads.sounds.mockRejectedValue(new Error());
  expect(await checkCues(text, scope, reads)).toMatchObject([
    { kind: "fails", messages: ["sound #41 is no longer in Storm", "sound #42 is no longer in Storm", "Sound #41 could not be checked. The app did not answer"] },
  ]);
});

test("starts independent lists together and ranks unchecked above silent", async () => {
  const reads = library();
  const held = Promise.withResolvers<AudioCollection[]>();
  reads.collections.mockImplementation(type => type === "playlist" ? held.promise : Promise.resolve([storm]));
  const result = checkCues(cue("playlist:3; ambience:5"), scope, reads);
  expect(reads.collections).toHaveBeenCalledTimes(2);
  held.reject(new Error());
  expect(await result).toMatchObject([{ kind: "unchecked", messages: [
    "Playlist #3 could not be checked. The app did not answer", "Storm starts, but every layer is off",
  ] }]);
});

const fight = cue("encounter:dnd5e/12");
test("reads other open campaigns only for a confirmed miss, once each", async () => {
  const reads = library();
  reads.encounters.mockResolvedValueOnce([{ id: 12 }]);
  expect(await checkCues(fight, scope, reads)).toEqual([]);
  expect(reads.encounters.mock.calls).toEqual([[1]]);
  reads.encounters.mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: 12 }]);
  const rows = await checkCues(fight + "\n" + fight, scope, reads);
  expect(rows.map(row => row.messages[0])).toEqual(Array(2).fill("This fight belongs to Storm King. You have Red Keep selected"));
  expect(reads.encounters.mock.calls).toEqual([[1], [1], [2]]);
});

test.each<[Partial<CueScope>, string]>([
  [{ selected: null }, "Select a campaign to check this fight"],
  [{ campaigns: undefined }, "Your campaigns could not be loaded"],
])("does not guess a campaign for %o", async (change, message) => {
  const reads = library();
  expect(await checkCues(fight, { ...scope, ...change }, reads)).toMatchObject([{ kind: "unchecked", messages: [message] }]);
  expect(reads.encounters).not.toHaveBeenCalled();
});

test("distinguishes missing, possibly archived and incomplete campaign reads", async () => {
  const reads = library();
  expect(await checkCues(fight, scope, reads)).toMatchObject([{ messages: ["Encounter #12 no longer exists"] }]);
  expect(await checkCues(fight, { ...scope, hasArchived: true }, reads)).toMatchObject([
    { messages: ["Encounter #12 was deleted or belongs to an archived campaign"] },
  ]);
  reads.encounters.mockResolvedValueOnce([]).mockRejectedValue(new Error());
  expect(await checkCues(fight, scope, reads)).toMatchObject([
    { kind: "fails", messages: ["Encounter #12 is not in Red Keep. Your other campaigns could not all be read"] },
  ]);
  expect(await checkCues(fight, scope, reads)).toMatchObject([{ kind: "unchecked" }]);
});

test("a session change aborts even a lookup for a missing layer's name", async () => {
  const reads = library();
  reads.collections.mockResolvedValue([storm]);
  reads.sounds.mockRejectedValue(new SessionChangedError());
  await expect(checkCues(cue("ambience:5@42"), scope, reads)).rejects.toThrow("Session changed. Reload the page.");
});
