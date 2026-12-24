import { screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, expect, test, vi } from "vitest";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { PlayerPreferences } from "./PlayerPreferences.js";
import type { LiveEncounterController } from "./useLiveEncounterController.js";

afterEach(() => vi.unstubAllGlobals());

/** A player's running board with their character in play and nobody's turn of their own. */
const controller = {
  encounter: { version: 1 }, campaignId: 1, encounterId: 7, isPlayerBoard: true, isRunning: true, isWritable: true,
  isBootstrapping: false, controlsHeld: false, sheetRoute: { boardActive: true }, sourceCombatants: [{ instanceId: 3 }],
  activeMembers: [], feedbackTurnVersion: undefined,
} as unknown as LiveEncounterController;

const tones = vi.fn();
let contexts: { state: string }[] = [];
function audio(resume: () => Promise<void> = async () => {}) {
  vi.stubGlobal("AudioContext", class {
    state = "suspended";
    constructor() { contexts.push(this); }
    currentTime = 0;
    destination = {};
    async resume() {
      await resume();
      this.state = "running";
    }
    close = async () => {};
    createOscillator = () => ({ frequency: {}, connect: vi.fn(), start: tones, stop: vi.fn() });
    createGain = () => ({ gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() }, connect: vi.fn() });
  });
}

const vibrate = vi.fn();
const device = (missing?: "vibrate" | "wakeLock") => vi.stubGlobal("navigator", {
  ...navigator,
  vibrate: missing === "vibrate" ? undefined : vibrate,
  wakeLock: missing === "wakeLock" ? undefined : { request: async () => Object.assign(new EventTarget(), { release: async () => {} }) },
});

const writes: unknown[] = [];
let reads = 0;
async function open(saved: object) {
  writes.length = 0;
  reads = 0;
  tones.mockClear();
  contexts = [];
  vibrate.mockClear();
  server.use(
    http.get("/api/users/me/preferences", () => { reads++; return json({ preferences: { feedback: saved } }); }),
    http.patch("/api/users/me/preferences", async ({ request }) => {
      writes.push(await request.json());
      return apiError(400, "Invalid preferences");
    }),
  );
  const user = userEvent.setup();
  renderWithProviders(<PlayerPreferences controller={controller} phone />, { user: testUser({ id: 2, isGm: false }) });
  await user.click(await screen.findByRole("button", { name: "Alerts" }));
  await waitFor(() => expect(reads).toBe(1));
  return user;
}
const option = (name: RegExp) => screen.getByRole("switch", { name });
const testButton = () => screen.getByRole("button", { name: "Test alert" });

test("the first Test press is heard from a suspended context and saves nothing", async () => {
  audio();
  device();
  const user = await open({ sound: true, vibration: true });
  await waitFor(() => expect(testButton()).toBeEnabled());
  // An earlier press may have started the sound. A device can suspend it again at any time.
  for (const context of contexts) context.state = "suspended";
  await user.click(testButton());
  await screen.findByText("Test only · sound + vibration");
  expect(tones).toHaveBeenCalledTimes(1);
  expect(vibrate).toHaveBeenCalledWith(100);
  expect(writes).toEqual([]);
});

test("a resume that never settles says sound could not start and leaves Test usable", async () => {
  audio(() => new Promise<void>(() => {}));
  device();
  const user = await open({ sound: true });
  await waitFor(() => expect(testButton()).toBeEnabled());
  await user.click(testButton());
  await screen.findByText("Sound could not start", undefined, { timeout: 3000 });
  expect(tones).not.toHaveBeenCalled();
  expect(testButton()).toBeEnabled();
});

test("Test is off with its reason while neither cue is on and available, whatever keeps the screen awake", async () => {
  audio();
  device("vibrate");
  await open({ vibration: true, keepAwake: true });
  await screen.findByText("Turn on Sound or Vibration to test");
  expect(testButton()).toBeDisabled();
  expect(testButton()).toHaveAccessibleDescription("Turn on Sound or Vibration to test");
});

test.each([["sound", /^Sound/], ["vibrate", /^Vibration/], ["wakeLock", /^Keep screen awake/]] as const)(
  "a device without %s disables that choice alone and shows its saved value", async (missing, name) => {
    if (missing !== "sound") audio();
    else vi.stubGlobal("AudioContext", undefined);
    device(missing === "sound" ? undefined : missing);
    await open({ sound: true, vibration: true, keepAwake: true });
    await waitFor(() => expect(option(name)).toBeChecked());
    expect(option(name)).toBeDisabled();
    expect(option(name)).toHaveTextContent("Unavailable here · Saved on");
    expect(screen.getAllByRole("switch").filter(one => !(one as HTMLButtonElement).disabled)).toHaveLength(2);
  });

test("a refused save names its choice and keeps the value shown", async () => {
  audio();
  device();
  const user = await open({});
  await waitFor(() => expect(option(/^Vibration/)).toBeEnabled());
  await user.click(option(/^Vibration/));
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not save Vibration. Try again.");
  expect(option(/^Vibration/)).not.toBeChecked();
  expect(reads).toBe(1);
});

test("a save without a reply is read back and never sent again", async () => {
  audio();
  device();
  const user = await open({});
  await waitFor(() => expect(option(/^Keep screen awake/)).toBeEnabled());
  server.use(http.patch("/api/users/me/preferences", async ({ request }) => {
    writes.push(await request.json());
    server.use(http.get("/api/users/me/preferences", () => { reads++; return json({ preferences: { feedback: { keepAwake: true } } }); }));
    return HttpResponse.error();
  }));
  await user.click(option(/^Keep screen awake/));
  expect(await screen.findByRole("alert")).toHaveTextContent("No answer when saving Keep screen awake.");
  await waitFor(() => expect(option(/^Keep screen awake/)).toBeChecked());
  expect(reads).toBe(2);
  expect(writes).toEqual([{ feedback: { keepAwake: true } }]);
});

test("closing returns focus to Alerts", async () => {
  device();
  audio();
  const user = await open({});
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.getByRole("button", { name: "Alerts" })).toHaveFocus());
});
