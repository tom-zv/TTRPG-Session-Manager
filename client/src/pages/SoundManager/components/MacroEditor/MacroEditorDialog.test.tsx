import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MacroWrite } from "shared/DTO/audio/collections.js";
import { audioFile, audioMacro, controlSources, howlOf, liveHowls, resolveAndLoad } from "src/test/audio.js";
import { resetFakeHowls } from "src/test/fakes/howler.js";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { collectionKeys } from "../../api/collections/useCollectionQueries.js";
import { AudioProvider, useSfxAudio } from "../../services/AudioService/AudioContext.js";
import { resolveAudioSource } from "../../services/AudioService/utils/pathResolvers.js";
import { pendingVolumeSaves } from "../../services/AudioService/playback.js";
import { getVolume } from "../../services/AudioService/volumeStore.js";
import AudioItemEditDialog from "../AudioItemEditDialog/AudioItemEditDialog.js";
import { MacroEditorDialog } from "./MacroEditorDialog.js";

vi.mock("howler", async () => (await import("src/test/fakes/howler.js")).howlerModule);
vi.mock("../../services/AudioService/utils/pathResolvers.js", () => ({ resolveAudioSource: vi.fn() }));

const arrow = audioFile(11, { name: "Arrow hit", audioType: "sfx", duration: 2, delay: 1500, volume: 0 });
const scream = audioFile(12, { name: "Scream", audioType: "sfx", duration: 3, delay: 0, volume: 0.5 });
const thunder = audioFile(13, { name: "Thunder", audioType: "sfx", duration: 4 });
const stored = { ...audioMacro(1, [scream, arrow], 0.8), name: "Ambush" };

let writes: { method: string; body: MacroWrite }[];

beforeEach(() => {
  installLayoutApis();
  resetFakeHowls();
  controlSources(vi.mocked(resolveAudioSource));
  pendingVolumeSaves.cancelAll();
  writes = [];
  const record = async ({ request }: { request: Request }) => {
    writes.push({ method: request.method, body: (await request.json()) as MacroWrite });
    return json(stored);
  };
  server.use(
    http.get("/api/audio/macro/1", () => json(stored)),
    http.get("/api/audio/macro", () => json([stored])),
    http.get("/api/audio/files", () => json([scream, arrow, thunder].map((file) => ({ ...file, type: "audio", folderId: 1 })))),
    http.get("/api/audio/folders", () => json([])),
    http.put("/api/audio/macro/1", record),
    http.post("/api/audio/macro", record),
  );
});

function open(macroId?: number) {
  const onClose = vi.fn();
  renderWithProviders(<MacroEditorDialog macroId={macroId} onClose={onClose} />, { user: testUser() });
  return onClose;
}

const nameField = () => screen.findByRole("textbox", { name: "Name" });
const delayOfSound = (name: string) => screen.getByRole("spinbutton", { name: `Delay of ${name} in milliseconds` });
const save = () => screen.getByRole("button", { name: "Save changes" });

describe("editing a macro", () => {
  it("shows the stored values, zeros included, and sends only what changed", async () => {
    const user = userEvent.setup();
    const onClose = open(1);
    expect(await nameField()).toHaveValue("Ambush");
    expect(delayOfSound("Scream")).toHaveValue(0);
    expect(delayOfSound("Arrow hit")).toHaveValue(1500);
    expect(screen.getByRole("slider", { name: "Volume of Arrow hit" })).toHaveValue("0");

    await user.type(await nameField(), " at dawn");
    await user.click(save());

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(writes).toEqual([{ method: "PUT", body: { name: "Ambush at dawn" } }]);
  });

  it("keeps every delay when one sound's volume is changed", async () => {
    const user = userEvent.setup();
    open(1);
    await nameField();
    fireEvent.change(screen.getByRole("slider", { name: "Volume of Scream" }), { target: { value: "0.3" } });
    await user.click(save());

    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0].body).toEqual({
      items: [
        { fileId: 12, delay: 0, volume: 0.3 },
        { fileId: 11, delay: 1500, volume: 0 },
      ],
    });
  });

  it("waits for a just-muted pad and reads the macro anew, past a stale cached copy", async () => {
    const user = userEvent.setup();
    let current = stored;
    let reads = 0;
    let releaseWrite!: () => void;
    const writeHeld = new Promise<void>((resolve) => { releaseWrite = resolve; });
    let releaseRead!: () => void;
    const readHeld = new Promise<void>((resolve) => { releaseRead = resolve; });
    server.use(
      http.put("/api/audio/macro/1", async ({ request }) => {
        const body = (await request.json()) as MacroWrite;
        await writeHeld;
        current = { ...current, volume: body.volume! };
        return json(current);
      }),
      http.get("/api/audio/macro/1", async () => {
        reads += 1;
        await readHeld;
        return json(current);
      }),
    );
    function Pad() {
      const { setMacroVolume } = useSfxAudio();
      const [editing, setEditing] = useState(false);
      return (
        <>
          <button type="button" onClick={() => { setMacroVolume(1, 0); setEditing(true); }}>Mute and edit</button>
          {editing && <MacroEditorDialog macroId={1} onClose={vi.fn()} />}
        </>
      );
    }
    const { queryClient } = renderWithProviders(<AudioProvider><Pad /></AudioProvider>, { user: testUser() });
    const key = collectionKeys.collection("macro", 1);
    const stale = { ...stored, items: [scream] };
    queryClient.setQueryData(key, stale);

    await user.click(screen.getByRole("button", { name: "Mute and edit" }));
    queryClient.setQueryData(key, { ...stale, volume: 0 });
    expect(screen.queryByRole("textbox", { name: "Name" })).toBeNull();
    expect(reads).toBe(0);
    releaseWrite();
    await waitFor(() => expect(reads).toBeGreaterThan(0));
    queryClient.setQueryData(key, { ...stale, volume: 0 });
    expect(screen.queryByRole("textbox", { name: "Name" })).toBeNull();
    releaseRead();

    expect(await nameField()).toHaveValue("Ambush");
    expect(screen.getByRole("slider", { name: "Overall volume" })).toHaveValue("0");
    expect(delayOfSound("Arrow hit")).toHaveValue(1500);
  });

  it("asks before dropping changes, and closes an untouched dialog at once", async () => {
    const user = userEvent.setup();
    const onClose = open(1);
    await user.click(await screen.findByRole("button", { name: "Start Scream 100 ms later" }));
    await user.keyboard("{Escape}");
    await user.click(within(screen.getByRole("dialog", { name: "Discard changes?" }))
      .getByRole("button", { name: "Keep editing" }));
    expect(delayOfSound("Scream")).toHaveValue(100);
    expect(onClose).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Start Scream 100 ms earlier" }));
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(writes).toEqual([]);
  });

  it("keeps the draft after a failed save, takes one save at a time and saves on retry", async () => {
    const user = userEvent.setup();
    let attempts = 0;
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    server.use(http.put("/api/audio/macro/1", async () => {
      attempts += 1;
      await held;
      return apiError(500, "The disk is full");
    }, { once: true }));
    const onClose = open(1);
    await user.type(await nameField(), "!");
    await user.dblClick(save());
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Discard changes?" })).toBeNull();
    release();

    expect(await screen.findByRole("alert")).toHaveTextContent("The disk is full");
    expect(attempts).toBe(1);
    expect(await nameField()).toHaveValue("Ambush!");
    await user.click(save());
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(writes).toEqual([{ method: "PUT", body: { name: "Ambush!" } }]);
  });

  it("previews the unsaved mix and stops it at the next edit", async () => {
    const user = userEvent.setup();
    open(1);
    await nameField();
    fireEvent.change(screen.getByRole("slider", { name: "Overall volume" }), { target: { value: "0.5" } });
    await user.click(screen.getByRole("button", { name: "Preview mix" }));
    await resolveAndLoad();

    expect(liveHowls()).toHaveLength(2);
    expect(howlOf(scream)?.volume()).toBeCloseTo(0.5 * 0.5 * getVolume("sfx"));
    expect(screen.getByRole("button", { name: "Stop preview" })).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Remove Arrow hit" }));
    expect(liveHowls()).toEqual([]);
    expect(writes).toEqual([]);
  });

  it("offers Retry when the macro does not load", async () => {
    const user = userEvent.setup();
    server.use(http.get("/api/audio/macro/1", () => apiError(500, "no"), { once: true }));
    open(1);
    await user.click(await screen.findByRole("button", { name: "Retry" }));
    expect(await nameField()).toHaveValue("Ambush");
  });

  it("is the editor a soundboard pad's Edit opens", async () => {
    renderWithProviders(
      <AudioItemEditDialog isOpen onClose={vi.fn()} item={stored} parentCollectionId={5} parentCollectionType="sfx" />,
      { user: testUser() },
    );
    expect(await nameField()).toHaveValue("Ambush");
    expect(screen.getByRole("region", { name: "Mix" })).toBeVisible();
  });
});

describe("keyboard", () => {
  it("empties the sound search on the first Escape, and only then leaves the dialog", async () => {
    const user = userEvent.setup();
    const onClose = open();
    await nameField();
    const search = screen.getByRole("combobox", { name: "Search sounds to add" });
    await user.type(search, "rain");
    await user.keyboard("{Escape}");
    expect(search).toHaveValue("");
    expect(search).toHaveFocus();
    expect(onClose).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes the icon picker on Escape without touching the draft", async () => {
    const user = userEvent.setup();
    const onClose = open(1);
    await user.type(await nameField(), "!");
    const trigger = screen.getByRole("button", { name: "Choose icon" });
    await user.click(trigger);
    await user.click(await screen.findByRole("searchbox", { name: "Search icons" }));
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("searchbox", { name: "Search icons" })).toBeNull();
    expect(trigger).toHaveFocus();
    expect(screen.queryByRole("dialog", { name: "Discard changes?" })).toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "No icon" }));
    expect(trigger).toHaveFocus();
  });

  // jsdom keeps focus on a control that is disabled or inert, so the server's handler drops it as a browser would.
  const dropFocus = () => (document.activeElement as HTMLElement).blur();

  it("returns focus after a refused save, so Ctrl+Enter retries", async () => {
    const user = userEvent.setup();
    server.use(http.put("/api/audio/macro/1", () => {
      dropFocus();
      return apiError(500, "no");
    }, { once: true }));
    const onClose = open(1);
    await user.type(await nameField(), "!");
    await user.keyboard("{Control>}{Enter}{/Control}");
    await screen.findByRole("alert");
    expect(await nameField()).toHaveFocus();
    await user.keyboard("{Control>}{Enter}{/Control}");
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it("keeps focus on the editor after a second unconfirmed create", async () => {
    const user = userEvent.setup();
    server.use(http.post("/api/audio/macro", () => {
      dropFocus();
      return HttpResponse.error();
    }));
    open();
    await user.type(await nameField(), "Storm");
    await user.keyboard("{Control>}{Enter}{/Control}");
    await screen.findByRole("alert");
    expect(await nameField()).toHaveFocus();
    await user.keyboard("{Control>}{Enter}{/Control}");
    await user.click(screen.getByRole("button", { name: "Create again" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Create macro" })).toHaveFocus());
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(screen.getByRole("dialog", { name: "Create it again?" })).toBeVisible();
  });

  it("moves focus to the delay when nudging it down to 0 disables the button", async () => {
    const user = userEvent.setup();
    open(1);
    await nameField();
    await user.click(screen.getByRole("button", { name: "Start Scream 100 ms later" }));
    await user.click(screen.getByRole("button", { name: "Start Scream 100 ms earlier" }));
    expect(delayOfSound("Scream")).toHaveFocus();
  });
});

describe("a new macro", () => {
  it("is built from library sounds and created in one request", async () => {
    const user = userEvent.setup();
    const onClose = open();
    await user.type(await nameField(), "  Storm  ");
    const search = screen.getByRole("combobox", { name: "Search sounds to add" });
    await user.type(search, "thunder");
    await user.keyboard("{Enter}{Enter}");
    expect(screen.getByRole("option", { name: /Thunder.*In mix/ })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Create macro" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(writes).toEqual([{
      method: "POST",
      body: { name: "Storm", description: null, icon: null, volume: 1, items: [{ fileId: 13, delay: 0, volume: 1 }] },
    }]);
  });

  it("asks before repeating a create the server never confirmed, but not a refused one", async () => {
    const user = userEvent.setup();
    let attempts = 0;
    server.use(http.post("/api/audio/macro", () => {
      attempts += 1;
      if (attempts === 1) return apiError(400, "Audio file not found");
      return attempts === 2 ? HttpResponse.error() : json(stored);
    }));
    const onClose = open();
    await user.type(await nameField(), "Storm");
    const create = screen.getByRole("button", { name: "Create macro" });
    await user.click(create);
    expect(await screen.findByRole("alert")).toHaveTextContent("Audio file not found");
    await user.click(create);
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("may already have been created"));

    await user.click(create);
    const question = () => screen.getByRole("dialog", { name: "Create it again?" });
    await user.click(within(question()).getByRole("button", { name: "Keep editing" }));
    expect(attempts).toBe(2);
    await user.click(create);
    await user.click(within(question()).getByRole("button", { name: "Create again" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(attempts).toBe(3);
  });

  it("says why a name of 65 characters cannot be saved", async () => {
    const user = userEvent.setup();
    open();
    fireEvent.change(await nameField(), { target: { value: ` ${"🎲".repeat(64)} ` } });
    expect(screen.getByRole("button", { name: "Create macro" })).toBeEnabled();
    fireEvent.change(await nameField(), { target: { value: "a".repeat(65) } });
    expect(screen.getByText("Use at most 64 characters; this name has 65.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Create macro" })).toBeDisabled();
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(writes).toEqual([]);
  });
});
