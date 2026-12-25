import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { expect, it, vi } from "vitest";
import { audioCollection, audioFile } from "src/test/audio.js";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { AudioProvider } from "../../services/AudioService/index.js";
import { CollectionItemsDisplay } from "./CollectionItemsDisplay.js";

vi.mock("howler", async () => (await import("src/test/fakes/howler.js")).howlerModule);

it("deletes the selected tracks of a playlist from the library on Ctrl-click of Remove", async () => {
  installLayoutApis();
  const user = userEvent.setup();
  const track = (id: number, name: string) => audioFile(id, { name });
  let playlist = audioCollection(1, "playlist", [track(11, "Tavern"), track(12, "March"), track(13, "Dirge")]);
  const deleted: unknown[] = [];
  server.use(
    http.get("/api/audio/collections/playlist/1", () => json(playlist)),
    http.delete("/api/audio/files", async ({ request }) => {
      deleted.push(await request.json());
      playlist = audioCollection(1, "playlist", [track(13, "Dirge")]);
      return json({ success: true });
    }),
  );
  renderWithProviders(
    <AudioProvider><CollectionItemsDisplay collectionType="playlist" collectionId={1} showActions /></AudioProvider>,
    { user: testUser() },
  );
  fireEvent.click(await screen.findByText("Tavern"), { ctrlKey: true });
  fireEvent.click(screen.getByText("March"), { ctrlKey: true });
  await user.click(screen.getByRole("button", { name: "Actions for March" }));
  await user.keyboard("{Control>}");
  await user.click(screen.getByRole("menuitem", { name: "Remove 2 selected" }));
  await user.keyboard("{/Control}");

  const dialog = await screen.findByRole("dialog", { name: "Delete files" });
  expect(dialog).toHaveTextContent("Delete 2 files from the library and from disk?");
  await user.click(within(dialog).getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(screen.queryByText("March")).toBeNull());
  expect(screen.getByText("Dirge")).toBeVisible();
  expect(deleted).toEqual([{ fileIds: [11, 12] }]);
});
