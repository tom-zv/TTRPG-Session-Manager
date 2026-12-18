import { fireEvent, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, expect, test } from "vitest";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders } from "src/test/render.js";
import { EncounterNotes } from "./EncounterNotes.js";

const scope = { userId: 1, campaignId: 2, encounterId: 3 };
const url = "/api/dnd5e/encounters/library/notes/:id";
const button = (name: string) => screen.findByRole("button", { name });

afterEach(() => sessionStorage.clear());

test("a stale draft survives a reread and requires deliberate replacement before a revisioned clear", async () => {
  const user = userEvent.setup();
  let saved = { revision: 0, text: "" };
  const writes: unknown[] = [];
  server.use(
    http.get(url, ({ request }) => {
      expect(new URL(request.url).search).toBe("?campaignId=2");
      return json(saved);
    }),
    http.put(url, async ({ request }) => {
      expect(new URL(request.url).search).toBe("?campaignId=2");
      writes.push(await request.json());
      if (writes.length === 1) {
        saved = { revision: 1, text: "Other GM" };
        return apiError(409, "Notes changed.");
      }
      if (writes.length === 2) return apiError(500, "Replacement failed.");
      saved = { revision: saved.revision + 1, text: writes.length === 3 ? "Ambush" : "" };
      return json(saved);
    }),
  );
  renderWithProviders(<EncounterNotes {...scope} />);
  const field = await screen.findByRole("textbox");
  expect(writes).toEqual([]);
  fireEvent.change(field, { target: { value: "A" } });
  expect(field).toHaveValue("A");
  await user.type(field, "mbush");
  await user.click(await button("Save notes"));
  expect(await screen.findByText("Other GM")).toBeVisible();
  expect(field).toHaveValue("Ambush");
  expect(writes).toEqual([{ revision: 0, text: "Ambush" }]);
  await user.click(await button("Replace saved notes"));
  expect(await screen.findByText(/Replacement failed/)).toHaveAttribute("role", "alert");
  expect(field).toHaveValue("Ambush");
  await user.click(await button("Replace saved notes"));
  await screen.findByText("Notes saved");
  await user.clear(field);
  await user.click(await button("Save notes"));
  await screen.findByText("Notes saved");
  expect(writes.slice(1)).toEqual([
    { revision: 1, text: "Ambush" }, { revision: 1, text: "Ambush" }, { revision: 2, text: "" },
  ]);
  expect(field).toHaveValue("");
});

test("a draft survives leaving the board and reload only for its GM, campaign and encounter", async () => {
  server.use(http.get(url, () => json({ revision: 1, text: "Saved" })));
  const user = userEvent.setup();
  const first = renderWithProviders(<EncounterNotes {...scope} />);
  await user.type(await screen.findByRole("textbox"), " secret");
  first.unmount();
  for (const change of [{ userId: 2 }, { campaignId: 3 }, { encounterId: 4 }]) {
    const next = renderWithProviders(<EncounterNotes {...scope} {...change} />);
    expect(await screen.findByRole("textbox")).toHaveValue("Saved");
    next.unmount();
  }
  renderWithProviders(<EncounterNotes {...scope} />);
  expect(await screen.findByRole("textbox")).toHaveValue("Saved secret");
  await user.click(await button("Discard draft"));
  expect(screen.getByRole("textbox")).toHaveValue("Saved");
});

test("saving a restored draft without typing retires it through reread and reload", async () => {
  const user = userEvent.setup();
  let saved = { revision: 0, text: "" };
  server.use(
    http.get(url, () => json(saved)),
    http.put(url, async ({ request }) => {
      expect(await request.json()).toEqual({ revision: 0, text: "Ambush" });
      saved = { revision: 1, text: "Ambush" };
      return json(saved);
    }),
  );
  const first = renderWithProviders(<EncounterNotes {...scope} />);
  await user.type(await screen.findByRole("textbox"), "Ambush");
  first.unmount();
  const restored = renderWithProviders(<EncounterNotes {...scope} />);
  expect(await screen.findByRole("textbox")).toHaveValue("Ambush");
  await user.click(await button("Save notes"));
  await screen.findByText("Notes saved");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByText("Discard draft")).toBeNull();
  restored.unmount();
  saved = { revision: 2, text: "Later edit" };
  renderWithProviders(<EncounterNotes {...scope} />);
  expect(await screen.findByRole("textbox")).toHaveValue("Later edit");
});

async function remountDuringSave() {
  const user = userEvent.setup();
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let saved = { revision: 0, text: "" };
  server.use(
    http.get(url, () => json(saved)),
    http.put(url, async () => {
      started.resolve();
      await release.promise;
      saved = { revision: 1, text: "Ambush" };
      return json(saved);
    }),
  );
  const editor = <EncounterNotes {...scope} />;
  const view = renderWithProviders(editor);
  await user.type(await screen.findByRole("textbox"), "Ambush");
  await user.click(await button("Save notes"));
  await started.promise;
  view.rerender(<></>);
  view.rerender(editor);
  const field = await screen.findByRole("textbox");
  expect(field).toHaveValue("Ambush");
  return { user, view, field, release: release.resolve };
}

test("a pending save clears the unchanged draft in a remounted tab", async () => {
  const { release, field } = await remountDuringSave();
  release();
  await waitFor(() => expect(screen.queryByText("Discard draft")).toBeNull());
  expect(screen.queryByRole("alert")).toBeNull();
  expect(field).toHaveValue("Ambush");
});

test("a newer edit in a remounted tab survives the pending save and reload", async () => {
  const { user, view, field, release } = await remountDuringSave();
  await user.type(field, " tonight");
  release();
  await button("Replace saved notes");
  expect(field).toHaveValue("Ambush tonight");
  view.unmount();
  renderWithProviders(<EncounterNotes {...scope} />);
  expect(await screen.findByRole("textbox")).toHaveValue("Ambush tonight");
  await user.click(await button("Discard draft"));
  expect(screen.getByRole("textbox")).toHaveValue("Ambush");
});
