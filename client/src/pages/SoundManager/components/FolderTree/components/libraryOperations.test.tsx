import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { AudioFileDTO } from "shared/DTO/audio/files.js";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import { resetFakeSockets } from "src/test/fakes/socket.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { useCollectionQuery } from "../../../api/collections/useCollectionQueries.js";
import { soundLibraryKeys } from "../../../api/files/useSoundLibrary.js";
import { ambienceModule } from "../../../services/AudioService/playback.js";
import type { AudioFileUI, Folder } from "../types.js";
import { FolderTreeProvider } from "../context/FolderTreeContext.js";
import FolderTree from "./FolderTree.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);

const folders: Folder[] = [
  { id: 1, name: "audio", type: "root", parentId: null },
  { id: 2, name: "music", type: "music", parentId: 1 },
  { id: 10, name: "Cave", type: "music", parentId: 2 },
  { id: 11, name: "Rain", type: "music", parentId: 2 },
  { id: 12, name: "Deep", type: "music", parentId: 10 },
];
const files: AudioFileUI[] = [
  { id: 101, name: "Drip", audioType: "music", folderId: 10, duration: 5, path: "audio/music/Cave/Drip.mp3" },
  { id: 102, name: "Echo", audioType: "music", folderId: 10, duration: 6, path: "audio/music/Cave/Echo.mp3" },
];
const dto = (file: AudioFileUI, overrides: Partial<AudioFileDTO> = {}): AudioFileDTO =>
  ({ ...file, type: "audio", duration: file.duration ?? 0, addedAt: "2026-01-01T00:00:00.000Z", ...overrides });

function transfer() {
  const data = new Map<string, string>();
  return {
    get types() { return [...data.keys()]; },
    dropEffect: "none",
    setData: (type: string, raw: string) => data.set(type, raw),
    getData: (type: string) => data.get(type) ?? "",
    setDragImage: () => {},
  };
}

function Playlist() {
  const { data } = useCollectionQuery("playlist", 1);
  return <ul aria-label="Playlist">{(data?.items ?? []).map(item => <li key={item.id}>{item.name} {item.type === "file" ? item.path : ""}</li>)}</ul>;
}

let playlistReads = 0;
let moveRequests: unknown[] = [];

beforeEach(() => {
  installLayoutApis();
  resetFakeSockets();
  playlistReads = 0;
  moveRequests = [];
  server.use(
    http.get("/api/audio/downloads", () => json({ jobs: [] })),
    http.get("/api/audio/files", () => json(files)),
    http.get("/api/audio/folders", () => json(folders)),
    http.get("/api/audio/collections/playlist/1", () => {
      playlistReads++;
      return json({ id: 1, name: "List", itemCount: 1, items: [dto(files[0], { position: 0 })] });
    }),
  );
});

async function renderTree() {
  const user = userEvent.setup();
  const view = renderWithProviders(
    <FolderTreeProvider><FolderTree /><Playlist /></FolderTreeProvider>, { user: testUser() });
  const tree = () => within(screen.getByRole("tree", { name: "Audio library" }));
  await waitFor(() => expect(tree().getByText("music")).toBeVisible());
  await user.click(tree().getByText("music"));
  await user.click(tree().getByText("Cave"));
  await waitFor(() => expect(tree().getByText("Drip")).toBeVisible());
  await waitFor(() => expect(playlistReads).toBe(1));
  return { ...view, user, tree };
}

function drag(source: HTMLElement, target: HTMLElement) {
  const dataTransfer = transfer();
  fireEvent.dragStart(source, { dataTransfer });
  fireEvent.dragEnter(target, { dataTransfer });
  fireEvent.dragOver(target, { dataTransfer });
  const row = target.closest('[draggable="true"]')!;
  const highlighted = /dropTarget/.test(row.className);
  fireEvent.drop(target, { dataTransfer });
  fireEvent.dragEnd(source, { dataTransfer });
  return highlighted;
}

describe("moving from the tree", () => {
  test("dropping selected files on a folder sends one request, moves the rows and refreshes the playlist", async () => {
    server.use(http.post("/api/audio/files/move", async ({ request }) => {
      moveRequests.push(await request.json());
      return json({ files: [dto(files[0], { folderId: 11, path: "audio/music/Rain/Drip.mp3" }), dto(files[1], { folderId: 11, path: "audio/music/Rain/Echo.mp3" })] });
    }));
    const { user, tree, queryClient } = await renderTree();
    await user.click(tree().getByText("Drip"));
    await user.keyboard("{Control>}");
    fireEvent.click(tree().getByText("Echo"), { ctrlKey: true });

    expect(drag(tree().getByText("Drip"), tree().getByText("Rain"))).toBe(true);

    await waitFor(() => expect(playlistReads).toBe(2));
    expect(moveRequests).toEqual([{ fileIds: [101, 102], folderId: 11 }]);
    const cached = queryClient.getQueryData<AudioFileUI[]>(soundLibraryKeys.files())!;
    expect(cached.map(file => file.folderId)).toEqual([11, 11]);
    await waitFor(() => expect(tree().getAllByText(/Drip|Echo/)).toHaveLength(2));
  });

  test("a folder dropped on a folder moves it, and a descendant or current parent shows no target", async () => {
    const patches: unknown[] = [];
    server.use(http.patch("/api/audio/folders/10", async ({ request }) => {
      patches.push(await request.json());
      return json({ folder: { ...folders[2], parentId: 11 }, files: files.map(file => dto(file, { path: `audio/music/Rain/Cave/${file.name}.mp3` })) });
    }));
    const { tree, queryClient } = await renderTree();

    expect(drag(tree().getByText("Cave"), tree().getByText("Deep"))).toBe(false);
    expect(drag(tree().getByText("Cave"), tree().getByText("music"))).toBe(false);
    expect(patches).toEqual([]);

    expect(drag(tree().getByText("Cave"), tree().getByText("Rain"))).toBe(true);
    await waitFor(() => expect(patches).toEqual([{ parentId: 11 }]));
    await waitFor(() => expect(queryClient.getQueryData<Folder[]>(soundLibraryKeys.folders())!.find(f => f.id === 10)?.parentId).toBe(11));
  });

  test("a refused move leaves the tree as it was and shows the server's reason", async () => {
    server.use(http.post("/api/audio/files/move", () => apiError(400, "A file named Drip already exists in Rain")));
    const { tree, queryClient } = await renderTree();
    drag(tree().getByText("Drip"), tree().getByText("Rain"));

    expect(await screen.findByRole("alert")).toHaveTextContent("A file named Drip already exists in Rain");
    expect(queryClient.getQueryData<AudioFileUI[]>(soundLibraryKeys.files())!.map(f => f.folderId)).toEqual([10, 10]);
    expect(playlistReads).toBe(1);
  });
});

describe("the right-click menu", () => {
  const rightClick = (row: HTMLElement) => fireEvent.contextMenu(row, { button: 2, clientX: 10, clientY: 10 });

  test("a selected file adds the whole selection to the chosen playlist, without what it already has", async () => {
    const added: unknown[] = [];
    server.use(
      http.get("/api/audio/collections/:type", ({ params }) => json(params.type === "playlist" ? [{ id: 1, name: "List", itemCount: 1 }] : [])),
      http.post("/api/audio/collections/playlist/1/*", async ({ request }) => {
        added.push(await request.json());
        return json({});
      }),
    );
    const { user, tree } = await renderTree();
    await user.click(tree().getByText("Drip"));
    fireEvent.click(tree().getByText("Echo"), { ctrlKey: true });

    rightClick(tree().getByText("Echo"));
    const addTo = await screen.findByRole("menuitem", { name: /^Add to playlist/ });
    await waitFor(() => expect(addTo).not.toHaveAttribute("aria-disabled"));
    await user.click(addTo);
    await user.click(screen.getByRole("menuitem", { name: "List" }));

    expect(await screen.findByText("Added 1 file to “List”.")).toBeVisible();
    expect(JSON.stringify(added)).toContain("102");
    expect(JSON.stringify(added)).not.toContain("101");
  });

  test("a file outside the selection is deleted alone", async () => {
    server.use(http.get("/api/audio/collections/:type", () => json([])));
    const { user, tree } = await renderTree();
    await user.click(tree().getByText("Drip"));
    rightClick(tree().getByText("Echo"));
    await user.click(screen.getByRole("menuitem", { name: "Delete" }));
    const question = await screen.findByRole("dialog");
    expect(question).toHaveTextContent("Echo");
    expect(question).not.toHaveTextContent("Drip");
  });
});

describe("hovering a drop", () => {
  function hover(source: HTMLElement, target: HTMLElement) {
    const dataTransfer = transfer();
    fireEvent.dragStart(source, { dataTransfer });
    fireEvent.dragEnter(target, { dataTransfer });
    const accepted = !fireEvent.dragOver(target, { dataTransfer });
    const effect = dataTransfer.dropEffect;
    fireEvent.dragEnd(source, { dataTransfer });
    return { accepted, effect };
  }

  test("a refused target leaves dragover alone, an eligible one cancels it with a move cursor", async () => {
    const { tree } = await renderTree();
    expect(hover(tree().getByText("Cave"), tree().getByText("Deep"))).toEqual({ accepted: false, effect: "none" });
    expect(hover(tree().getByText("Drip"), tree().getByText("Cave"))).toEqual({ accepted: false, effect: "none" });
    expect(hover(tree().getByText("Drip"), tree().getByText("Rain"))).toEqual({ accepted: true, effect: "move" });
    expect(hover(tree().getByText("Cave"), tree().getByText("Rain"))).toEqual({ accepted: true, effect: "move" });
  });
});

describe("renaming a folder", () => {
  test("shows the new name everywhere, and a refusal keeps the dialog open with the reason", async () => {
    let attempts = 0;
    server.use(http.patch("/api/audio/folders/10", async ({ request }) => {
      const { name } = await request.json() as { name: string };
      if (++attempts === 1) return apiError(400, "A folder named Rain already exists");
      return json({ folder: { ...folders[2], name }, files: files.map(file => dto(file, { path: `audio/music/${name}/${file.name}.mp3` })) });
    }));
    const { user, tree, queryClient } = await renderTree();

    await user.click(tree().getByRole("button", { name: "Rename Cave", hidden: true }));
    const input = screen.getByLabelText("Folder name");
    await user.clear(input);
    await user.type(input, "Rain");
    await user.click(screen.getByRole("button", { name: "Rename" }));
    expect(await screen.findByText("A folder named Rain already exists")).toBeVisible();
    expect(queryClient.getQueryData<Folder[]>(soundLibraryKeys.folders())!.find(f => f.id === 10)?.name).toBe("Cave");

    await user.clear(input);
    await user.type(input, "Grotto");
    await user.click(screen.getByRole("button", { name: "Rename" }));
    await waitFor(() => expect(tree().getByText("Grotto")).toBeVisible());
    expect(tree().queryByText("Cave")).toBeNull();
    await waitFor(() => expect(playlistReads).toBe(2));
  });

  test("seed folders offer neither rename nor delete", async () => {
    const { tree } = await renderTree();
    expect(tree().queryByRole("button", { name: "Rename music", hidden: true })).toBeNull();
    expect(tree().queryByRole("button", { name: "Delete music", hidden: true })).toBeNull();
  });
});

describe("deleting", () => {
  test("a folder asks with its usage first; cancel changes nothing and confirm removes it with its files", async () => {
    const deletes: string[] = [];
    const stopLayers = vi.spyOn(ambienceModule, "stopDeletedFiles");
    server.use(
      http.get("/api/audio/folders/10/usage", () => json({ folders: 2, files: 2, unscannedFiles: 1, memberships: 3 })),
      http.delete("/api/audio/folders/10", ({ request }) => {
        deletes.push(new URL(request.url).search);
        return json({ success: true, deletedCount: 2 });
      }),
    );
    const { user, tree, queryClient } = await renderTree();

    await user.click(tree().getByRole("button", { name: "Delete Cave", hidden: true }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("2 files in 2 folders (plus 1 file not in the library)");
    expect(dialog).toHaveTextContent("3 entries in playlists and other collections will be removed");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(deletes).toEqual([]);
    expect(tree().getByText("Cave")).toBeVisible();

    await user.click(tree().getByRole("button", { name: "Delete Cave", hidden: true }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(tree().queryByText("Cave")).toBeNull());
    expect(deletes).toEqual(["?contents=true"]);
    expect(stopLayers.mock.calls).toEqual([[[101, 102]]]);
    stopLayers.mockRestore();
    expect(queryClient.getQueryData<AudioFileUI[]>(soundLibraryKeys.files())).toEqual([]);
    expect(queryClient.getQueryData<Folder[]>(soundLibraryKeys.folders())!.map(f => f.id)).toEqual([1, 2, 11]);
    await waitFor(() => expect(playlistReads).toBe(2));
  });

  test("a late usage answer cannot turn an open file confirmation into a folder delete", async () => {
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const requests: string[] = [];
    server.use(
      http.get("/api/audio/folders/10/usage", async () => {
        await held;
        return json({ folders: 2, files: 2, unscannedFiles: 0, memberships: 0 });
      }),
      http.delete("/api/audio/folders/10", () => { requests.push("folder"); return json({ success: true, deletedCount: 2 }); }),
      http.delete("/api/audio/files", () => { requests.push("files"); return json({ success: true, deletedCount: 1 }); }),
    );
    const { user, tree } = await renderTree();

    await user.click(tree().getByRole("button", { name: "Delete Cave", hidden: true }));
    await user.click(tree().getByText("Drip"));
    await user.click(screen.getByRole("button", { name: "Delete" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Delete “Drip”");

    release();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(screen.getByRole("dialog")).toHaveTextContent("Delete “Drip”");
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(requests).toEqual(["files"]));
  });

  test("two folder requests finishing in reverse order leave the newer one's dialog", async () => {
    const releases = new Map<number, () => void>();
    const gate = (id: number) => new Promise<void>(resolve => releases.set(id, resolve));
    server.use(
      http.get("/api/audio/folders/:id/usage", async ({ params }) => {
        const id = Number(params.id);
        await gate(id);
        return json({ folders: 1, files: id, unscannedFiles: 0, memberships: 0 });
      }),
    );
    const { user, tree } = await renderTree();
    await user.click(tree().getByRole("button", { name: "Delete Cave", hidden: true }));
    await user.click(tree().getByRole("button", { name: "Delete Rain", hidden: true }));
    await waitFor(() => expect(releases.size).toBe(2));

    releases.get(11)!();
    expect(await screen.findByRole("dialog")).toHaveTextContent("Delete “Rain”");
    releases.get(10)!();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(screen.getByRole("dialog")).toHaveTextContent("Delete “Rain”");
  });

  test("cancelling the newer dialog before an older usage answer arrives keeps everything closed", async () => {
    const releases = new Map<number, () => void>();
    server.use(
      http.get("/api/audio/folders/:id/usage", async ({ params }) => {
        const id = Number(params.id);
        await new Promise<void>(resolve => releases.set(id, resolve));
        return json({ folders: 1, files: 1, unscannedFiles: 0, memberships: 0 });
      }),
    );
    const { user, tree } = await renderTree();
    await user.click(tree().getByRole("button", { name: "Delete Cave", hidden: true }));
    await user.click(tree().getByRole("button", { name: "Delete Rain", hidden: true }));
    await waitFor(() => expect(releases.size).toBe(2));
    releases.get(11)!();
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();

    releases.get(10)!();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("the selection bar deletes the selected files after a confirmation, and Escape clears the selection", async () => {
    const bodies: unknown[] = [];
    server.use(http.delete("/api/audio/files", async ({ request }) => {
      bodies.push(await request.json());
      return json({ success: true, deletedCount: 1 });
    }));
    const { user, tree, queryClient } = await renderTree();

    await user.click(tree().getByText("Drip"));
    expect(screen.getByRole("toolbar", { name: "Selected files" })).toHaveTextContent("1 selected");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("toolbar", { name: "Selected files" })).toBeNull();

    await user.click(tree().getByText("Drip"));
    await user.click(screen.getByRole("button", { name: "Delete" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Delete “Drip”");
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));

    await waitFor(() => expect(tree().queryByText("Drip")).toBeNull());
    expect(bodies).toEqual([{ fileIds: [101] }]);
    expect(queryClient.getQueryData<AudioFileUI[]>(soundLibraryKeys.files())!.map(f => f.id)).toEqual([102]);
    expect(screen.queryByRole("toolbar", { name: "Selected files" })).toBeNull();
    await waitFor(() => expect(playlistReads).toBe(2));
  });

  test("rows deleted but cleanup failed on disk: the library is reloaded and the errors show", async () => {
    server.use(http.delete("/api/audio/files", () => json({ success: false, deletedCount: 1, errors: ["Could not remove Drip.mp3"] })));
    const { user, tree } = await renderTree();
    await user.click(tree().getByText("Drip"));
    await user.click(screen.getByRole("button", { name: "Delete" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Delete" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not remove Drip.mp3");
    await act(async () => {});
  });
});
