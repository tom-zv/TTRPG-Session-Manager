import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { describe, expect, test } from "vitest";
import type { Dnd5eSource, VocabularyTerm } from "shared/DTO/dnd5eLibrary/types.js";
import { apiError, builtInTermRows, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { LibraryDialog } from "./LibraryDialog.js";

const gm = testUser({ id: 1, isGm: true });

const source = (patch: Partial<Dnd5eSource> & Pick<Dnd5eSource, "code">): Dnd5eSource => ({
  name: patch.code, kind: "homebrew", edition: null, createdAt: "2026-01-01T00:00:00.000Z", recordCount: 0, ...patch,
});

/** An in-memory library that answers the manager's requests like the server does. */
function serveLibrary(options: { sources?: Dnd5eSource[]; usage?: Record<string, number> } = {}) {
  const sources = options.sources ?? [];
  const terms: VocabularyTerm[] = builtInTermRows();
  const usage = options.usage ?? {};
  server.use(
    http.get("/api/dnd5e/sources", () => json({ sources })),
    http.get("/api/dnd5e/vocabulary", () => json({ terms })),
    http.post("/api/dnd5e/vocabulary/:kind/:code", async ({ params, request }) => {
      const body = (await request.json()) as { label: string };
      const term: VocabularyTerm = {
        kind: params.kind as VocabularyTerm["kind"], code: String(params.code), label: body.label, builtIn: false, position: 1000,
      };
      terms.push(term);
      return json({ term }, 201);
    }),
    http.delete("/api/dnd5e/vocabulary/:kind/:code", ({ params }) => {
      const count = usage[String(params.code)];
      if (count) return json({ message: "That code is in use.", count }, 409);
      const index = terms.findIndex(term => term.kind === params.kind && term.code === params.code);
      terms.splice(index, 1);
      return new Response(null, { status: 204 });
    }),
  );
  return { sources, terms };
}

const renderManager = () => renderWithProviders(<LibraryDialog onClose={() => undefined} />, { user: gm });

/** Sources show first; the custom lists are the dialog's other view. */
async function openLists(user: ReturnType<typeof userEvent.setup>) {
  await user.click(within(screen.getByRole("group", { name: "Library view" })).getByRole("button", { name: "Custom lists" }));
}

describe("Sources & lists manager", () => {
  test("a damage type added to a list is shown with its label, and a built-in one cannot be deleted", async () => {
    const user = userEvent.setup();
    serveLibrary();
    renderManager();
    await openLists(user);
    const list = await screen.findByRole("list", { name: "Damage types" });
    expect(within(list).getAllByText("Built-in")).toHaveLength(13);
    expect(within(list).queryByRole("button", { name: /^Delete/ })).not.toBeInTheDocument();

    const form = screen.getByRole("form", { name: "Add to Damage types" });
    await user.type(within(form).getByLabelText("Code"), "sonic");
    await user.type(within(form).getByLabelText("Label"), "Sonic");
    await user.click(within(form).getByRole("button", { name: "Add term" }));

    const sonic = await within(await screen.findByRole("list", { name: "Damage types" })).findByLabelText("Label for sonic");
    expect(sonic).toHaveValue("Sonic");
    expect(screen.getByRole("button", { name: "Delete Sonic" })).toBeVisible();
  });

  test("a delete the server refuses with 409 shows how many records use the term and keeps the row", async () => {
    const user = userEvent.setup();
    const { terms } = serveLibrary({ usage: { dazed: 3 } });
    terms.push({ kind: "condition", code: "dazed", label: "Dazed", builtIn: false, position: 1000 });
    renderManager();
    await openLists(user);
    await user.click(await screen.findByRole("button", { name: "Conditions" }));
    await user.click(await screen.findByRole("button", { name: "Delete Dazed" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("used by 3 records");
    expect(screen.getByLabelText("Label for dazed")).toBeVisible();
  });

  test("another error from the server is shown as its message", async () => {
    const user = userEvent.setup();
    const { terms } = serveLibrary();
    terms.push({ kind: "condition", code: "dazed", label: "Dazed", builtIn: false, position: 1000 });
    server.use(http.delete("/api/dnd5e/vocabulary/:kind/:code", () => apiError(403, "GM only.")));
    renderManager();
    await openLists(user);
    await user.click(await screen.findByRole("button", { name: "Conditions" }));
    await user.click(await screen.findByRole("button", { name: "Delete Dazed" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("GM only.");
  });

  test("the label Save appears only once a term's label changes", async () => {
    const user = userEvent.setup();
    serveLibrary();
    renderManager();
    await openLists(user);
    const list = await screen.findByRole("list", { name: "Damage types" });
    expect(within(list).queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
    await user.type(within(list).getByLabelText("Label for acid"), " burns");
    expect(within(list).getByRole("button", { name: "Save" })).toBeEnabled();
  });

  test("New source opens a form that adds the source and opens its editor", async () => {
    const user = userEvent.setup();
    const { sources } = serveLibrary();
    server.use(http.post("/api/dnd5e/sources", async ({ request }) => {
      const body = (await request.json()) as { code: string; name: string };
      const created = source({ code: body.code, name: body.name });
      sources.push(created);
      return json({ source: created }, 201);
    }));
    renderManager();
    await user.click(await screen.findByRole("button", { name: "New source" }));
    const form = screen.getByRole("form", { name: "Add a source" });
    expect(within(form).getByLabelText("Code")).toHaveFocus();
    await user.keyboard("MYBOOK");
    await user.click(within(form).getByRole("button", { name: "Add source" }));
    expect(await screen.findByRole("form", { name: "Edit MYBOOK" })).toBeVisible();
    expect(screen.queryByRole("form", { name: "Add a source" })).not.toBeInTheDocument();
  });

  test("sources list their record counts, and an official source can be renamed but not deleted", async () => {
    const user = userEvent.setup();
    serveLibrary({
      sources: [
        source({ code: "MYBOOK", name: "My Book", recordCount: 4 }),
        source({ code: "XPHB", name: "Player's Handbook (2024)", kind: "official", edition: "2024", recordCount: 600 }),
      ],
    });
    renderManager();
    const list = await screen.findByRole("list", { name: "Sources" });
    expect(within(list).getByText("4 records")).toBeVisible();
    expect(within(list).getByText("600 records")).toBeVisible();

    await user.click(within(list).getByRole("button", { name: /Player's Handbook/ }));
    const editor = await screen.findByRole("form", { name: /^Edit Player/ });
    expect(within(editor).queryByRole("button", { name: "Delete" })).not.toBeInTheDocument();
    expect(within(editor).getByLabelText("Code")).toBeDisabled();

    await user.click(within(list).getByRole("button", { name: /My Book/ }));
    await waitFor(() => expect(screen.getByRole("form", { name: "Edit My Book" })).toBeVisible());
    expect(within(screen.getByRole("form", { name: "Edit My Book" })).getByRole("button", { name: "Delete" })).toBeVisible();
  });
});
