import { redo, undo } from "@codemirror/commands";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, describe, expect, test } from "vitest";
import type { NoteDTO, NoteTreeDTO } from "shared/DTO/notes/types.js";
import { formatActionMarker } from "shared/domain/notes/actionMarker.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { composeNoteText, editorOf, noteText, selectNoteText } from "src/test/noteText.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { RouterProbe } from "src/test/routerProbe.js";
import { Notes } from "./Notes.js";

// These cases are about drafts that wait for the GM. Autosave has its own in Autosave.test.tsx.
beforeEach(() => localStorage.setItem("ttrpg:notes:autosave", "off"));

const noteDto = (path: string, content: string, hash = "hash-1"): NoteDTO => ({ path, content, hash });

function renderNotes(route = "/notes") {
  installLayoutApis();
  installMatchMedia(1280);
  return renderWithProviders(
    <>
      <Notes />
      <RouterProbe />
    </>,
    { route, user: testUser({ isGm: true }) },
  );
}

describe("New note with templates", () => {
  test("hides the Template choice when the vault has no template notes", async () => {
    const user = userEvent.setup();
    const tree: NoteTreeDTO = {
      configured: true,
      vaultId: "vault-1",
      notes: [{ path: "Overview.md" }, { path: "Templates.md" }],
      assets: [],
      truncated: false,
    };
    server.use(
      http.get("/api/notes/tree", () => json(tree)),
      http.get("/api/notes/operations", () => json({ operation: null })),
    );

    renderNotes();
    const newNoteButton = await screen.findByRole("button", { name: "New note…" });
    await user.click(newNoteButton);

    const form = screen.getByRole("form", { name: "New note" });
    expect(within(form).queryByLabelText("Template")).toBeNull();
  });

  test("creates an empty file on disk and opens the filled template as an unsaved draft with one undo step, surviving tab switch and reload", async () => {
    const user = userEvent.setup();
    const notesOnDisk = new Map<string, NoteDTO>([
      ["Overview.md", noteDto("Overview.md", "Overview text", "h-overview")],
      ["Templates/Session.md", noteDto("Templates/Session.md", "# {{title}}\nUnknown: {{custom}}\n", "h-tpl")],
      ["Campaign/templates/Sub/NPC.md", noteDto("Campaign/templates/Sub/NPC.md", "NPC: {{title}}", "h-npc")],
    ]);
    const createBodies: unknown[] = [];

    server.use(
      http.get("/api/notes/tree", () =>
        json<NoteTreeDTO>({
          configured: true,
          vaultId: "vault-1",
          notes: [...notesOnDisk.keys()].map(path => ({ path })),
          assets: [],
          truncated: false,
        }),
      ),
      http.get("/api/notes/operations", () => json({ operation: null })),
      http.get("/api/notes/note", ({ request }) => {
        const path = new URL(request.url).searchParams.get("path")!;
        const found = notesOnDisk.get(path);
        return found ? json(found) : apiError(404, "Not found");
      }),
      http.post("/api/notes/note", async ({ request }) => {
        const body = (await request.json()) as { path: string; vaultId: string };
        createBodies.push(body);
        const created = noteDto(body.path, "", "h-empty");
        notesOnDisk.set(body.path, created);
        return json(created, 201);
      }),
    );

    const firstMount = renderNotes();
    const newNoteButton = await screen.findByRole("button", { name: "New note…" });
    await user.click(newNoteButton);

    const form = screen.getByRole("form", { name: "New note" });
    const templateSelect = within(form).getByLabelText("Template") as HTMLSelectElement;
    expect(templateSelect.value).toBe("");
    const optionTexts = Array.from(templateSelect.options).map(o => o.textContent);
    expect(optionTexts).toEqual([
      "None",
      "NPC (Campaign/templates/Sub)",
      "Session (Templates)",
    ]);

    await user.selectOptions(templateSelect, "Templates/Session.md");
    await user.type(within(form).getByLabelText("Name"), "Session 12");
    await user.click(within(form).getByRole("button", { name: "Create" }));

    const textbox = await screen.findByRole("textbox", { name: "Note text" });
    await waitFor(() => {
      expect(noteText(textbox)).toBe("# Session 12\nUnknown: {{custom}}\n");
    });

    // Created file on disk is empty, and the editor marks the filled text as unsaved.
    expect(createBodies).toEqual([{ path: "Session 12.md", vaultId: "vault-1" }]);
    expect(notesOnDisk.get("Session 12.md")?.content).toBe("");
    expect(screen.getByText("Unsaved changes")).toBeInTheDocument();

    // Opening New note again resets Template back to None.
    await user.click(screen.getByRole("button", { name: "New note…" }));
    expect((within(screen.getByRole("form", { name: "New note" })).getByLabelText("Template") as HTMLSelectElement).value).toBe("");
    await user.click(within(screen.getByRole("form", { name: "New note" })).getByRole("button", { name: "Cancel" }));

    // One undo step clears the filled template back to empty; redo restores it.
    act(() => {
      undo(editorOf(textbox));
    });
    expect(noteText(textbox)).toBe("");
    act(() => {
      redo(editorOf(textbox));
    });
    expect(noteText(textbox)).toBe("# Session 12\nUnknown: {{custom}}\n");

    // Survives a tab switch (open Overview in a new tab, then switch back to Session 12).
    await user.click(screen.getByRole("button", { name: "New tab" }));
    await user.click(screen.getByRole("button", { name: "Overview" }));
    await screen.findByText("Overview text");

    await user.click(screen.getByRole("tab", { name: /Session 12/ }));
    const restoredBox = await screen.findByRole("textbox", { name: "Note text" });
    expect(noteText(restoredBox)).toBe("# Session 12\nUnknown: {{custom}}\n");

    // Flush recovery on pagehide, unmount (simulating reload), and verify draft recovery offers it.
    fireEvent(window, new Event("pagehide"));
    firstMount.unmount();

    renderNotes();
    const recovery = await screen.findByRole("region", { name: "Recoverable drafts" });
    expect(within(recovery).getByText("Session 12")).toBeInTheDocument();
    await user.click(within(recovery).getByRole("button", { name: "Restore" }));

    const afterReloadBox = await screen.findByRole("textbox", { name: "Note text" });
    await waitFor(() => {
      expect(noteText(afterReloadBox)).toBe("# Session 12\nUnknown: {{custom}}\n");
    });
  });

  test("creates no note and reports why when reading the template fails", async () => {
    const user = userEvent.setup();
    let createCalled = false;
    server.use(
      http.get("/api/notes/tree", () =>
        json<NoteTreeDTO>({
          configured: true,
          vaultId: "vault-1",
          notes: [{ path: "Templates/Broken.md" }],
          assets: [],
          truncated: false,
        }),
      ),
      http.get("/api/notes/operations", () => json({ operation: null })),
      http.get("/api/notes/note", () => apiError(500, "Disk read failed")),
      http.post("/api/notes/note", () => {
        createCalled = true;
        return json(noteDto("New.md", ""), 201);
      }),
    );

    renderNotes();
    await user.click(await screen.findByRole("button", { name: "New note…" }));
    const form = screen.getByRole("form", { name: "New note" });
    await user.selectOptions(within(form).getByLabelText("Template"), "Templates/Broken.md");
    await user.type(within(form).getByLabelText("Name"), "Session 13");
    await user.click(within(form).getByRole("button", { name: "Create" }));

    expect(await within(form).findByRole("alert")).toHaveTextContent(/Disk read failed/);
    expect(createCalled).toBe(false);
    expect(within(form).getByLabelText("Name")).toHaveValue("Session 13");
  });

  test("leaves everything unchanged and keeps the form open when the note already exists", async () => {
    const user = userEvent.setup();
    server.use(
      http.get("/api/notes/tree", () =>
        json<NoteTreeDTO>({
          configured: true,
          vaultId: "vault-1",
          notes: [{ path: "Session 12.md" }, { path: "Templates/Session.md" }],
          assets: [],
          truncated: false,
        }),
      ),
      http.get("/api/notes/operations", () => json({ operation: null })),
      http.get("/api/notes/note", () => json(noteDto("Templates/Session.md", "# {{title}}"))),
      http.post("/api/notes/note", () => apiError(409, "A note with that name already exists")),
    );

    renderNotes();
    await user.click(await screen.findByRole("button", { name: "New note…" }));
    const form = screen.getByRole("form", { name: "New note" });
    await user.selectOptions(within(form).getByLabelText("Template"), "Templates/Session.md");
    await user.type(within(form).getByLabelText("Name"), "Session 12");
    await user.click(within(form).getByRole("button", { name: "Create" }));

    expect(await within(form).findByRole("alert")).toHaveTextContent(/already exists/i);
    expect(within(form).getByLabelText("Name")).toHaveValue("Session 12");
    expect(screen.queryByRole("textbox", { name: "Note text" })).toBeNull();
  });
});

describe("Insert template dialog in NoteEditor", () => {
  test("filters templates, previews filled text with inert actions and warnings, strips frontmatter in non-empty note, inserts over selection as one undo step preserving BOM and line endings", async () => {
    const user = userEvent.setup();
    const initialSource = "\uFEFFIntro\r\nReplaceMe\nOutro\r\n";
    const actionMarker = formatActionMarker({ label: "Play Tavern", effects: [{ type: "sfx", id: 1 }] });
    const templateContent = [
      "---",
      "tags: [session]",
      "---",
      "## {{title}}",
      "![Map](../assets/map.png)",
      "![Local](./local.png)",
      actionMarker,
    ].join("\n");
    let savedContent: string | null = null;

    server.use(
      http.get("/api/notes/tree", () =>
        json<NoteTreeDTO>({
          configured: true,
          vaultId: "vault-1",
          notes: [
            { path: "Session 12.md" },
            { path: "Templates/Session.md" },
            { path: "Templates/NPC.md" },
          ],
          assets: ["assets/map.png", "Templates/local.png"],
          truncated: false,
        }),
      ),
      http.get("/api/notes/operations", () => json({ operation: null })),
      http.get("/api/notes/note", ({ request }) => {
        const path = new URL(request.url).searchParams.get("path")!;
        if (path === "Session 12.md") return json(noteDto(path, initialSource, "h-1"));
        if (path === "Templates/Session.md") return json(noteDto(path, templateContent, "h-t1"));
        if (path === "Templates/NPC.md") return json(noteDto(path, "NPC: {{title}}", "h-t2"));
        return apiError(404, "Not found");
      }),
      http.put("/api/notes/note", async ({ request }) => {
        const path = new URL(request.url).searchParams.get("path")!;
        const content = new TextDecoder("utf-8", { ignoreBOM: true }).decode(await request.arrayBuffer());
        savedContent = content;
        return json(noteDto(path, content, "h-2"));
      }),
    );

    renderNotes("/notes?note=Session+12.md");
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    const textbox = await screen.findByRole("textbox", { name: "Note text" });

    // Select "ReplaceMe" in the editor (shown text has no BOM and \n breaks).
    const shown = noteText(textbox);
    const selStart = shown.indexOf("ReplaceMe");
    selectNoteText(textbox, selStart, selStart + "ReplaceMe".length);

    await user.click(screen.getByRole("button", { name: "Insert" }));
    await user.click(screen.getByRole("button", { name: "Insert template" }));
    const dialog = await screen.findByRole("dialog", { name: "Insert template" });

    // Filter down to Session template.
    await user.type(within(dialog).getByLabelText("Filter templates"), "Sess");
    expect(within(dialog).queryByRole("button", { name: /^NPC/ })).toBeNull();

    // Preview renders filled title, inert action, frontmatter-stripped notice, and broken relative link warning.
    expect(await within(dialog).findByRole("heading", { name: "Session 12" })).toBeInTheDocument();
    expect(within(dialog).getByText(/properties block will be left out/i)).toBeInTheDocument();
    expect(within(dialog).getByText(/Relative Markdown paths may not work/i)).toBeInTheDocument();
    expect(within(dialog).getByText(/\.\.\/assets\/map\.png, \.\/local\.png/)).toBeInTheDocument();
    // Action in preview is inert (not a runnable button).
    expect(within(dialog).queryByRole("button", { name: /Play Tavern/i })).toBeNull();
    expect(within(dialog).getByText("Play Tavern")).toBeInTheDocument();

    // Insert replaces selection in one undo step, leaves frontmatter out, keeps relative paths as written.
    await user.click(within(dialog).getByRole("button", { name: "Insert" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Insert template" })).toBeNull());

    const expectedBody = [
      "## Session 12",
      "![Map](../assets/map.png)",
      "![Local](./local.png)",
      actionMarker,
    ].join("\n");
    expect(noteText(textbox)).toBe(`Intro\n${expectedBody}\nOutro\n`);

    // Save and verify raw bytes: BOM and untouched mixed line breaks stay, inserted breaks follow note EOL (\r\n).
    await user.keyboard("{Control>}s{/Control}");
    await waitFor(() => expect(savedContent).not.toBeNull());
    expect(savedContent).toBe(
      `\uFEFFIntro\r\n${expectedBody.replace(/\n/g, "\r\n")}\nOutro\r\n`,
    );

    // One undo step reverts the whole template insertion and restores ReplaceMe.
    act(() => {
      undo(editorOf(textbox));
    });
    expect(noteText(textbox)).toBe("Intro\nReplaceMe\nOutro\n");
  });

  test("keeps template frontmatter when inserting into an empty note", async () => {
    const user = userEvent.setup();
    const templateContent = "---\ntags: [session]\n---\n# {{title}}\n";

    server.use(
      http.get("/api/notes/tree", () =>
        json<NoteTreeDTO>({
          configured: true,
          vaultId: "vault-1",
          notes: [{ path: "Blank.md" }, { path: "Templates/Session.md" }],
          assets: [],
          truncated: false,
        }),
      ),
      http.get("/api/notes/operations", () => json({ operation: null })),
      http.get("/api/notes/note", ({ request }) => {
        const path = new URL(request.url).searchParams.get("path")!;
        if (path === "Blank.md") return json(noteDto(path, "", "h-empty"));
        if (path === "Templates/Session.md") return json(noteDto(path, templateContent, "h-tpl"));
        return apiError(404, "Not found");
      }),
    );

    renderNotes("/notes?note=Blank.md");
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    const textbox = await screen.findByRole("textbox", { name: "Note text" });

    await user.click(screen.getByRole("button", { name: "Insert" }));
    await user.click(screen.getByRole("button", { name: "Insert template" }));
    const dialog = await screen.findByRole("dialog", { name: "Insert template" });
    expect(await within(dialog).findByRole("heading", { name: "Blank" })).toBeInTheDocument();
    expect(within(dialog).queryByText(/properties block will be left out/i)).toBeNull();

    await user.click(within(dialog).getByRole("button", { name: "Insert" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Insert template" })).toBeNull());
    expect(noteText(textbox)).toBe("---\ntags: [session]\n---\n# Blank\n");
  });

  test("disables Insert template while composing", async () => {
    const user = userEvent.setup();
    server.use(
      http.get("/api/notes/tree", () =>
        json<NoteTreeDTO>({
          configured: true,
          vaultId: "vault-1",
          notes: [{ path: "Draft.md" }, { path: "Templates/Session.md" }],
          assets: [],
          truncated: false,
        }),
      ),
      http.get("/api/notes/operations", () => json({ operation: null })),
      http.get("/api/notes/note", ({ request }) => {
        const path = new URL(request.url).searchParams.get("path")!;
        return json(noteDto(path, "Hello", "h-1"));
      }),
    );

    renderNotes("/notes?note=Draft.md");
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    const textbox = await screen.findByRole("textbox", { name: "Note text" });

    await user.click(screen.getByRole("button", { name: "Insert" }));
    const templateButton = screen.getByRole("button", { name: "Insert template" });
    expect(templateButton).not.toHaveAttribute("aria-disabled");

    composeNoteText(textbox, "a");
    await waitFor(() => expect(templateButton).toHaveAttribute("aria-disabled", "true"));
  });
});

describe("Session fields of a template", () => {
  const template = "Templates/Session.md";
  const content = "{{party}} in {{campaign}}, after {{last session}}\n";
  const party = [{ entityId: 4, name: "Mira", controllers: [] }, { entityId: 2, name: "Tor", controllers: [] }];

  function openVault(answerParty: () => Response) {
    const files = new Map([[template, content], ["Session 11.md", "Eleven"]]);
    const created: string[] = [];
    server.use(
      http.get("/api/notes/tree", () => json<NoteTreeDTO>({
        configured: true, vaultId: "vault-1", notes: [...files.keys()].map(path => ({ path })), assets: [], truncated: false,
      })),
      http.get("/api/notes/operations", () => json({ operation: null })),
      http.get("/api/notes/note", ({ request }) => {
        const path = new URL(request.url).searchParams.get("path")!;
        return files.has(path) ? json(noteDto(path, files.get(path)!)) : apiError(404, "Note not found");
      }),
      http.post("/api/notes/note", async ({ request }) => {
        const { path } = await request.json() as { path: string };
        created.push(path);
        files.set(path, "");
        return json(noteDto(path, ""), 201);
      }),
      http.get("/api/campaigns/:id/party", answerParty),
    );
    installLayoutApis();
    installMatchMedia(1280);
    renderWithProviders(<><Notes /><RouterProbe /></>, {
      route: "/notes", user: testUser({ isGm: true }), campaigns: [testCampaign({ name: "Ashes" })],
    });
    return created;
  }

  test("A new note is filled with the party, the campaign and a link to the session before", async () => {
    const user = userEvent.setup();
    openVault(() => json({ party }));
    await user.click(await screen.findByRole("button", { name: "New note…" }));
    const form = screen.getByRole("form", { name: "New note" });
    await user.type(within(form).getByLabelText("Name"), "Session 12");
    await user.selectOptions(within(form).getByLabelText("Template"), template);
    // Pressed before the party is read.
    await user.click(within(form).getByRole("button", { name: "Create" }));
    const textbox = await screen.findByRole("textbox", { name: "Note text" });
    expect(noteText(textbox)).toBe("Mira, Tor in Ashes, after [[Session 11]]\n");
  });

  test("A party that cannot be read is named before the note is created, and trying again fills it", async () => {
    const user = userEvent.setup();
    let isDown = true;
    const created = openVault(() => (isDown ? apiError(503, "Down") : json({ party })));
    await user.click(await screen.findByRole("button", { name: "New note…" }));
    const form = screen.getByRole("form", { name: "New note" });
    await user.type(within(form).getByLabelText("Name"), "Session 12");
    await user.selectOptions(within(form).getByLabelText("Template"), template);
    expect(await within(form).findByText(/could not be loaded/)).toHaveTextContent("{{party}}");
    expect(created).toEqual([]);
    isDown = false;
    await user.click(within(form).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(within(form).queryByText(/could not be loaded/)).toBeNull());
    await waitFor(() => expect(within(form).getByRole("button", { name: "Create" })).toBeEnabled());
    await user.click(within(form).getByRole("button", { name: "Create" }));
    expect(noteText(await screen.findByRole("textbox", { name: "Note text" }))).toContain("Mira, Tor in Ashes");
  });

  test("The dialog inserts a template with the field whose request failed left as written", async () => {
    const user = userEvent.setup();
    openVault(() => apiError(503, "Down"));
    await user.click(await screen.findByRole("button", { name: "Session 11" }));
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    const textbox = await screen.findByRole("textbox", { name: "Note text" });
    selectNoteText(textbox, 0, noteText(textbox).length);
    await user.click(screen.getByRole("button", { name: "Insert" }));
    await user.click(screen.getByRole("button", { name: "Insert template" }));
    const dialog = await screen.findByRole("dialog", { name: "Insert template" });
    expect(await within(dialog).findByText(/could not be loaded/)).toHaveTextContent("{{party}}");
    expect(within(dialog).getByText(/no earlier note/)).toHaveTextContent("{{last session}}");
    await user.click(within(dialog).getByRole("button", { name: "Insert" }));
    expect(noteText(textbox)).toBe("{{party}} in Ashes, after {{last session}}\n");
  });
});

test("A multiline template in a split pane stays in the selected cell and undoes in one step", async () => {
  const source = "| Name | Ally |\n| --- | --- |\n| Mira | Tor |\n| Ren | Kai |";
  const files = new Map([["Party.md", source], ["Templates/Names.md", "Ash|Oak\nElm\\|Fir"]]);
  server.use(
    http.get("/api/notes/tree", () => json<NoteTreeDTO>({
      configured: true, vaultId: "vault-1", notes: [...files.keys()].map(path => ({ path })), assets: [], truncated: false,
    })),
    http.get("/api/notes/operations", () => json({ operation: null })),
    http.get("/api/notes/note", ({ request }) => {
      const path = new URL(request.url).searchParams.get("path")!;
      return json(noteDto(path, files.get(path)!));
    }),
  );
  renderNotes("/notes?note=Party.md");
  fireEvent.click(await screen.findByRole("button", { name: "Split pane right" }));
  const pane = within(screen.getByRole("region", { name: "Pane 1" }));
  fireEvent.click(await pane.findByRole("button", { name: "Edit" }));
  const field = await pane.findByRole("textbox", { name: "Note text" });
  const start = source.indexOf("Mira");
  selectNoteText(field, start, source.indexOf("Tor") + 3);
  fireEvent.click(pane.getByRole("button", { name: "Insert" }));
  const command = screen.getByRole("button", { name: "Insert template" });
  expect(command).toHaveAttribute("aria-disabled", "true");
  expect(command).toHaveTextContent(/table/i);
  selectNoteText(field, start, start + 4);
  expect(command).not.toHaveAttribute("aria-disabled");
  fireEvent.click(command);
  const dialog = within(await screen.findByRole("dialog", { name: "Insert template" }));
  await waitFor(() => expect(dialog.getByRole("button", { name: "Insert" })).toBeEnabled());
  fireEvent.click(dialog.getByRole("button", { name: "Insert" }));
  const written = "Ash\\|Oak<br>Elm\\|Fir";
  expect(noteText(field)).toBe(source.replace("Mira", written));
  expect(editorOf(field).state.selection.main.head).toBe(start + written.length);
  act(() => { undo(editorOf(field)); });
  expect(noteText(field)).toBe(source);
});
