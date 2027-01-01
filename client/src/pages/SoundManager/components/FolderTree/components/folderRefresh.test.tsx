import { audioCollection, audioFile, controlSources, howlOf, resolveAndLoad } from "src/test/audio.js";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import { downloadEventBus } from "src/services/EventBus/DownloadEventBus.js";
import { SoundPicker } from "../../SoundPicker/SoundPicker.js";
import { soundLibraryKeys } from "../../../api/files/useSoundLibrary.js";
import { useRef, useState } from "react";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { resetFakeSockets } from "src/test/fakes/socket.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import type { AudioFileDTO, ScanResult } from "shared/DTO/audio/files.js";
import type { AudioFile } from "../../../types/AudioItem.js";
import type { AudioFileUI, Folder } from "../types.js";
import { collectionKeys, useCollectionQuery } from "../../../api/collections/useCollectionQueries.js";
import AudioItemEditDialog from "../../AudioItemEditDialog/AudioItemEditDialog.js";
import { FolderTreeProvider, useFolderTree } from "../context/FolderTreeContext.js";
import FolderTree from "./FolderTree.js";
import { resetFakeHowls } from "src/test/fakes/howler.js";
import { ambienceModule } from "../../../services/AudioService/playback.js";
import { resolveAudioSource } from "../../../services/AudioService/utils/pathResolvers.js";
import FileScanButton from "./FileScanButton.js";

vi.mock("howler", async () => (await import("src/test/fakes/howler.js")).howlerModule);
vi.mock("../../../services/AudioService/utils/pathResolvers.js", () => ({ resolveAudioSource: vi.fn() }));
vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);

beforeEach(() => {
  installLayoutApis();
  resetFakeSockets();
  server.use(http.get("/api/audio/downloads", () => json({ jobs: [] })));
});

afterEach(() => {
  ambienceModule.reset();
  resetFakeHowls();
  resetFakeSockets();
});

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const foldersFixture: Folder[] = [
  { id: 1, name: "audio", type: "root", parentId: null },
  { id: 2, name: "ambience", type: "ambience", parentId: 1 },
];

const initialFileUI: AudioFileUI = {
  id: 101,
  name: "Storm",
  audioType: "ambience",
  folderId: 2,
  duration: 90,
  path: "audio/ambience/Storm.mp3",
};

const initialAudioItem: AudioFile = {
  type: "file",
  id: 101,
  name: "Storm",
  audioType: "ambience",
  duration: 90,
  path: "audio/ambience/Storm.mp3",
  folderId: 2,
  position: 0,
};

const stormDto = (overrides: Partial<AudioFileDTO> = {}): AudioFileDTO => ({
  id: 101,
  type: "audio",
  name: "Storm",
  audioType: "ambience",
  duration: 90,
  path: initialFileUI.path,
  folderId: 2,
  position: 0,
  addedAt: "2026-01-01T00:00:00.000Z",
  ...overrides,
});

// Keep the real picker mounted through outside presses so both views observe each write.
function MountedPicker() {
  const anchor = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={anchor}>Anchor</button>
      <SoundPicker type="ambience" collection={audioCollection(2, "ambience", [])}
        anchorRef={anchor} returnFocusRef={anchor} onClose={() => {}} />
    </>
  );
}

const picker = () => within(screen.getByRole("tree", { name: "Sounds" }));
const library = () => within(screen.getByRole("tree", { name: "Audio library" }));

function AmbienceObserver() {
  const { data } = useCollectionQuery("ambience", 2);
  return (
    <section aria-label="Ambience preview">
      {(data?.items ?? []).map((item) => (
        <span key={item.id}>{item.name}</span>
      ))}
    </section>
  );
}

function PlaylistAndMacroObservers() {
  const playlist = useCollectionQuery("playlist", 1);
  const macro = useCollectionQuery("macro", 7);
  return (
    <div>
      <section aria-label="Playlist items">
        {(playlist.data?.items ?? []).map((item) => (
          <span key={item.id}>playlist:{item.name}</span>
        ))}
      </section>
      <section aria-label="Macro items">
        {(macro.data?.items ?? []).map((item) => (
          <span key={item.id}>macro:{item.name}</span>
        ))}
      </section>
    </div>
  );
}

describe("A2 · single FolderTree owner stays synced with collection file edits", () => {
  test("renaming a shared file from a playlist refreshes ambience and the normalized FolderTree with one tree owner", async () => {
    const user = userEvent.setup();
    let currentName = "Storm";
    let currentPath = "audio/ambience/Storm.mp3";
    let filesGetCount = 0;
    let foldersGetCount = 0;

    server.use(
      http.get("/api/audio/files", () => {
        filesGetCount += 1;
        return json([{ ...initialFileUI, name: currentName, path: currentPath }]);
      }),
      http.get("/api/audio/folders", () => {
        foldersGetCount += 1;
        return json(foldersFixture);
      }),
      http.get("/api/audio/collections/ambience/2", () =>
        json({
          id: 2,
          name: "Weather",
          itemCount: 1,
          items: [stormDto({ name: currentName, path: currentPath })],
        })
      ),
      http.put("/api/audio/files/101", async ({ request }) => {
        const body = (await request.json()) as { name?: string };
        currentName = body.name ?? currentName;
        currentPath = `audio/ambience/${currentName}.mp3`;
        return json(stormDto({ name: currentName, path: currentPath }));
      })
    );

    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <FolderTreeProvider>
          <FolderTree />
          <AmbienceObserver />
          <MountedPicker />
          <button type="button" onClick={() => setOpen(true)}>
            Edit playlist file
          </button>
          {open && (
            <AudioItemEditDialog
              isOpen
              onClose={() => setOpen(false)}
              item={initialAudioItem}
              parentCollectionId={1}
              parentCollectionType="playlist"
            />
          )}
        </FolderTreeProvider>
      );
    }

    renderWithProviders(<Harness />, { user: testUser() });

    await waitFor(() => {
      expect(screen.getByRole("tree", { name: "Audio library" })).toBeInTheDocument();
      expect(picker().getByRole("treeitem", { name: /Storm/ })).toBeVisible();
    });
    expect(filesGetCount).toBe(1);
    expect(foldersGetCount).toBe(1);

    // Expand the ambience folder in the tree so the file row is visible
    await user.click(library().getByText("ambience"));
    await waitFor(() => expect(library().getByText("Storm")).toBeVisible());

    await user.click(screen.getByRole("button", { name: "Edit playlist file" }));
    const nameInput = screen.getByLabelText("Name");
    await user.clear(nameInput);
    await user.type(nameInput, "Thunderstorm");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Save changes" })).not.toBeInTheDocument();
      // Both the ambience observer and the folder tree display the renamed file
      expect(screen.getAllByText("Thunderstorm")).toHaveLength(3);
    });
    expect(filesGetCount).toBe(1);
  });

  test("closing the edit dialog before a rename settles still refreshes ambience and the FolderTree", async () => {
    const user = userEvent.setup();
    let currentName = "Storm";
    const holdPut = deferred<void>();

    server.use(
      http.get("/api/audio/files", () => json([{ ...initialFileUI, name: currentName }])),
      http.get("/api/audio/folders", () => json(foldersFixture)),
      http.get("/api/audio/collections/ambience/2", () =>
        json({
          id: 2,
          name: "Weather",
          itemCount: 1,
          items: [stormDto({ name: currentName })],
        })
      ),
      http.put("/api/audio/files/101", async ({ request }) => {
        await holdPut.promise;
        const body = (await request.json()) as { name?: string };
        currentName = body.name ?? currentName;
        return json(stormDto({ name: currentName, path: `audio/ambience/${currentName}.mp3` }));
      })
    );

    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <FolderTreeProvider>
          <FolderTree />
          <AmbienceObserver />
          <button type="button" onClick={() => setOpen(true)}>
            Edit playlist file
          </button>
          {open && (
            <AudioItemEditDialog
              isOpen
              onClose={() => setOpen(false)}
              item={initialAudioItem}
              parentCollectionId={1}
              parentCollectionType="playlist"
            />
          )}
        </FolderTreeProvider>
      );
    }

    renderWithProviders(<Harness />);

    await waitFor(() => expect(screen.getByRole("tree", { name: "Audio library" })).toBeInTheDocument());
    await user.click(screen.getByText("ambience"));
    await waitFor(() => expect(screen.getAllByText("Storm").length).toBeGreaterThanOrEqual(2));

    await user.click(screen.getByRole("button", { name: "Edit playlist file" }));
    const nameInput = screen.getByLabelText("Name");
    await user.clear(nameInput);
    await user.type(nameInput, "Gale");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    // Unmount the dialog while PUT /api/audio/files/101 is still in flight
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    holdPut.resolve();

    await waitFor(() => {
      expect(screen.getAllByText("Gale")).toHaveLength(2);
    });
  });

  test("04-R2 · delayed folders load after playlist rename preserves the updated name and path in the tree", async () => {
    const user = userEvent.setup();
    let currentName = "Storm";
    let currentPath = "audio/ambience/Storm.mp3";
    let filesGetCount = 0;
    const holdFoldersGet = deferred<void>();
    const putFinished = deferred<void>();

    server.use(
      http.get("/api/audio/files", () => {
        filesGetCount += 1;
        return json([{ ...initialFileUI, name: currentName, path: currentPath }]);
      }),
      http.get("/api/audio/folders", async () => {
        await holdFoldersGet.promise;
        return json(foldersFixture);
      }),
      http.get("/api/audio/collections/ambience/2", () =>
        json({
          id: 2,
          name: "Weather",
          itemCount: 1,
          items: [stormDto({ name: currentName, path: currentPath })],
        })
      ),
      http.put("/api/audio/files/101", async ({ request }) => {
        const body = (await request.json()) as { name?: string };
        currentName = body.name ?? currentName;
        currentPath = `audio/ambience/${currentName}.mp3`;
        const response = json(stormDto({ name: currentName, path: currentPath }));
        putFinished.resolve();
        return response;
      })
    );

    function TreeFilePathProbe() {
      const { flatAudioFiles } = useFolderTree();
      const file = flatAudioFiles.find((entry) => entry.id === 101);
      return (
        <output aria-label="Tree file probe">
          {file ? `${file.name}|${file.path ?? ""}` : "empty"}
        </output>
      );
    }

    function Harness() {
      const [drawerOpen, setDrawerOpen] = useState(false);
      const [editorOpen, setEditorOpen] = useState(false);
      return (
        <FolderTreeProvider>
          <div style={{ visibility: drawerOpen ? "visible" : "hidden" }}>
            <FolderTree />
          </div>
          <TreeFilePathProbe />
          <AmbienceObserver />
          <button type="button" onClick={() => setDrawerOpen(true)}>
            Open library drawer
          </button>
          <button type="button" onClick={() => setEditorOpen(true)}>
            Edit playlist file
          </button>
          {editorOpen && (
            <AudioItemEditDialog
              isOpen
              onClose={() => setEditorOpen(false)}
              item={initialAudioItem}
              parentCollectionId={1}
              parentCollectionType="playlist"
            />
          )}
        </FolderTreeProvider>
      );
    }

    renderWithProviders(<Harness />);

    // Wait for initial files GET to finish while folders GET is still held
    await waitFor(() => {
      expect(filesGetCount).toBe(1);
      expect(screen.getByText("Storm")).toBeInTheDocument();
    });

    // Rename Storm from the playlist while the drawer is closed and folders GET is still pending
    await user.click(screen.getByRole("button", { name: "Edit playlist file" }));
    const nameInput = screen.getByLabelText("Name");
    await user.clear(nameInput);
    await user.type(nameInput, "Thunderstorm");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await putFinished.promise;
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(screen.getByLabelText("Tree file probe")).toHaveTextContent(
        "Thunderstorm|audio/ambience/Thunderstorm.mp3"
      );
    });

    // Now release the delayed folders GET; the older Promise.all must not revert Storm
    holdFoldersGet.resolve();

    await user.click(screen.getByRole("button", { name: "Open library drawer" }));
    await waitFor(() =>
      expect(screen.getByRole("tree", { name: "Audio library" })).toBeInTheDocument()
    );
    await user.click(screen.getByText("ambience"));

    await waitFor(() => {
      expect(screen.getAllByText("Thunderstorm")).toHaveLength(2);
      expect(screen.queryByText("Storm")).not.toBeInTheDocument();
      expect(screen.getByLabelText("Tree file probe")).toHaveTextContent(
        "Thunderstorm|audio/ambience/Thunderstorm.mp3"
      );
    });
    expect(filesGetCount).toBe(1);
  });
});

function scanResult(deletedFileIds: number[], filesMoved = 0): ScanResult {
  return {
    filesAdded: 0, filesDeleted: deletedFileIds.length, deletedFileIds, filesMoved,
    foldersAdded: 0, foldersDeleted: 0, skipped: [],
  };
}

describe("A5 · library scan refreshes collections alongside the folder tree", () => {
  test("Scan cancels only deleted loops and pending starts, even if refreshing the library fails", async () => {
    const user = userEvent.setup();
    const sources = controlSources(vi.mocked(resolveAudioSource));
    const [gone, pending, moved, stays] = [31, 32, 33, 34].map(id =>
      audioFile(id, { active: true, audioType: "ambience", folderId: 2 }));
    const layers = [gone, pending, moved, stays];
    sources.hold(pending);
    const mix = ambienceModule.applyMix(audioCollection(2, "ambience", layers), layers);
    await resolveAndLoad();
    expect(sources.isWaiting(pending)).toBe(true);
    const continuing = [howlOf(moved), howlOf(stays)];
    const movedPath = "audio/ambience/sound-33.mp3";
    const detail = collectionKeys.collection("ambience", 2);
    let committed = false;
    server.use(
      http.get("/api/audio/files", () => committed ? apiError(500, "Read failed") : json(layers)),
      http.get("/api/audio/folders", () => json(foldersFixture)),
      http.get("/api/audio/collections/ambience/2", () => {
        const files = committed ? [{ ...moved, path: movedPath }, stays] : layers;
        const items = files.map((file, position) => stormDto({ ...file, type: "audio", position }));
        return json({ id: 2, name: "Weather", itemCount: items.length, items });
      }),
      http.post("/api/audio/files/scan", () => apiError(409, "Scan refused"), { once: true }),
      http.post("/api/audio/files/scan", () => {
        committed = true;
        return json(scanResult([gone.id, pending.id], 1));
      }),
    );
    const { queryClient } = renderWithProviders(<><FolderTree /><AmbienceObserver /></>);
    await screen.findByText(gone.name);
    const scan = await screen.findByRole("button", { name: /Scan library/ });
    const cached = queryClient.getQueryState(soundLibraryKeys.files());
    await user.click(scan);
    expect(await screen.findByRole("alert")).toHaveTextContent("Scan refused");
    expect(queryClient.getQueryState(soundLibraryKeys.files())).toEqual(cached);
    expect(ambienceModule.mixFileIds).toEqual(layers.map(file => file.id));
    expect(ambienceModule.playingFileIds).toEqual([gone.id, moved.id, stays.id]);

    await user.click(scan);
    expect(await screen.findByRole("status")).toHaveTextContent(/1 file moved, 2 files removed/);
    await waitFor(() => expect(queryClient.getQueryState(soundLibraryKeys.files())?.status).toBe("error"));
    await waitFor(() => expect(queryClient.getQueryData(detail)).toMatchObject({
      items: [{ id: moved.id, path: movedPath }, { id: stays.id }],
    }));
    sources.release(pending);
    await resolveAndLoad();
    await mix;
    expect(ambienceModule.currentCollectionId).toBe(2);
    expect(ambienceModule.playingFileIds).toEqual([moved.id, stays.id]);
    expect(howlOf(pending)).toBeUndefined();
    expect(howlOf(gone)?.volume()).toBe(0);
    for (const [index, file] of [moved, stays].entries()) {
      expect(howlOf(file)).toBe(continuing[index]);
      expect(howlOf(file)?.playing()).toBe(true);
    }
  });

  test("Scan names missing sounds and shows both paths for moves, counting the rest of each list", async () => {
    const user = userEvent.setup();
    serveLibrary([]);
    const examples = ["Rain", "Wind", "Thunder"].map(name => ({ name, path: `audio/ambience/${name}.wav` }));
    const movedExamples = ["01", "02", "03"].map(name => ({
      name, from: `audio/music/AlbumA/${name}.wav`, to: `audio/music/AlbumB/${name}.wav`,
    }));
    const fileIds = [11, 12, 13, 14, 15];
    const confirmations: unknown[] = [];
    server.use(
      http.post("/api/audio/files/scan", async ({ request }) => {
        const body = await request.text();
        if (!body) return json({
          ...scanResult([], 4), movedExamples, missing: { fileIds, examples, collections: 2, macros: 0 },
        } satisfies ScanResult);
        confirmations.push(JSON.parse(body));
        return json(scanResult(fileIds));
      }),
    );
    renderWithProviders(<FolderTree />);
    await user.click(await screen.findByRole("button", { name: /Scan library/ }));
    const dialog = await screen.findByRole("dialog", { name: "5 files are missing" });
    expect(dialog).toHaveTextContent(/“Rain”.*“Wind”.*“Thunder”.*and 2 more/);
    expect(dialog).toHaveTextContent("breaks their links in Notes");
    await user.click(within(dialog).getByRole("button", { name: "Keep" }));
    const notice = screen.getByRole("status");
    expect(notice).toHaveTextContent("4 files moved");
    expect(notice).toHaveTextContent("“01” (audio/music/AlbumA/01.wav → audio/music/AlbumB/01.wav)");
    expect(notice).toHaveTextContent(/“02”.*“03”.*and 1 more/);
    await user.click(screen.getByRole("button", { name: /Scan library/ }));
    await user.click(await screen.findByRole("button", { name: "Remove 5 files" }));
    await waitFor(() => expect(confirmations).toEqual([{ removeMissingFileIds: fileIds }]));
  });

  test("Scan asks about an unused file and warns about Notes without claiming collection use", async () => {
    const user = userEvent.setup();
    serveLibrary([initialFileUI]);
    const scans: unknown[] = [];
    server.use(http.post("/api/audio/files/scan", async ({ request }) => {
      const body = await request.text();
      scans.push(body ? JSON.parse(body) : null);
      if (body) return json(scanResult([initialFileUI.id]));
      return json({
        ...scanResult([]),
        missing: {
          fileIds: [initialFileUI.id], collections: 0, macros: 0,
          examples: [{ name: "Storm", path: "audio/ambience/Storm.mp3" }],
        },
      } satisfies ScanResult);
    }));
    renderWithProviders(<FolderTree />);
    await user.click(await screen.findByRole("button", { name: /Scan library/ }));
    const dialog = await screen.findByRole("dialog", { name: "1 file is missing" });
    expect(dialog).toHaveTextContent("Storm");
    expect(dialog).toHaveTextContent("breaks its links in Notes");
    expect(dialog).not.toHaveTextContent(/collection|macro|volume|used in/i);
    expect(scans).toEqual([null]);
    await user.click(within(dialog).getByRole("button", { name: "Remove 1 file" }));
    await waitFor(() => expect(scans).toEqual([null, { removeMissingFileIds: [initialFileUI.id] }]));
  });

  test("Keep sends nothing and only confirmation removes a missing sound from the tree, playlist and macro", async () => {
    const user = userEvent.setup();
    const scans: unknown[] = [];
    let filePresent = true;
    let filesGetCount = 0;

    server.use(
      http.get("/api/audio/files", () => {
        filesGetCount += 1;
        return json(filePresent ? [initialFileUI] : []);
      }),
      http.get("/api/audio/folders", () => json(foldersFixture)),
      http.get("/api/audio/collections/playlist/1", () =>
        json({
          id: 1,
          name: "Combat",
          itemCount: filePresent ? 1 : 0,
          items: filePresent ? [stormDto()] : [],
        })
      ),
      http.get("/api/audio/macro/7", () =>
        json({
          id: 7,
          name: "Thunderclap",
          volume: 1,
          itemCount: filePresent ? 1 : 0,
          items: filePresent ? [stormDto({ delay: 0, volume: 1 })] : [],
        })
      ),
      http.post("/api/audio/files/scan", async ({ request }) => {
        const body = await request.text();
        scans.push(body ? JSON.parse(body) : null);
        if (!body) return json({
          ...scanResult([]),
          missing: {
            fileIds: [initialFileUI.id], collections: 1, macros: 1,
            examples: [{ name: "Storm", path: "audio/ambience/Storm.mp3" }],
          },
        });
        filePresent = false;
        return json(scanResult([initialFileUI.id]));
      })
    );

    renderWithProviders(
      <FolderTreeProvider>
        <FolderTree />
        <PlaylistAndMacroObservers />
      </FolderTreeProvider>
    );

    await waitFor(() => {
      expect(screen.getByRole("tree", { name: "Audio library" })).toBeInTheDocument();
      expect(screen.getByText("playlist:Storm")).toBeInTheDocument();
      expect(screen.getByText("macro:Storm")).toBeInTheDocument();
    });

    // Expand the ambience folder before scanning and prove the file is visible in the tree
    await user.click(screen.getByText("ambience"));
    await waitFor(() => expect(screen.getByText("Storm")).toBeInTheDocument());
    expect(filesGetCount).toBe(1);

    const scanButton = screen.getByRole("button", { name: "Scan library for new files" });
    await user.click(scanButton);

    const keep = await screen.findByRole("button", { name: "Keep" });
    expect(keep).toHaveFocus();
    const dialog = screen.getByRole("dialog", { name: "1 file is missing" });
    expect(dialog).toHaveTextContent("1 macro");
    expect(dialog).toHaveTextContent("“Storm” (audio/ambience/Storm.mp3)");
    expect(dialog).toHaveTextContent("breaks its links in Notes");
    await user.click(keep);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("playlist:Storm")).toBeVisible();
    expect(screen.getByText("Storm")).toBeVisible();
    expect(scans).toEqual([null]);

    await user.click(scanButton);
    await user.click(await screen.findByRole("button", { name: "Remove 1 file" }));
    await waitFor(() => {
      expect(scans).toEqual([null, null, { removeMissingFileIds: [initialFileUI.id] }]);
      expect(filesGetCount).toBe(4);
      expect(screen.getByRole("tree", { name: "Audio library" })).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Scan library for new files" })
      ).not.toBeDisabled();
    });

    await waitFor(() => {
      expect(screen.queryByText("playlist:Storm")).not.toBeInTheDocument();
      expect(screen.queryByText("macro:Storm")).not.toBeInTheDocument();
      expect(screen.queryByText("Storm")).not.toBeInTheDocument();
    });
  });

  test("04-R1 · a successful scan cancels a pending first collection read so vanished files do not stick", async () => {
    const user = userEvent.setup();
    let filePresent = true;
    let playlistFetches = 0;
    const holdFirstPlaylist = deferred<void>();

    server.use(
      http.get("/api/audio/collections/playlist/1", async () => {
        playlistFetches += 1;
        const presentAtStart = filePresent;
        if (playlistFetches === 1) await holdFirstPlaylist.promise;
        return json({
          id: 1,
          name: "Combat",
          itemCount: presentAtStart ? 1 : 0,
          items: presentAtStart ? [stormDto()] : [],
        });
      }),
      http.get("/api/audio/macro/7", () =>
        json({
          id: 7,
          name: "Thunderclap",
          volume: 1,
          itemCount: filePresent ? 1 : 0,
          items: filePresent ? [stormDto({ delay: 0, volume: 1 })] : [],
        })
      ),
      http.post("/api/audio/files/scan", () => {
        filePresent = false;
        return json(scanResult([initialFileUI.id]));
      })
    );

    renderWithProviders(
      <>
        <FileScanButton />
        <PlaylistAndMacroObservers />
      </>
    );

    await waitFor(() => {
      expect(playlistFetches).toBe(1);
      expect(screen.getByText("macro:Storm")).toBeInTheDocument();
    });
    expect(screen.queryByText("playlist:Storm")).not.toBeInTheDocument();

    const scanButton = screen.getByRole("button", { name: "Scan library for new files" });
    await user.click(scanButton);

    // Release the obsolete pre-scan playlist GET after scan completes
    holdFirstPlaylist.resolve();

    await waitFor(() => {
      expect(playlistFetches).toBe(2);
      expect(scanButton).not.toBeDisabled();
      expect(screen.queryByText("macro:Storm")).not.toBeInTheDocument();
      expect(screen.queryByText("playlist:Storm")).not.toBeInTheDocument();
    });
  });

  test("a failed scan does not invalidate collections or report successful removal", async () => {
    const user = userEvent.setup();
    const onScanComplete = vi.fn(async () => {});
    let playlistFetches = 0;
    let macroFetches = 0;

    server.use(
      http.get("/api/audio/collections/playlist/1", () => {
        playlistFetches += 1;
        return json({
          id: 1,
          name: "Combat",
          itemCount: 1,
          items: [stormDto()],
        });
      }),
      http.get("/api/audio/macro/7", () => {
        macroFetches += 1;
        return json({
          id: 7,
          name: "Thunderclap",
          volume: 1,
          itemCount: 1,
          items: [stormDto({ delay: 0, volume: 1 })],
        });
      }),
      http.post("/api/audio/files/scan", () => apiError(500, "Scan failed"))
    );

    renderWithProviders(
      <>
        <FileScanButton onScanComplete={onScanComplete} />
        <PlaylistAndMacroObservers />
      </>
    );

    await waitFor(() => {
      expect(screen.getByText("playlist:Storm")).toBeInTheDocument();
      expect(screen.getByText("macro:Storm")).toBeInTheDocument();
    });

    const scanButton = screen.getByRole("button", { name: "Scan library for new files" });
    await user.click(scanButton);

    await waitFor(() => expect(scanButton).not.toBeDisabled());
    expect(onScanComplete).not.toHaveBeenCalled();
    expect(playlistFetches).toBe(1);
    expect(macroFetches).toBe(1);
    expect(screen.getByText("playlist:Storm")).toBeInTheDocument();
    expect(screen.getByText("macro:Storm")).toBeInTheDocument();
  });
});

function serveLibrary(files: AudioFileUI[]) {
  server.use(
    http.get("/api/audio/files", () => json(files)),
    http.get("/api/audio/folders", () => json(foldersFixture)),
    http.get("/api/audio/collections/ambience/2", () => json(audioCollection(2, "ambience", []))),
  );
}

test("A fresh tree shares reads with a later picker, and a rename overtaking a refetch wins in both", async () => {
  const user = userEvent.setup();
  let file = initialFileUI;
  let reads = 0;
  let folders = 0;
  const pending = deferred();
  const release = deferred();
  serveLibrary([]);
  server.use(
    http.get("/api/audio/files", async () => {
      const snapshot = file;
      if (++reads === 2) {
        pending.resolve();
        await release.promise;
      }
      return json([snapshot]);
    }),
    http.get("/api/audio/folders", () => {
      folders++;
      return json(foldersFixture);
    }),
    http.put("/api/audio/files/101", () => {
      file = { ...file, name: "Thunder" };
      return json(file);
    }),
  );
  function Harness() {
    const [open, setOpen] = useState(false);
    return <><FolderTree /><button onClick={() => setOpen(true)}>Pick</button>{open && <MountedPicker />}</>;
  }
  const { queryClient } = renderWithProviders(<Harness />, { user: testUser() });
  await user.click(await screen.findByText("ambience"));
  await user.click(screen.getByText("Pick"));
  expect(picker().getByText("Storm")).toBeVisible();
  expect([reads, folders]).toEqual([1, 1]);

  const refetch = queryClient.refetchQueries({ queryKey: soundLibraryKeys.files() });
  await pending.promise;
  await user.click(library().getByRole("button", { name: "Edit Storm" }));
  const name = screen.getByLabelText("Name");
  await user.clear(name);
  await user.type(name, "Thunder");
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(library().getByText("Thunder")).toBeVisible());
  release.resolve();
  await act(async () => { await refetch; });
  expect(queryClient.getQueryData<AudioFileUI[]>(soundLibraryKeys.files())?.[0].name).toBe("Thunder");
  await waitFor(() => {
    expect(queryClient.isFetching()).toBe(0);
    expect(picker().getByText("Thunder")).toBeVisible();
    expect(library().getByText("Thunder")).toBeVisible();
  });
});

test("An empty folder becomes a picker destination on upload, then a live search sees downloads and a scan", async () => {
  const user = userEvent.setup();
  const files = [initialFileUI];
  const folders = [...foldersFixture];
  const newFolder: Folder = { id: 3, name: "Weather", parentId: 2, type: "ambience" };
  serveLibrary(files);
  server.use(
    http.get("/api/audio/folders", () => json(folders)),
    http.post("/api/audio/folders", () => {
      folders.push(newFolder);
      return json(newFolder);
    }),
    http.post("/api/audio/files/upload", () => {
      files.push({ ...initialFileUI, id: 102, folderId: 3, name: "Rainstorm" });
      return json({});
    }),
    http.post("/api/audio/files/scan", () => {
      files[0] = { ...initialFileUI, name: "Wind" };
      return json(scanResult([]));
    }),
  );
  renderWithProviders(<><FolderTree /><MountedPicker /></>, { user: testUser() });
  await user.click(await screen.findByRole("button", { name: "New folder in ambience" }));
  await user.type(screen.getByLabelText("Folder name"), "Weather");
  await user.click(screen.getByRole("button", { name: "Create" }));
  await user.click(await screen.findByRole("button", { name: "New file in Weather" }));
  await user.upload(screen.getByLabelText("Audio files"), new File(["a"], "Rainstorm.mp3", { type: "audio/mpeg" }));
  // jsdom does not count a user-event FileList for native required validation.
  fireEvent.submit(screen.getByRole("button", { name: "Add file" }).closest("form")!);
  await waitFor(() => expect(picker().getByText("Weather")).toBeVisible());
  expect(library().queryByText("Rainstorm")).toBeNull();
  await user.click(library().getByText("Weather"));
  expect(library().getByText("Rainstorm")).toBeVisible();
  await user.click(library().getByText("Storm"));

  const search = screen.getByRole("searchbox");
  await user.type(search, "storm");
  const file = stormDto({ id: 103, name: "Storm front" });
  files.push(file);
  act(() => downloadEventBus.publish({
    type: "DownloadProgress",
    payload: { jobId: "rain", fileIndex: 1, totalFiles: 2, downloadType: "audio", timestamp: file.addedAt, file },
  }));
  await waitFor(() => expect(picker().getByText("Storm front")).toBeVisible());
  expect(library().getAllByRole("treeitem").map(row => row.getAttribute("aria-label"))).toEqual([
    "audio / ambience / Storm", "audio / ambience / Storm front", "audio / ambience / Weather / Rainstorm",
  ]);
  await user.clear(search);
  await user.click(screen.getByRole("button", { name: /Scan library/ }));
  await waitFor(() => expect(picker().getByText("Wind")).toBeVisible());
  expect(library().getByRole("treeitem", { name: "Wind", selected: true })).toBeVisible();
  expect(library().getByText("Rainstorm")).toBeVisible();
});

test("Keyboard focus crosses the window, survives scrolling and selects mixed types with one tree tab stop", async () => {
  const user = userEvent.setup();
  serveLibrary(Array.from({ length: 3000 }, (_, id) => ({
    ...initialFileUI, id, name: String(id).padStart(4, "0"), audioType: id % 2 ? "music" : "sfx",
  })));
  renderWithProviders(<FolderTree />);
  await user.click(await screen.findByText("ambience"));
  const tree = screen.getByRole("tree");
  expect(library().getAllByRole("treeitem").length).toBeLessThan(100);
  await user.keyboard("{ArrowRight}{ArrowDown>50} {ArrowDown}{Control>} {/Control}");
  fireEvent.scroll(tree, { target: { scrollTop: 1400 } });
  expect(library().getByRole("treeitem", { name: "0050", selected: true })).toBeInTheDocument();
  const focused = library().getByRole("treeitem", { name: "0051", selected: true });
  expect(focused).toHaveFocus();
  const source = library().getByText("0050").closest("[draggable]")!;
  const dataTransfer = { setData: vi.fn(), setDragImage: vi.fn() };
  // Finish the drag image cleanup before jsdom tears down the document.
  vi.useFakeTimers();
  try {
    fireEvent.dragStart(source, { dataTransfer });
    act(() => { vi.runOnlyPendingTimers(); });
  } finally {
    vi.useRealTimers();
  }
  fireEvent.scroll(tree, { target: { scrollTop: 70000 } });
  expect(library().getByText("2500")).toBeVisible();
  expect(focused).toHaveFocus();
  expect(source).toBeInTheDocument();
  fireEvent.dragEnd(source);
  expect(source).not.toBeInTheDocument();
  expect(tree.querySelectorAll('[tabindex="0"]')).toHaveLength(1);
  await user.keyboard("{ArrowLeft}{F2}");
  expect(library().getByRole("button", { name: "New file in ambience" })).toHaveFocus();
});
