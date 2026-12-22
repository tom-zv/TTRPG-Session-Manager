import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { http } from "msw";
import { afterEach, expect, it, vi } from "vitest";
import { DropArea } from "src/components/DropTargetContext/DropTargetContext.js";
import { buildSoundLibrary } from "src/components/Picker/soundTree.js";
import { useDropTarget } from "src/hooks/useDropTarget.js";
import { useDropTargetContext } from "src/hooks/useDropTargetContext.js";
import { audioCollection, audioFile } from "src/test/audio.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders } from "src/test/render.js";
import { collectionKeys } from "../../../api/collections/useCollectionQueries.js";
import { audioFiles, audioMacros, dragFile } from "../../../services/audioDrag.js";
import { CollectionIndex } from "../../Deck/CollectionIndex.js";
import { useFolderTreeDragDrop } from "../../FolderTree/hooks/useFolderTreeDragDrop.js";
import type { Folder } from "../../FolderTree/types.js";
import { useCollectionMutations } from "./useCollectionActions.js";
import { useItemDragDrop } from "./useItemDragDrop.js";

afterEach(() => { vi.useRealTimers(); });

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

it("ignores foreign drags and macros and shares the last pointer in a frame between list and panel", () => {
  vi.useFakeTimers();
  const measure = vi.fn((event: React.DragEvent) => event.target === screen.getByText("Last") ? 2 : 1);
  const drop = vi.fn();
  function List() {
    const { isDraggingOver, dropIndex, dropAreaProps } = useDropTarget({
      acceptedTypes: [audioFiles], onDrop: drop, calculateDropIndex: measure,
    });
    useDropTargetContext("playlist", dropAreaProps, isDraggingOver);
    return <section {...dropAreaProps}>
      <span>First</span><span>Last</span><output>{isDraggingOver ? dropIndex ?? "over" : "idle"}</output>
    </section>;
  }
  renderWithProviders(<DropArea zoneId="playlist"><div>Panel</div><List /></DropArea>);
  const first = screen.getByText("First");
  const last = screen.getByText("Last");
  const panel = screen.getByText("Panel");
  const dataTransfer = transfer();
  const payload = { source: { kind: "library" }, items: [dragFile(audioFile(3))] };
  for (const mime of ["text/plain", "application/json", audioMacros.mime]) {
    dataTransfer.setData(mime, JSON.stringify(payload));
    expect(fireEvent.dragEnter(first, { dataTransfer })).toBe(true);
    expect(fireEvent.dragOver(panel, { dataTransfer })).toBe(true);
    expect(fireEvent.drop(first, { dataTransfer })).toBe(true);
  }
  act(() => vi.advanceTimersByTime(20));
  expect(dataTransfer.dropEffect).toBe("none");
  expect(screen.getByRole("status")).toHaveTextContent("idle");
  expect(measure).not.toHaveBeenCalled();
  expect(drop).not.toHaveBeenCalled();

  dataTransfer.setData(audioFiles.mime, JSON.stringify(payload));
  fireEvent.dragEnter(first, { dataTransfer });
  for (const target of [first, panel, first, last]) expect(fireEvent.dragOver(target, { dataTransfer })).toBe(false);
  act(() => vi.advanceTimersByTime(20));
  expect(measure).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("status")).toHaveTextContent("2");
  fireEvent.dragOver(first, { dataTransfer });
  fireEvent.dragEnd(document);
  act(() => vi.advanceTimersByTime(20));
  expect(screen.getByRole("status")).toHaveTextContent("idle");
  expect(measure).toHaveBeenCalledTimes(1);

  fireEvent.dragOver(panel, { dataTransfer });
  fireEvent.drop(panel, { dataTransfer });
  act(() => vi.advanceTimersByTime(20));
  expect(drop).toHaveBeenCalledExactlyOnceWith(payload, 1);
  expect(measure).toHaveBeenCalledTimes(2);
});

it("only opens a tab after a compatible drag rests on it and cancels pending switches on dragend", () => {
  vi.useFakeTimers();
  const select = vi.fn();
  renderWithProviders(<CollectionIndex idPrefix="scene" label="Scenes" selectedId={1}
    collections={[audioCollection(1, "ambience", []), audioCollection(2, "ambience", [])]}
    onSelect={select} acceptedDropTypes={[audioFiles]} onDropItems={vi.fn()} createLabel="New" onCreate={vi.fn()} />);
  const tab = screen.getByRole("tab", { name: "ambience-2" });
  const dataTransfer = transfer();
  dataTransfer.setData(audioMacros.mime, "{}");
  expect(fireEvent.dragEnter(tab, { dataTransfer })).toBe(true);
  act(() => vi.advanceTimersByTime(600));
  expect(select).not.toHaveBeenCalled();
  dataTransfer.setData(audioFiles.mime, "{}");
  fireEvent.dragEnter(tab, { dataTransfer });
  fireEvent.dragEnd(document);
  act(() => vi.advanceTimersByTime(600));
  expect(select).not.toHaveBeenCalled();
  fireEvent.dragEnter(tab, { dataTransfer });
  act(() => vi.advanceTimersByTime(600));
  expect(select).toHaveBeenCalledExactlyOnceWith(2);
});

const tracks = [audioFile(1), audioFile(2), audioFile(3), audioFile(4)];
function Playlist({ id, items = tracks }: { id: number; items?: typeof tracks }) {
  const { addItemsMutation, updateItemPositionsMutation } = useCollectionMutations(id, "playlist");
  const { dragItemProps, dropAreaProps } = useItemDragDrop({
    collectionType: "playlist", collectionId: id, items, selectedItemIds: [1, 3],
    isDragSource: true, isDropTarget: true, isReorderable: true, acceptedDropTypes: [audioFiles],
    addItems: addItemsMutation, updateItemPosition: updateItemPositionsMutation, calculateDropTarget: () => 2,
  });
  return <section {...dropAreaProps} aria-label={`Playlist ${id}`}>
    {items.map(item => <span key={item.id} {...dragItemProps(item)}>{item.name}</span>)}
  </section>;
}

it("reorders a selection before the next unselected track and adds the same drag to another playlist", async () => {
  const writes: unknown[] = [];
  const record = async ({ request }: { request: Request }) => {
    writes.push(await request.json());
    return json({ success: true });
  };
  server.use(
    http.put("/api/audio/collections/playlist/1/files/order", record),
    http.post("/api/audio/collections/playlist/2/files/batch", record),
  );
  renderWithProviders(<><Playlist id={1} /><Playlist id={2} items={[]} /></>);
  const source = screen.getByText("sound-1");
  for (const id of [1, 2]) {
    const dataTransfer = transfer();
    fireEvent.dragStart(source, { dataTransfer });
    const target = screen.getByRole("region", { name: `Playlist ${id}` });
    fireEvent.dragOver(target, { dataTransfer });
    fireEvent.drop(target, { dataTransfer });
    fireEvent.dragEnd(source);
    await waitFor(() => expect(writes).toHaveLength(id));
  }
  expect(writes).toEqual([{ fileIds: [1, 3], beforeFileId: 4 }, { fileIds: [1, 3], startPosition: 2 }]);
});

it("adds all files below a collapsed folder once, skipping existing members and unrelated files", async () => {
  const parent: Folder = { id: 5, parentId: null, type: "any", name: "Scene" };
  const { targets } = buildSoundLibrary([parent, { ...parent, id: 6, parentId: 5, name: "Nested" }], [
    { ...audioFile(1), folderId: 5 }, { ...audioFile(5), folderId: 5 },
    { ...audioFile(6, { audioType: "sfx" }), folderId: 6 }, { ...audioFile(7), folderId: 8 },
  ]);
  function Tree() {
    const drag = useFolderTreeDragDrop({ targets, selectedItems: [], selectedFileIds: [] });
    return <div draggable onDragStart={event => drag.handleFolderDragStart(event, parent)}>Scene</div>;
  }
  const writes: unknown[] = [];
  server.use(http.post("/api/audio/collections/playlist/1/files/batch", async ({ request }) => {
    writes.push(await request.json());
    return json({ success: true });
  }));
  const { queryClient } = renderWithProviders(<><Tree /><Playlist id={1} /></>);
  queryClient.setQueryData(collectionKeys.collection("playlist", 1), audioCollection(1, "playlist", tracks));
  const dataTransfer = transfer();
  fireEvent.dragStart(screen.getByText("Scene"), { dataTransfer });
  expect(audioFiles.parse(dataTransfer.getData(audioFiles.mime))?.source).toEqual({ kind: "library", folderId: 5 });
  fireEvent.drop(screen.getByRole("region"), { dataTransfer });
  await waitFor(() => expect(writes).toEqual([{ fileIds: [5, 6], startPosition: null }]));
});
