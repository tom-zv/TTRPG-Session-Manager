import { expect, test, vi } from "vitest";
import type { NoteEffect } from "shared/domain/notes/types.js";
import type { CommandResult } from "src/pages/SoundManager/services/AudioService/index.js";
import { describeEffect, runAction, type ActionRunnerDeps } from "./actionRunner.js";

const ok: CommandResult = { ok: true };

const fakeDeps = () => ({
  ensurePlaylistPlaying: vi.fn<ActionRunnerDeps["ensurePlaylistPlaying"]>(async () => ok),
  ensureAmbiencePlaying: vi.fn<ActionRunnerDeps["ensureAmbiencePlaying"]>(async () => ok),
  retriggerSfxFile: vi.fn<ActionRunnerDeps["retriggerSfxFile"]>(async () => ok),
  retriggerMacro: vi.fn<ActionRunnerDeps["retriggerMacro"]>(async () => ok),
  encounterExists: vi.fn<ActionRunnerDeps["encounterExists"]>(async () => true),
  encounterPath: (id: number) => `/encounter-manager/4/${id}`,
  navigate: vi.fn<ActionRunnerDeps["navigate"]>(),
  silentAmbience: vi.fn<ActionRunnerDeps["silentAmbience"]>(),
  isSameSession: vi.fn<ActionRunnerDeps["isSameSession"]>(() => true),
});

const playlist: NoteEffect = { type: "playlist", id: 3, trackIndex: 2 };
const ambience: NoteEffect = { type: "ambience", id: 5 };
const sound: NoteEffect = { type: "sfx", id: 41 };
const macro: NoteEffect = { type: "macro", id: 7 };
const encounter: NoteEffect = { type: "encounter", system: "dnd5e", id: 12 };

const run = (deps: ActionRunnerDeps, ...effects: NoteEffect[]) => runAction({ label: "Scene", effects }, deps);

test("An action runs its effects one after another in the order written.", async () => {
  const deps = fakeDeps();
  const events: string[] = [];
  let finishFirst = () => {};
  deps.retriggerMacro.mockImplementation(
    () =>
      new Promise<CommandResult>(resolve => {
        events.push("macro 7 started");
        finishFirst = () => {
          events.push("macro 7 finished");
          resolve(ok);
        };
      }),
  );
  deps.ensurePlaylistPlaying.mockImplementation(async (id, trackIndex) => {
    events.push(`playlist ${id} track ${trackIndex}`);
    return ok;
  });
  deps.ensureAmbiencePlaying.mockImplementation(async id => {
    events.push(`ambience ${id}`);
    return ok;
  });
  deps.retriggerSfxFile.mockImplementation(async id => {
    events.push(`sound ${id}`);
    return ok;
  });

  const outcomes = run(deps, macro, playlist, ambience, sound);
  await Promise.resolve();
  expect(events).toEqual(["macro 7 started"]);
  finishFirst();

  expect(await outcomes).toEqual([macro, playlist, ambience, sound].map(effect => ({ effect, ok: true })));
  expect(events).toEqual(["macro 7 started", "macro 7 finished", "playlist 3 track 2", "ambience 5", "sound 41"]);
});

test("A missing target is reported by name and the effects after it still run.", async () => {
  const deps = fakeDeps();
  deps.ensurePlaylistPlaying.mockResolvedValue({
    ok: false,
    reason: "missing",
    message: "Playlist #3 no longer exists",
  });

  expect(await run(deps, playlist, ambience)).toEqual([
    { effect: playlist, ok: false, reason: "missing", message: "Playlist #3 no longer exists" },
    { effect: ambience, ok: true },
  ]);
  expect(deps.ensureAmbiencePlaying).toHaveBeenCalledWith(5, undefined);
});

test("An effect that throws is reported as unavailable and does not stop the others.", async () => {
  const deps = fakeDeps();
  deps.retriggerSfxFile.mockRejectedValue(new Error("Speaker on fire"));
  deps.encounterExists.mockRejectedValue(new Error("Failed to fetch encounter summaries"));

  expect(await run(deps, sound, encounter, macro)).toEqual([
    { effect: sound, ok: false, reason: "unavailable", message: "Speaker on fire" },
    { effect: encounter, ok: false, reason: "unavailable", message: "Failed to fetch encounter summaries" },
    { effect: macro, ok: true },
  ]);
  expect(deps.retriggerMacro).toHaveBeenCalledWith(7);
});

test("An encounter effect for an encounter that exists opens the encounter manager at that encounter.", async () => {
  const deps = fakeDeps();

  expect(await run(deps, encounter)).toEqual([{ effect: encounter, ok: true }]);
  expect(deps.encounterExists).toHaveBeenCalledWith("dnd5e", 12);
  expect(deps.navigate.mock.calls).toEqual([["/encounter-manager/4/12"]]);
});

test("An encounter that does not exist is reported and nothing navigates.", async () => {
  const deps = fakeDeps();
  deps.encounterExists.mockResolvedValue(false);

  expect(await run(deps, encounter)).toEqual([
    { effect: encounter, ok: false, reason: "missing", message: "Encounter #12 no longer exists" },
  ]);
  expect(deps.navigate).not.toHaveBeenCalled();
});

test("An ambience mix is passed on with its files and described by their number.", async () => {
  const deps = fakeDeps();
  const mix: NoteEffect = { type: "ambience", id: 5, fileIds: [41, 42] };

  expect(await run(deps, mix)).toEqual([{ effect: mix, ok: true }]);
  expect(deps.ensureAmbiencePlaying).toHaveBeenCalledWith(5, [41, 42]);
  expect(describeEffect(mix)).toBe("Ambience #5 (2 sounds)");
});

test("Once the session changes, the run stops with one message and skips later effects.", async () => {
  let sameSession = true;
  const deps = fakeDeps();
  deps.isSameSession.mockImplementation(() => sameSession);
  deps.retriggerSfxFile.mockImplementation(async () => {
    sameSession = false;
    return ok;
  });

  expect(await run(deps, sound, playlist, encounter)).toEqual([
    { effect: sound, ok: true },
    { effect: playlist, ok: false, reason: "unavailable", message: "Session changed. Reload the page." },
  ]);
  expect(deps.ensurePlaylistPlaying).not.toHaveBeenCalled();
  expect(deps.encounterExists).not.toHaveBeenCalled();
  expect(deps.navigate).not.toHaveBeenCalled();

  // An effect that already failed because the session changed stops the run without repeating the message.
  sameSession = true;
  const second = fakeDeps();
  second.isSameSession.mockImplementation(() => sameSession);
  second.retriggerSfxFile.mockImplementation(async () => {
    sameSession = false;
    return { ok: false, reason: "unavailable", message: "Session changed. Reload the page." };
  });

  expect(await run(second, sound, playlist, encounter)).toEqual([
    { effect: sound, ok: false, reason: "unavailable", message: "Session changed. Reload the page." },
  ]);
  expect(second.ensurePlaylistPlaying).not.toHaveBeenCalled();
  expect(second.encounterExists).not.toHaveBeenCalled();
  expect(second.navigate).not.toHaveBeenCalled();
});
