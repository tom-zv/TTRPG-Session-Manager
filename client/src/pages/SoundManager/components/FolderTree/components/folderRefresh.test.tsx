import { useState } from "react";
import { screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { resetFakeSockets } from "src/test/fakes/socket.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders } from "src/test/render.js";
import type { AudioFileDTO } from "shared/DTO/audio/files.js";
import type { AudioFile } from "../../../types/AudioItem.js";
import type { AudioFileUI, Folder } from "../types.js";
import { useCollectionQuery } from "../../../api/collections/useCollectionQueries.js";
import AudioItemEditDialog from "../../AudioItemEditDialog/AudioItemEditDialog.js";
import { FolderTreeProvider, useFolderTree } from "../context/FolderTreeContext.js";
import FolderTree from "./FolderTree.js";
import FileScanButton from "./FileScanButton.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);

beforeEach(() => {
  resetFakeSockets();
});

afterEach(() => {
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
  { id: 1, name: "audio", type: "root", parentId: null as unknown as number },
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
        // Match the real server's raw snake_case row from PUT /api/audio/files/:id
        return json({
          id: 101,
          name: currentName,
          audio_type: "ambience",
          rel_path: currentPath,
          url: null,
          folder_id: 2,
          duration: 90,
          added_at: "2026-01-01T00:00:00.000Z",
        });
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

    await waitFor(() => {
      expect(screen.getByRole("tree", { name: "Audio library" })).toBeInTheDocument();
      expect(screen.getByText("Storm")).toBeInTheDocument();
    });
    expect(filesGetCount).toBe(1);
    expect(foldersGetCount).toBe(1);

    // Expand the ambience folder in the tree so the file row is visible
    await user.click(screen.getByText("ambience"));
    await waitFor(() => expect(screen.getAllByText("Storm").length).toBeGreaterThanOrEqual(2));

    await user.click(screen.getByRole("button", { name: "Edit playlist file" }));
    const nameInput = screen.getByLabelText("Name");
    await user.clear(nameInput);
    await user.type(nameInput, "Thunderstorm");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      // Both the ambience observer and the folder tree display the renamed file
      expect(screen.getAllByText("Thunderstorm")).toHaveLength(2);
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
        return json({
          id: 101,
          name: currentName,
          audio_type: "ambience",
          rel_path: `audio/ambience/${currentName}.mp3`,
          url: null,
          folder_id: 2,
          duration: 90,
        });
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
        const response = json({
          id: 101,
          name: currentName,
          audio_type: "ambience",
          rel_path: currentPath,
          url: null,
          folder_id: 2,
          duration: 90,
          added_at: "2026-01-01T00:00:00.000Z",
        });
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

describe("A5 · library scan refreshes collections alongside the folder tree", () => {
  test("a successful scan removes a vanished file from the expanded folder tree, playlist, and macro", async () => {
    const user = userEvent.setup();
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
      http.post("/api/audio/files/scan", () => {
        filePresent = false;
        return json({});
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

    // Wait for tree reload to complete before asserting disappearance
    await waitFor(() => {
      expect(filesGetCount).toBe(2);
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
        return json({});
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
