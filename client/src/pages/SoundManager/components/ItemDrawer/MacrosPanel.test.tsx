import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, expect, it, vi } from "vitest";
import { audioFile, audioMacro, controlSources, liveHowls, resolveAndLoad } from "src/test/audio.js";
import { resetFakeHowls } from "src/test/fakes/howler.js";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { AudioProvider } from "../../services/AudioService/index.js";
import { sfxModule } from "../../services/AudioService/playback.js";
import { resolveAudioSource } from "../../services/AudioService/utils/pathResolvers.js";
import { audioMacros } from "../../services/audioDrag.js";
import type { AudioMacro } from "../../types/AudioItem.js";
import { MacrosPanel } from "./MacrosPanel.js";

vi.mock("howler", async () => (await import("src/test/fakes/howler.js")).howlerModule);
vi.mock("../../services/AudioService/utils/pathResolvers.js", () => ({ resolveAudioSource: vi.fn() }));

const macro = (id: number, name: string, ...sounds: string[]): AudioMacro => ({
  ...audioMacro(id, sounds.map((sound, index) => audioFile(id * 10 + index, { name: sound, audioType: "sfx" }))),
  name,
});

let macros: AudioMacro[];
let deleted: number[];

beforeEach(() => {
  installLayoutApis();
  sfxModule.reset();
  resetFakeHowls();
  controlSources(vi.mocked(resolveAudioSource));
  macros = [macro(1, "Ambush", "Arrow hit", "Scream"), macro(2, "Storm", "Thunder"), macro(3, "Tavern fight", "Mug")];
  deleted = [];
  server.use(
    http.get("/api/audio/macro", () => json(macros)),
    http.delete("/api/audio/macro/:id", ({ params }) => {
      deleted.push(Number(params.id));
      macros = macros.filter(({ id }) => id !== Number(params.id));
      return json({ success: true });
    }),
  );
});

const renderPanel = () => renderWithProviders(<AudioProvider><MacrosPanel /></AudioProvider>, { user: testUser() });

it("finds a macro by a sound inside it, plays and stops it from the keyboard", async () => {
  const user = userEvent.setup();
  renderPanel();
  await screen.findByRole("row", { name: "Ambush" });

  await user.type(screen.getByRole("searchbox", { name: "Search macros" }), "thunder");
  expect(screen.queryByRole("row", { name: "Ambush" })).toBeNull();
  await user.keyboard("{Enter}");
  await resolveAndLoad();
  expect(liveHowls()).toHaveLength(1);
  expect(await screen.findByRole("button", { name: "Stop Storm" })).toBeVisible();

  await user.keyboard("{ArrowDown}{Enter}");
  expect(await screen.findByRole("button", { name: "Play Storm" })).toBeVisible();
  expect(liveHowls()).toEqual([]);
});

it("deletes only the selected macros the search still shows, after a confirmation", async () => {
  const user = userEvent.setup();
  renderPanel();
  fireEvent.click(await screen.findByRole("row", { name: "Ambush" }));
  fireEvent.click(screen.getByRole("row", { name: "Storm" }), { ctrlKey: true });
  fireEvent.click(screen.getByRole("row", { name: "Tavern fight" }), { ctrlKey: true });

  await user.type(screen.getByRole("searchbox", { name: "Search macros" }), "am");
  // "am" matches Ambush and the Scream inside it, not Storm or Tavern fight.
  await user.click(screen.getByRole("button", { name: "Actions for Ambush" }));
  await user.click(screen.getByRole("menuitem", { name: "Delete" }));
  const dialog = screen.getByRole("dialog", { name: "Delete macro" });
  expect(dialog).toHaveTextContent("“Ambush”");
  expect(deleted).toEqual([]);
  await user.click(within(dialog).getByRole("button", { name: "Delete" }));

  await waitFor(() => expect(deleted).toEqual([1]));
});

it("deletes a multiple selection from the Delete key and says which macro is still there", async () => {
  const user = userEvent.setup();
  server.use(http.delete("/api/audio/macro/2", () => apiError(500, "no")));
  renderPanel();
  fireEvent.click(await screen.findByRole("row", { name: "Ambush" }));
  await user.keyboard("{Shift>}{ArrowDown}{/Shift}{Delete}");
  const dialog = screen.getByRole("dialog", { name: "Delete 2 macros" });
  await user.click(within(dialog).getByRole("button", { name: "Delete" }));

  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Could not delete “Storm”");
  expect(alert).not.toHaveTextContent("Ambush");
  await waitFor(() => expect(screen.queryByRole("row", { name: "Ambush" })).toBeNull());
  expect(screen.getByRole("row", { name: "Storm" })).toBeVisible();
  expect(deleted).toEqual([1]);
});

it("drops the macros a search hides from the selection and its range for good", async () => {
  const user = userEvent.setup();
  renderPanel();
  fireEvent.click(await screen.findByRole("row", { name: "Ambush" }));
  fireEvent.click(screen.getByRole("row", { name: "Storm" }), { ctrlKey: true });

  const search = screen.getByRole("searchbox", { name: "Search macros" });
  await user.type(search, "tavern");
  await user.clear(search);
  for (const name of ["Ambush", "Storm"]) {
    expect(screen.getByRole("row", { name })).toHaveAttribute("aria-selected", "false");
  }
  fireEvent.click(screen.getByRole("row", { name: "Tavern fight" }), { shiftKey: true });
  expect(screen.getByRole("row", { name: "Storm" })).toHaveAttribute("aria-selected", "false");
});

it("takes no second delete while one runs, and keeps what was selected meanwhile", async () => {
  const user = userEvent.setup();
  let finish!: () => void;
  const held = new Promise<void>((resolve) => { finish = resolve; });
  server.use(http.delete("/api/audio/macro/2", async () => {
    await held;
    return apiError(500, "no");
  }));
  renderPanel();
  fireEvent.click(await screen.findByRole("row", { name: "Ambush" }));
  await user.keyboard("{Shift>}{ArrowDown}{/Shift}{Delete}");
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));

  const other = await screen.findByRole("row", { name: "Tavern fight" });
  await waitFor(() => expect(screen.queryByRole("row", { name: "Storm" })).toBeNull());
  fireEvent.click(other);
  await user.keyboard("{Delete}");
  expect(screen.queryByRole("dialog")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Actions for Tavern fight" }));
  expect(screen.queryByRole("menuitem", { name: "Delete" })).toBeNull();
  await user.keyboard("{Escape}");

  finish();
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not delete “Storm”");
  expect(screen.getByRole("row", { name: "Tavern fight" })).toHaveAttribute("aria-selected", "true");
  expect(screen.getByRole("row", { name: "Storm" })).toHaveAttribute("aria-selected", "false");
});

it("starts nothing for a macro without sounds, from the keyboard or its button", async () => {
  const user = userEvent.setup();
  macros = [macro(4, "Silence")];
  renderPanel();
  fireEvent.click(await screen.findByRole("row", { name: "Silence" }));
  await user.keyboard("{Enter}");
  expect(screen.getByRole("button", { name: "Play Silence" })).toBeDisabled();
  expect(sfxModule.playingMacroIds).toEqual([]);
});

it("drags every selected macro with its type", async () => {
  renderPanel();
  fireEvent.click(await screen.findByRole("row", { name: "Ambush" }));
  fireEvent.click(screen.getByRole("row", { name: "Storm" }), { ctrlKey: true });
  const data = new Map<string, string>();
  fireEvent.dragStart(screen.getByRole("row", { name: "Storm" }), {
    dataTransfer: { setData: (type: string, value: string) => data.set(type, value), setDragImage: () => {} },
  });

  expect(JSON.parse(data.get(audioMacros.mime)!).items).toEqual([
    { kind: "macro", id: 1, name: "Ambush" },
    { kind: "macro", id: 2, name: "Storm" },
  ]);
});

it("copies the macro as the server has it, not as the list shows it, as unsaved work", async () => {
  const user = userEvent.setup();
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  server.use(
    http.get("/api/audio/files", () => json([])),
    http.get("/api/audio/folders", () => json([])),
    http.get("/api/audio/macro/2", async () => {
      await held;
      return json(macro(2, "Storm", "Heavy rain"));
    }),
  );
  renderPanel();
  await user.click(await screen.findByRole("button", { name: "Actions for Storm" }));
  await user.click(screen.getByRole("menuitem", { name: "Duplicate" }));
  expect(screen.queryByRole("textbox", { name: "Name" })).toBeNull();
  release();

  expect(await screen.findByRole("textbox", { name: "Name" })).toHaveValue("Storm copy");
  expect(screen.getByRole("listitem", { name: "Heavy rain" })).toBeVisible();
  expect(screen.queryByRole("listitem", { name: "Thunder" })).toBeNull();
  await user.keyboard("{Escape}");
  expect(screen.getByRole("dialog", { name: "Discard changes?" })).toBeVisible();
});

it("gives focus back to New macro after a discard and after a create", async () => {
  const user = userEvent.setup();
  server.use(
    http.get("/api/audio/files", () => json([])),
    http.get("/api/audio/folders", () => json([])),
    http.post("/api/audio/macro", () => json(macro(9, "Rain"))),
  );
  renderPanel();
  const trigger = await screen.findByRole("button", { name: "New macro" });

  await user.click(trigger);
  await user.type(screen.getByRole("textbox", { name: "Name" }), "Rain");
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("button", { name: "Discard" }));
  await waitFor(() => expect(trigger).toHaveFocus());

  await user.click(trigger);
  await user.type(screen.getByRole("textbox", { name: "Name" }), "Rain");
  await user.click(screen.getByRole("button", { name: "Create macro" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(trigger).toHaveFocus());
});

it("offers Retry when the macros do not load", async () => {
  const user = userEvent.setup();
  server.use(http.get("/api/audio/macro", () => apiError(500, "no"), { once: true }));
  renderPanel();
  await user.click(await screen.findByRole("button", { name: "Retry" }));
  expect(await screen.findByRole("row", { name: "Storm" })).toBeVisible();
});
