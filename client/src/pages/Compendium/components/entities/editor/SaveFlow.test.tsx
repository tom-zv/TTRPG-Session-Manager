import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import { PASSIVE_PERCEPTION_SAVES } from "shared/domain/encounters/dnd5e/passivePerceptionSaves.testSupport.js";
import type { CreateEntityRequest, UpdateEntityBody } from "shared/domain/encounters/dnd5e/entityValidation.js";
import { installLayoutApis, installMatchMedia, setViewportWidth } from "src/test/fakes/matchMedia.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign } from "src/test/render.js";
import { RouterProbe, currentUrl, go } from "src/test/routerProbe.js";
import { Compendium } from "../../Compendium.js";
import { template, toSummary, gmUser } from "../testSupport.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);

const goblin = template(14, "Goblin", {
  cr: "1/4", creatureType: "humanoid", size: "small", hp: 7,
  actions: [{ name: "Scimitar", description: "Melee attack.", actionType: "action" }],
});
const mara = template(13, "Mara", { role: "npc", cr: "2", settings: { combat: { deathSaves: true } } });
// An imported monster, as the importer stores it.
const owlbear = template(15, "Owlbear", {
  cr: "3", source: "MM", page: 249, imported: true, creatureType: "monstrosity", size: "large", hp: 59,
  actions: [{ name: "Beak", description: "Melee attack.", actionType: "action" }],
});
// Stored before the write contract limited entry names to 255 characters.
const legacy = template(16, "Ogre", { traits: [{ name: "x".repeat(260), description: "Old text." }] });

const gm = gmUser();

type Requests = {
  posts: CreateEntityRequest[];
  /** Per POST: the template whose duplicate endpoint took it (a "Duplicate" draft), or null for a plain create. */
  derivedFrom: Array<number | null>;
  puts: Array<{ id: number; body: UpdateEntityBody }>;
  patches: Array<{ id: number; body: unknown }>;
  inventoryPuts: number;
  /** Character sheet reads (entity id and query), which these tests never open a sheet for. */
  sheetReads: string[];
};

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>(done => {
    resolve = done;
  });
  return { promise, resolve };
};

// The entity endpoints over an in-memory catalog. POST stores a homebrew template under the next
// ID; `rejectPut` and `rejectPost` answer with a 400 carrying the write contract's issues.
function serveCatalog(
  initial: DnD5eEntityDetails[],
  options: {
    rejectPut?: { path: string; message: string }[];
    rejectPost?: { path: string; message: string }[];
    holdPost?: Promise<void>;
    patchFailures?: number;
    /** What the server works out itself in each PUT's answer, in order. */
    putAnswers?: Partial<DnD5eEntityDetails>[];
  } = {},
) {
  const store = new Map(initial.map(entity => [entity.templateId, entity]));
  let nextId = 101;
  let patchAttempts = 0;
  const requests: Requests = { posts: [], derivedFrom: [], puts: [], patches: [], inventoryPuts: 0, sheetReads: [] };
  // POST /entities, and a "Duplicate" draft's full input at /entities/:id/duplicate (DuplicateEntityRequest).
  const create = async ({ request, params }: { request: Request; params: { id?: string | readonly string[] } }) => {
    const { data } = (await request.json()) as { data: CreateEntityRequest };
    const derivedFromId = typeof params.id === "string" ? Number(params.id) : null;
    requests.posts.push(data);
    requests.derivedFrom.push(derivedFromId);
    await options.holdPost;
    if (options.rejectPost) return json({ message: "Invalid entity data.", details: options.rejectPost }, 400);
    const entity: DnD5eEntityDetails = {
      ...data, templateId: nextId++, createdAt: "2026-02-01T00:00:00.000Z", source: "homebrew", imported: false, locallyEdited: false,
      ...(derivedFromId !== null ? { derivedFromId } : {}),
    };
    store.set(entity.templateId, entity);
    return json({ insertId: entity.templateId, entity, summary: toSummary(entity) }, 201);
  };
  server.use(
    http.get("/api/dnd5e/spells", () => json({ spells: [] })),
    http.get("/api/dnd5e/entities/summary", () => json({ entities: [...store.values()].map(toSummary) })),
    http.post("/api/dnd5e/entities/batch", async ({ request }) => {
      const { entityIds } = (await request.json()) as { entityIds: number[] };
      return json({ entities: entityIds.flatMap(id => store.get(id) ?? []) });
    }),
    http.post("/api/dnd5e/entities", create),
    http.post("/api/dnd5e/entities/:id/duplicate", create),
    http.put("/api/dnd5e/entities/:id", async ({ params, request }) => {
      const id = Number(params.id);
      const body = (await request.json()) as UpdateEntityBody;
      requests.puts.push({ id, body });
      if (options.rejectPut) return json({ message: "Invalid entity data.", details: options.rejectPut }, 400);
      const stored = store.get(id)!;
      const entity: DnD5eEntityDetails = { ...stored, ...body.data, templateId: id, locallyEdited: stored.imported, ...options.putAnswers?.[requests.puts.length - 1] } as DnD5eEntityDetails;
      store.set(id, entity);
      return json({ entity });
    }),
    http.patch("/api/dnd5e/entities/:id/settings", async ({ params, request }) => {
      const id = Number(params.id);
      const body: unknown = await request.json();
      requests.patches.push({ id, body });
      patchAttempts += 1;
      if (patchAttempts <= (options.patchFailures ?? 0)) return apiError(503, "Settings unavailable");
      return json({ settings: store.get(id)?.settings ?? {} });
    }),
    // A character's sheet is out of scope here: the stat-block save is what these tests read. It answers as missing.
    http.get("/api/dnd5e/entities/:id/pc-sheet", ({ params, request }) => {
      requests.sheetReads.push(`${String(params.id)}${new URL(request.url).search}`);
      return apiError(404, "Character not found");
    }),
    http.put("/api/dnd5e/entities/:id/inventory", () => {
      requests.inventoryPuts += 1;
      return json({ items: [], revision: 1 });
    }),
  );
  return requests;
}

const render = (route: string) => {
  localStorage.setItem("test-user-id", String(gm.id));
  localStorage.setItem("test-user-gm", "true");
  return renderWithProviders(<><Compendium /><RouterProbe /></>, { route, user: gm, campaigns: [testCampaign()] });
};

type User = ReturnType<typeof userEvent.setup>;
const details = () => within(screen.getByLabelText("Entity details"));
const toolbar = () => within(details().getByRole("toolbar", { name: "Editing" }));
// jsdom's zero-size panes make react-resizable-panels cancel clicks; press rows with mousedown.
const pressRow = (name: string) => act(() => void fireEvent.mouseDown(screen.getByRole("option", { name: new RegExp(`^${name}`) })));

const startEditing = async (user: User, name: string, item = "Edit") => {
  await screen.findByRole("article", { name });
  await user.click(details().getByRole("button", { name: `Actions for ${name}` }));
  await user.click(screen.getByRole("menuitem", { name: item }));
};
const setAc = async (user: User, from: number, to: number) => {
  await user.click(details().getByRole("button", { name: `Edit Armor Class, ${from}` }));
  await user.keyboard(`${to}{Enter}`);
};
const replaceText = async (user: User, field: HTMLElement, value: string) => {
  act(() => {
    field.focus();
    if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) field.select();
  });
  await user.keyboard(value || "{Backspace}");
};

beforeEach(() => {
  installLayoutApis();
  installMatchMedia(1280, { pointer: "coarse" });
});

describe("saving an imported entity", () => {
  test("Save PUTs the edit in place with no copy prompt, and the entity reads as Edited", async () => {
    const user = userEvent.setup();
    const requests = serveCatalog([owlbear]);
    render(`/compendium?entity=${owlbear.templateId}`);
    await startEditing(user, "Owlbear");

    // An imported entity is edited in place: nothing asks where the save goes.
    expect(details().queryByRole("note")).not.toBeInTheDocument();
    expect(details().queryByRole("button", { name: /original|copy/i })).not.toBeInTheDocument();
    await setAc(user, 12, 14);
    await user.click(toolbar().getByRole("button", { name: "Save" }));

    await waitFor(() => expect(requests.puts).toHaveLength(1));
    expect(requests.posts).toEqual([]);
    expect(requests.puts[0]).toMatchObject({ id: owlbear.templateId, body: { data: { ac: 14 } } });
    expect(requests.puts[0]?.body).not.toHaveProperty("overwriteImported");
    expect(requests.puts[0]?.body.data).not.toHaveProperty("settings");
    await waitFor(() => expect(currentUrl()).toBe(`/compendium?entity=${owlbear.templateId}`));
    // The sheet's badge and the origin note both say so.
    expect((await details().findAllByText("Edited")).length).toBeGreaterThan(0);
    expect(within(details().getByTestId("provenance-note")).getByText("Edited")).toBeVisible();
  });
});

describe("the draft slot", () => {
  test("selecting another entity keeps the draft in an unsaved bar, and Resume restores it", async () => {
    const user = userEvent.setup();
    const requests = serveCatalog([goblin, mara]);
    render(`/compendium?entity=${goblin.templateId}`);
    await startEditing(user, "Goblin");
    await waitFor(() => expect(currentUrl()).toBe(`/compendium?entity=${goblin.templateId}&edit=1`));
    await setAc(user, 12, 15);

    await pressRow("Mara");
    expect(await details().findByRole("article", { name: "Mara" })).toBeVisible();
    expect(details().queryByRole("toolbar", { name: "Editing" })).not.toBeInTheDocument();
    const bar = within(screen.getByRole("region", { name: "Unsaved changes" }));
    expect(bar.getByText("Unsaved changes to Goblin")).toBeVisible();

    await user.click(bar.getByRole("button", { name: "Resume" }));
    await waitFor(() => expect(currentUrl()).toBe(`/compendium?entity=${goblin.templateId}&edit=1`));
    expect(toolbar().getByText("Editing · 1 change")).toBeVisible();
    expect(details().getByRole("button", { name: "Edit Armor Class, 15" })).toBeVisible();
    expect(screen.queryByRole("region", { name: "Unsaved changes" })).not.toBeInTheDocument();

    await user.click(toolbar().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(requests.puts).toHaveLength(1));
    expect(requests.puts[0]?.body.data.ac).toBe(15);
  });

  test("Back leaves edit mode, Discard drops the draft, and the page warns before unloading only while there are changes", async () => {
    const user = userEvent.setup();
    serveCatalog([goblin, mara]);
    render(`/compendium?entity=${goblin.templateId}`);
    const unload = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    await startEditing(user, "Goblin");
    expect(unload()).toBe(false);
    await setAc(user, 12, 15);
    expect(unload()).toBe(true);

    await go(-1);
    await waitFor(() => expect(currentUrl()).toBe(`/compendium?entity=${goblin.templateId}`));
    expect(details().getByText("AC").nextElementSibling).toHaveTextContent("12");
    const bar = within(screen.getByRole("region", { name: "Unsaved changes" }));
    await user.click(bar.getByRole("button", { name: "Discard" }));

    expect(screen.queryByRole("region", { name: "Unsaved changes" })).not.toBeInTheDocument();
    expect(unload()).toBe(false);
    await startEditing(user, "Goblin");
    expect(details().getByRole("button", { name: "Edit Armor Class, 12" })).toBeVisible();
  });

  test("a draft without changes is dropped when edit mode ends, and Ctrl+Z undoes a committed edit", async () => {
    const user = userEvent.setup();
    serveCatalog([goblin, mara]);
    render(`/compendium?entity=${goblin.templateId}`);
    await startEditing(user, "Goblin");
    await setAc(user, 12, 15);
    expect(details().getByRole("button", { name: "Edit Armor Class, 15" })).toHaveFocus();

    await user.keyboard("{Control>}z{/Control}");
    expect(details().getByRole("button", { name: "Edit Armor Class, 12" })).toBeVisible();
    await user.keyboard("{Control>}{Shift>}z{/Shift}{/Control}");
    expect(details().getByRole("button", { name: "Edit Armor Class, 15" })).toBeVisible();
    await user.keyboard("{Control>}z{/Control}");

    // Back to the loaded values: Cancel needs no confirm, and leaving keeps nothing aside.
    await user.click(toolbar().getByRole("button", { name: "Cancel" }));
    expect(details().queryByRole("toolbar", { name: "Editing" })).not.toBeInTheDocument();
    await pressRow("Mara");
    expect(await details().findByRole("article", { name: "Mara" })).toBeVisible();
    expect(screen.queryByRole("region", { name: "Unsaved changes" })).not.toBeInTheDocument();
  });
});

describe("the editor session", () => {
  test("valid text left typed in a live field that no longer has focus is part of the save", async () => {
    installMatchMedia(1280);
    const user = userEvent.setup();
    const requests = serveCatalog([goblin, mara]);
    render(`/compendium?entity=${goblin.templateId}`);
    await startEditing(user, "Goblin");

    // Typed without Enter, then Back: the field never blurs, so the text is not in the draft.
    await replaceText(user, details().getByRole("textbox", { name: "Armor Class" }), "23");
    await go(-1);
    await waitFor(() => expect(currentUrl()).toBe(`/compendium?entity=${goblin.templateId}`));
    await user.click(within(screen.getByRole("region", { name: "Unsaved changes" })).getByRole("button", { name: "Resume" }));
    await waitFor(() => expect(currentUrl()).toBe(`/compendium?entity=${goblin.templateId}&edit=1`));
    const ac = details().getByRole("textbox", { name: "Armor Class" });
    expect(ac).toHaveValue("23");
    expect(ac).not.toHaveFocus();
    expect(toolbar().queryByText(/change/)).not.toBeInTheDocument();

    await user.click(toolbar().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(requests.puts).toHaveLength(1));
    expect(requests.puts[0]?.body.data.ac).toBe(23);
  });

  test("Cancel with changes asks first; Keep editing returns focus to Cancel with the draft kept, Discard drops it", async () => {
    const user = userEvent.setup();
    const requests = serveCatalog([goblin, mara]);
    render(`/compendium?entity=${goblin.templateId}`);
    await startEditing(user, "Goblin");
    await setAc(user, 12, 15);

    await user.click(toolbar().getByRole("button", { name: "Cancel" }));
    const prompt = within(details().getByRole("group", { name: "Discard unsaved changes?" }));
    expect(prompt.getByText("Discard the unsaved changes to Goblin?")).toBeVisible();
    expect(prompt.getByRole("button", { name: "Keep editing" })).toHaveFocus();
    await user.click(prompt.getByRole("button", { name: "Keep editing" }));
    expect(details().queryByRole("group", { name: "Discard unsaved changes?" })).not.toBeInTheDocument();
    await waitFor(() => expect(toolbar().getByRole("button", { name: "Cancel" })).toHaveFocus());
    expect(toolbar().getByText("Editing · 1 change")).toBeVisible();
    expect(currentUrl()).toBe(`/compendium?entity=${goblin.templateId}&edit=1`);

    await user.click(toolbar().getByRole("button", { name: "Cancel" }));
    await user.click(within(details().getByRole("group", { name: "Discard unsaved changes?" })).getByRole("button", { name: "Discard changes" }));
    await waitFor(() => expect(currentUrl()).toBe(`/compendium?entity=${goblin.templateId}`));
    expect(screen.queryByRole("region", { name: "Unsaved changes" })).not.toBeInTheDocument();
    expect(details().getByText("AC").nextElementSibling).toHaveTextContent("12");
    expect(requests.puts).toEqual([]);
  });
});

describe("creating", () => {
  test("?entity=new opens a default draft in edit mode, saves through POST and lands on the new ID", async () => {
    const user = userEvent.setup();
    const requests = serveCatalog([goblin]);
    render("/compendium?entity=new");

    expect(await screen.findByRole("article", { name: "New Entity" })).toBeVisible();
    expect(toolbar().getByText("New entity")).toBeVisible();
    expect(details().getByRole("button", { name: "Edit Armor Class, 10" })).toBeVisible();
    await user.click(details().getByRole("button", { name: "Edit Name, New Entity" }));
    await user.keyboard("Wolf{Enter}");
    await user.click(toolbar().getByRole("button", { name: "Save" }));

    await waitFor(() => expect(currentUrl()).toBe("/compendium?entity=101"));
    expect(requests.derivedFrom).toEqual([null]);
    expect(requests.posts).toEqual([expect.objectContaining({
      name: "Wolf", role: "creature", ac: 10, hp: 1, speeds: { walk: 30 }, size: "medium", alignment: "unaligned",
      abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 }, settings: {},
    })]);
    expect(await details().findByRole("article", { name: "Wolf" })).toBeVisible();
    expect(details().queryByRole("toolbar", { name: "Editing" })).not.toBeInTheDocument();
    expect(screen.getByRole("option", { name: /^Wolf/ })).toHaveAttribute("aria-selected", "true");
  });

  test("Duplicate opens ?entity=new&from=<id> with the stat block and POSTs it without the original's settings", async () => {
    const user = userEvent.setup();
    const requests = serveCatalog([mara]);
    render(`/compendium?entity=${mara.templateId}`);
    await startEditing(user, "Mara", "Duplicate");

    await waitFor(() => expect(currentUrl()).toBe(`/compendium?entity=new&from=${mara.templateId}`));
    expect(details().getByRole("checkbox", { name: /death saves/ })).not.toBeChecked();
    await user.click(toolbar().getByRole("button", { name: "Save" }));

    await waitFor(() => expect(requests.posts).toHaveLength(1));
    expect(requests.posts[0]).toMatchObject({ name: "Mara", role: "npc", cr: "2", ac: 12 });
    expect(requests.posts[0]).not.toHaveProperty("settings");
    // Saved through Mara's duplicate endpoint, which records where the copy came from.
    expect(requests.derivedFrom).toEqual([mara.templateId]);
    await waitFor(() => expect(currentUrl()).toBe("/compendium?entity=101"));
  });

  test("a player character's Duplicate saves as a plain new template: the server has no duplicate for one", async () => {
    const hero = template(17, "Hero", { role: "pc" });
    const requests = serveCatalog([hero]);
    render(`/compendium?entity=new&from=${hero.templateId}`);
    const user = userEvent.setup();
    await screen.findByRole("toolbar", { name: "Editing" });
    await user.click(toolbar().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(requests.posts).toHaveLength(1));
    expect(requests.posts[0]).toMatchObject({ name: "Hero", role: "pc" });
    expect(requests.derivedFrom).toEqual([null]);
  });
});

describe("validation", () => {
  test("a draft the write contract rejects sends nothing; the issue lists its place and opens its editor", async () => {
    const user = userEvent.setup();
    const requests = serveCatalog([legacy]);
    render(`/compendium?entity=${legacy.templateId}`);
    await startEditing(user, "Ogre");
    await setAc(user, 12, 13);
    await user.click(toolbar().getByRole("button", { name: "Save" }));

    expect(await details().findByRole("alert")).toHaveTextContent("Not saved. Fix 1 issue first.");
    expect(requests.puts).toEqual([]);
    // The first issue's editor opens at once; the list stays for the others.
    expect(details().getByRole("textbox", { name: /^Name of x{260}, Traits$/ })).toHaveFocus();
    const issues = within(details().getByRole("list", { name: "Issues" }));
    expect(issues.getByRole("button", { name: /^Traits: x{260}: Must have at most 255 characters\.$/ })).toBeVisible();
    expect(toolbar().getByRole("button", { name: "1 issue" })).toHaveAttribute("aria-expanded", "true");
  });

  test("a server 400 opens the editor its first issue points at, and lists every issue", async () => {
    const user = userEvent.setup();
    const requests = serveCatalog([goblin], {
      rejectPut: [
        { path: "actions.0.name", message: "Must not be empty." },
        { path: "abilityScores.dex", message: "Must be a whole number from 0 to 255." },
      ],
    });
    render(`/compendium?entity=${goblin.templateId}`);
    await startEditing(user, "Goblin");
    await setAc(user, 12, 13);
    await user.click(toolbar().getByRole("button", { name: "Save" }));

    await waitFor(() => expect(requests.puts).toHaveLength(1));
    expect(await details().findByRole("alert")).toHaveTextContent("Invalid entity data.");
    expect(details().getByRole("textbox", { name: "Name of Scimitar, Actions" })).toHaveFocus();
    const issues = within(details().getByRole("list", { name: "Issues" }));
    expect(issues.getByRole("button", { name: "Actions: Scimitar: Must not be empty." })).toBeVisible();

    // Each issue jumps to its own editor.
    await user.click(issues.getByRole("button", { name: "Dexterity: Must be a whole number from 0 to 255." }));
    expect(details().getByRole("textbox", { name: "Dexterity score" })).toHaveFocus();
    expect(details().getByRole("toolbar", { name: "Editing" })).toBeVisible();
  });
});

describe("the order of a save", () => {
  test("a save the validator refuses leaves the last save's answer alone: it is never marked as pending first", async () => {
    const user = userEvent.setup();
    serveCatalog([legacy]);
    server.use(http.put("/api/dnd5e/entities/:id", () => apiError(503, "Server down")));
    render(`/compendium?entity=${legacy.templateId}`);
    await startEditing(user, "Ogre");
    // Fix the stored trait name, so the first Save passes the validator and fails at the server.
    await user.click(details().getByRole("button", { name: /^Edit Name of x{260}, Traits$/ }));
    await replaceText(user, details().getByRole("textbox", { name: /^Name of x{260}, Traits$/ }), "Short");
    await user.click(toolbar().getByRole("button", { name: "Save" }));
    expect(await details().findByRole("alert")).toHaveTextContent("Server down");

    // Undo brings the stored (too long) name back and a new edit makes the draft a change again;
    // this Save is refused by the validator before it reaches the save state or the server.
    await user.click(toolbar().getByRole("button", { name: "Undo" }));
    await setAc(user, 12, 13);
    await user.click(toolbar().getByRole("button", { name: "Save" }));
    expect(await details().findByRole("list", { name: "Issues" })).toBeVisible();
    expect(details().getByRole("alert")).toHaveTextContent("Server down");
  });
});

describe("a server rejection on a control both presentations draw", () => {
  test("a 400 on an entry's text leaves focus in that text with no editor open: Escape closes the narrow reader", async () => {
    installMatchMedia(800);
    const user = userEvent.setup();
    const requests = serveCatalog([goblin], { rejectPut: [{ path: "actions.0.description", message: "Must not be empty." }] });
    render(`/compendium?entity=${goblin.templateId}`);
    const reader = () => within(screen.getByRole("dialog", { name: "Goblin" }));
    await within(await screen.findByRole("dialog", { name: "Goblin" })).findByRole("article", { name: "Goblin" });
    await user.click(reader().getByRole("button", { name: "Actions for Goblin" }));
    await user.click(screen.getByRole("menuitem", { name: "Edit" }));
    await user.click(reader().getByRole("button", { name: "Edit Armor Class, 12" }));
    await user.keyboard("13{Enter}");
    await user.click(reader().getByRole("button", { name: "Save" }));

    await waitFor(() => expect(requests.puts).toHaveLength(1));
    expect(await reader().findByRole("alert")).toHaveTextContent("Invalid entity data.");
    await waitFor(() => expect(reader().getByRole("textbox", { name: "Text of Scimitar, Actions" })).toHaveFocus());
    // No editor is open, so Escape is not taken to close one: it reaches the reader.
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Goblin" })).not.toBeInTheDocument());
  });
});

describe("the narrow reader", () => {
  test("closing the dialog leaves edit mode with the draft in the unsaved bar; New entity opens its draft in the dialog", async () => {
    installMatchMedia(800);
    const user = userEvent.setup();
    serveCatalog([goblin]);
    render(`/compendium?entity=${goblin.templateId}`);
    const reader = () => within(screen.getByRole("dialog", { name: "Goblin" }));
    await within(await screen.findByRole("dialog", { name: "Goblin" })).findByRole("article", { name: "Goblin" });
    await user.click(reader().getByRole("button", { name: "Actions for Goblin" }));
    await user.click(screen.getByRole("menuitem", { name: "Edit" }));
    await user.click(reader().getByRole("button", { name: "Edit Armor Class, 12" }));
    await user.keyboard("15{Enter}");

    // Escape with no field editor open closes the reader.
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Goblin" })).not.toBeInTheDocument());
    await waitFor(() => expect(currentUrl()).toBe(`/compendium?entity=${goblin.templateId}`));
    const bar = within(screen.getByRole("region", { name: "Unsaved changes" }));
    await user.click(bar.getByRole("button", { name: "Resume" }));
    expect(within(await screen.findByRole("dialog", { name: "Goblin" })).getByRole("button", { name: "Edit Armor Class, 15" })).toBeVisible();

    await user.click(reader().getByRole("button", { name: "Cancel" }));
    await user.click(reader().getByRole("button", { name: "Discard changes" }));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Goblin" })).not.toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "New entity" }));
    const created = within(await screen.findByRole("dialog", { name: "New entity" }));
    expect(created.getByRole("toolbar", { name: "Editing" })).toBeVisible();
    expect(created.getByRole("button", { name: "Edit Name, New Entity" })).toBeVisible();
  });
});

describe("Step 06 corrections", () => {
  test("06-R1: a late save cannot select over or overwrite a newer draft", async () => {
    const user = userEvent.setup();
    const gate = deferred();
    const requests = serveCatalog([goblin], { holdPost: gate.promise });
    render("/compendium?entity=new");
    await screen.findByRole("article", { name: "New Entity" });
    await user.click(details().getByRole("button", { name: "Edit Name, New Entity" }));
    await user.keyboard("Wolf{Enter}");
    await user.click(toolbar().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(requests.posts).toHaveLength(1));
    expect(toolbar().getByRole("button", { name: "Saving…" })).toBeDisabled();

    await pressRow("Goblin");
    await waitFor(() => expect(screen.getByRole("region", { name: "Unsaved changes" })).toBeVisible());
    const bar = within(screen.getByRole("region", { name: "Unsaved changes" }));
    await user.click(bar.getByRole("button", { name: "Resume" }));
    expect(toolbar().getByRole("button", { name: "Saving…" })).toBeDisabled();
    await user.click(details().getByRole("button", { name: "Edit Armor Class, 10" }));
    expect(details().queryByRole("textbox", { name: "Armor Class" })).not.toBeInTheDocument();

    await pressRow("Goblin");
    await user.click(within(screen.getByRole("region", { name: "Unsaved changes" })).getByRole("button", { name: "Discard" }));
    await startEditing(user, "Goblin");
    await setAc(user, 12, 15);

    await act(async () => gate.resolve());
    await waitFor(() => expect(screen.getByRole("option", { name: /^Wolf/ })).toBeVisible());
    expect(currentUrl()).toBe(`/compendium?entity=${goblin.templateId}&edit=1`);
    expect(details().getByRole("button", { name: "Edit Armor Class, 15" })).toBeVisible();
    expect(screen.queryByRole("region", { name: "Unsaved changes" })).not.toBeInTheDocument();
  });

  test("06-R1: a pending create of an unchanged draft survives Back and Forward, and cannot be sent twice", async () => {
    const user = userEvent.setup();
    const gate = deferred();
    const requests = serveCatalog([goblin], { holdPost: gate.promise });
    render(`/compendium?entity=${goblin.templateId}`);
    await screen.findByRole("article", { name: "Goblin" });
    await user.click(screen.getByRole("button", { name: "New entity" }));
    await screen.findByRole("article", { name: "New Entity" });
    await user.click(toolbar().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(requests.posts).toHaveLength(1));

    await go(-1);
    await waitFor(() => expect(currentUrl()).toBe(`/compendium?entity=${goblin.templateId}`));
    expect(screen.getByRole("region", { name: "Unsaved changes" })).toHaveTextContent("Unsaved changes to New Entity");
    await go(1);
    await waitFor(() => expect(currentUrl()).toBe("/compendium?entity=new"));
    expect(toolbar().getByRole("button", { name: "Saving…" })).toBeDisabled();
    await user.click(toolbar().getByRole("button", { name: "Saving…" }));

    await act(async () => gate.resolve());
    await waitFor(() => expect(currentUrl()).toBe("/compendium?entity=101"));
    expect(requests.posts).toHaveLength(1);
    expect(screen.getAllByRole("option", { name: /^New Entity/ })).toHaveLength(1);
    expect(screen.queryByRole("region", { name: "Unsaved changes" })).not.toBeInTheDocument();
  });

  test("06-R2: a valid open editor settles before navigation, Cancel and unload; an invalid one stays", async () => {
    const user = userEvent.setup();
    serveCatalog([goblin, mara]);
    render(`/compendium?entity=${goblin.templateId}`);
    await startEditing(user, "Goblin");
    await user.click(details().getByRole("button", { name: "Edit Name of Scimitar, Actions" }));
    const name = details().getByRole("textbox", { name: "Name of Scimitar, Actions" });
    await replaceText(user, name, "Pending Scimitar");
    expect(name).toHaveValue("Pending Scimitar");

    const unload = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(unload()).toBe(true);
    expect(details().getByRole("textbox", { name: "Name of Scimitar, Actions" })).toHaveValue("Pending Scimitar");
    await replaceText(user, name, "Later Scimitar");
    await pressRow("Mara");
    expect(await details().findByRole("article", { name: "Mara" })).toBeVisible();
    expect(screen.getByRole("region", { name: "Unsaved changes" })).toHaveTextContent("Unsaved changes to Goblin");

    const bar = within(screen.getByRole("region", { name: "Unsaved changes" }));
    await user.click(bar.getByRole("button", { name: "Resume" }));
    expect(details().getByRole("button", { name: "Edit Name of Later Scimitar, Actions" })).toBeVisible();
    await user.click(details().getByRole("button", { name: "Edit Name of Later Scimitar, Actions" }));
    await replaceText(user, details().getByRole("textbox", { name: "Name of Later Scimitar, Actions" }), "Final Scimitar");
    await user.click(toolbar().getByRole("button", { name: "Cancel" }));
    const confirm = within(details().getByRole("group", { name: "Discard unsaved changes?" }));
    await user.click(confirm.getByRole("button", { name: "Keep editing" }));
    await user.click(details().getByRole("button", { name: "Edit Name of Final Scimitar, Actions" }));
    const invalid = details().getByRole("textbox", { name: "Name of Final Scimitar, Actions" });
    await replaceText(user, invalid, "");
    await pressRow("Mara");
    expect(invalid).toBeVisible();
    expect(invalid).toHaveAccessibleDescription("Name: This can't be empty.");
    await user.click(toolbar().getByRole("button", { name: "Cancel" }));
    expect(invalid).toHaveAccessibleDescription("Name: This can't be empty.");
    expect(details().queryByRole("group", { name: "Discard unsaved changes?" })).not.toBeInTheDocument();
  });

  test("06-R2: input typed into an open editor, as the first change, survives Back and returns with Forward and Resume", async () => {
    const user = userEvent.setup();
    const requests = serveCatalog([goblin, mara]);
    render(`/compendium?entity=${goblin.templateId}`);
    await startEditing(user, "Goblin");
    await user.click(details().getByRole("button", { name: "Edit Name of Scimitar, Actions" }));
    await replaceText(user, details().getByRole("textbox", { name: "Name of Scimitar, Actions" }), "Pending Scimitar");

    await go(-1);
    await waitFor(() => expect(currentUrl()).toBe(`/compendium?entity=${goblin.templateId}`));
    expect(details().queryByRole("toolbar", { name: "Editing" })).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Unsaved changes" })).toHaveTextContent("Unsaved changes to Goblin");

    await go(1);
    await waitFor(() => expect(currentUrl()).toBe(`/compendium?entity=${goblin.templateId}&edit=1`));
    expect(details().getByRole("textbox", { name: "Name of Scimitar, Actions" })).toHaveValue("Pending Scimitar");

    await go(-1);
    await waitFor(() => expect(currentUrl()).toBe(`/compendium?entity=${goblin.templateId}`));
    await user.click(within(screen.getByRole("region", { name: "Unsaved changes" })).getByRole("button", { name: "Resume" }));
    const name = details().getByRole("textbox", { name: "Name of Scimitar, Actions" });
    expect(name).toHaveValue("Pending Scimitar");
    await replaceText(user, name, "Pending Scimitar{Enter}");
    await user.click(toolbar().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(requests.puts).toHaveLength(1));
    expect(requests.puts[0]?.body.data.actions?.map(action => action.name)).toEqual(["Pending Scimitar"]);
  });

  test("06-R2: an open editor keeps its input, invalid or valid, across reader breakpoint remounts", async () => {
    installMatchMedia(800);
    const user = userEvent.setup();
    const requests = serveCatalog([goblin]);
    render(`/compendium?entity=${goblin.templateId}`);
    const reader = () => within(screen.getByRole("dialog", { name: "Goblin" }));
    await within(await screen.findByRole("dialog", { name: "Goblin" })).findByRole("article", { name: "Goblin" });
    await user.click(reader().getByRole("button", { name: "Actions for Goblin" }));
    await user.click(screen.getByRole("menuitem", { name: "Edit" }));
    await user.click(reader().getByRole("button", { name: "Edit Name of Scimitar, Actions" }));
    await replaceText(user, reader().getByRole("textbox", { name: "Name of Scimitar, Actions" }), "");

    // Close cannot settle an invalid editor, so the reader stays.
    await user.click(reader().getByRole("button", { name: "Close" }));
    expect(reader().getByRole("textbox", { name: "Name of Scimitar, Actions" })).toHaveAccessibleDescription("Name: This can't be empty.");

    // Wide with a mouse the sheet is live, and the open editor stays open there.
    setViewportWidth(1280);
    let name = details().getByRole("textbox", { name: "Name of Scimitar, Actions" });
    expect(name).toHaveValue("");
    expect(name).toHaveAccessibleDescription("Name: This can't be empty.");
    await replaceText(user, name, "Sharp Scimitar");

    setViewportWidth(800);
    name = reader().getByRole("textbox", { name: "Name of Scimitar, Actions" });
    expect(name).toHaveValue("Sharp Scimitar");
    await replaceText(user, name, "Sharp Scimitar{Enter}");
    await user.click(reader().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(requests.puts).toHaveLength(1));
    expect(requests.puts[0]?.body.data.actions?.map(action => action.name)).toEqual(["Sharp Scimitar"]);
  });

  test("06-R2: at narrow width, Forward to the selected row's edit URL reopens the closed reader with its open editor", async () => {
    installMatchMedia(800);
    const user = userEvent.setup();
    const requests = serveCatalog([goblin]);
    render(`/compendium?entity=${goblin.templateId}`);
    const reader = () => within(screen.getByRole("dialog", { name: "Goblin" }));
    await within(await screen.findByRole("dialog", { name: "Goblin" })).findByRole("article", { name: "Goblin" });
    await user.click(reader().getByRole("button", { name: "Actions for Goblin" }));
    await user.click(screen.getByRole("menuitem", { name: "Edit" }));
    await user.click(reader().getByRole("button", { name: "Edit Name of Scimitar, Actions" }));
    await replaceText(user, reader().getByRole("textbox", { name: "Name of Scimitar, Actions" }), "Narrow Forward Scimitar");

    await go(-1);
    await waitFor(() => expect(currentUrl()).toBe(`/compendium?entity=${goblin.templateId}`));
    expect(reader().queryByRole("toolbar", { name: "Editing" })).not.toBeInTheDocument();
    await user.click(reader().getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Goblin" })).not.toBeInTheDocument());
    expect(screen.getByRole("region", { name: "Unsaved changes" })).toHaveTextContent("Unsaved changes to Goblin");

    // The selection stays Goblin, so only the edit URL changes.
    await go(1);
    await waitFor(() => expect(currentUrl()).toBe(`/compendium?entity=${goblin.templateId}&edit=1`));
    const name = within(await screen.findByRole("dialog", { name: "Goblin" })).getByRole("textbox", { name: "Name of Scimitar, Actions" });
    expect(name).toHaveValue("Narrow Forward Scimitar");
    expect(screen.queryByRole("region", { name: "Unsaved changes" })).not.toBeInTheDocument();
    await replaceText(user, name, "Narrow Forward Scimitar{Enter}");
    await user.click(reader().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(requests.puts).toHaveLength(1));
    expect(requests.puts[0]?.body.data.actions?.map(action => action.name)).toEqual(["Narrow Forward Scimitar"]);
  });

  test("06-R2: an edit first opened on desktop opens the narrow reader when the window narrows, and Close still settles it", async () => {
    const user = userEvent.setup();
    serveCatalog([goblin]);
    render(`/compendium?entity=${goblin.templateId}`);
    await startEditing(user, "Goblin");
    await user.click(details().getByRole("button", { name: "Edit Name of Scimitar, Actions" }));
    await replaceText(user, details().getByRole("textbox", { name: "Name of Scimitar, Actions" }), "Wide Scimitar");

    setViewportWidth(800);
    const reader = within(await screen.findByRole("dialog", { name: "Goblin" }));
    expect(reader.getByRole("textbox", { name: "Name of Scimitar, Actions" })).toHaveValue("Wide Scimitar");

    await user.click(reader.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Goblin" })).not.toBeInTheDocument());
    expect(currentUrl()).toBe(`/compendium?entity=${goblin.templateId}`);
    await user.click(within(screen.getByRole("region", { name: "Unsaved changes" })).getByRole("button", { name: "Resume" }));
    const resumed = within(await screen.findByRole("dialog", { name: "Goblin" }));
    expect(resumed.getByRole("button", { name: "Edit Name of Wide Scimitar, Actions" })).toBeVisible();
    expect(resumed.getByRole("toolbar", { name: "Editing" })).toHaveTextContent("Editing · 1 change");
  });

  test("06-R7: a server 400 released after Back and Resume lists its issues and opens their editor in the resumed editor", async () => {
    const user = userEvent.setup();
    const gate = deferred();
    const requests = serveCatalog([goblin], {
      holdPost: gate.promise,
      rejectPost: [{ path: "actions.0.name", message: "The server rejects this name." }],
    });
    render(`/compendium?entity=${goblin.templateId}`);
    await startEditing(user, "Goblin", "Duplicate");
    await waitFor(() => expect(currentUrl()).toBe(`/compendium?entity=new&from=${goblin.templateId}`));
    await user.click(toolbar().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(requests.posts).toHaveLength(1));

    await go(-1);
    await waitFor(() => expect(currentUrl()).toBe(`/compendium?entity=${goblin.templateId}`));
    await user.click(within(screen.getByRole("region", { name: "Unsaved changes" })).getByRole("button", { name: "Resume" }));
    expect(toolbar().getByRole("button", { name: "Saving…" })).toBeDisabled();

    await act(async () => gate.resolve());
    expect(await details().findByRole("alert")).toHaveTextContent("Invalid entity data.");
    expect(currentUrl()).toBe(`/compendium?entity=new&from=${goblin.templateId}`);
    const name = details().getByRole("textbox", { name: "Name of Scimitar, Actions" });
    expect(name).toHaveFocus();
    const issues = within(details().getByRole("list", { name: "Issues" }));
    expect(issues.getByRole("button", { name: "Actions: Scimitar: The server rejects this name." })).toBeVisible();
    expect(requests.posts).toHaveLength(1);

    // The issues stand until the next committed edit.
    await replaceText(user, name, "Bite{Enter}");
    expect(details().queryByRole("list", { name: "Issues" })).not.toBeInTheDocument();
    expect(requests.posts).toHaveLength(1);
  });

  test("06-R3: retrying a failed settings PATCH does not repeat an acknowledged stat PUT", async () => {
    const user = userEvent.setup();
    const requests = serveCatalog([goblin, mara], { patchFailures: 1 });
    render(`/compendium?entity=${mara.templateId}`);
    await startEditing(user, "Mara");
    await setAc(user, 12, 14);
    await user.click(details().getByRole("checkbox", { name: /Featured NPC/ }));
    await user.click(toolbar().getByRole("button", { name: "Save" }));
    expect(await details().findByRole("alert")).toHaveTextContent("The stat block was saved, but the behaviour settings were not: Settings unavailable");

    await pressRow("Goblin");
    await user.click(within(screen.getByRole("region", { name: "Unsaved changes" })).getByRole("button", { name: "Resume" }));
    expect(details().getByRole("alert")).toHaveTextContent("The stat block was saved, but the behaviour settings were not");
    await user.click(toolbar().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(requests.patches).toHaveLength(2));
    expect(requests.puts).toHaveLength(1);
    expect(requests.puts[0]?.body.data.ac).toBe(14);
    await waitFor(() => expect(currentUrl()).toBe(`/compendium?entity=${mara.templateId}`));
  });

  test("06-R3: a new stat edit after a partial save sends a new PUT before retrying settings", async () => {
    const user = userEvent.setup();
    const requests = serveCatalog([mara], { patchFailures: 1 });
    render(`/compendium?entity=${mara.templateId}`);
    await startEditing(user, "Mara");
    await setAc(user, 12, 14);
    await user.click(details().getByRole("checkbox", { name: /Featured NPC/ }));
    await user.click(toolbar().getByRole("button", { name: "Save" }));
    await details().findByRole("alert");

    await setAc(user, 14, 15);
    await user.click(toolbar().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(requests.puts).toHaveLength(2));
    expect(requests.puts.map(request => request.body.data.ac)).toEqual([14, 15]);
    expect(requests.patches).toHaveLength(2);
  });

  test("06-R3: after a partial save, Undo back to the loaded values is still a change to save and keep", async () => {
    const user = userEvent.setup();
    const requests = serveCatalog([goblin, mara], { patchFailures: 1 });
    render(`/compendium?entity=${mara.templateId}`);
    await startEditing(user, "Mara");
    await setAc(user, 12, 14);
    await user.click(details().getByRole("checkbox", { name: /Featured NPC/ }));
    await user.click(toolbar().getByRole("button", { name: "Save" }));
    await details().findByRole("alert");
    expect(requests.puts.map(request => request.body.data.ac)).toEqual([14]);

    await user.click(toolbar().getByRole("button", { name: "Undo" }));
    await user.click(toolbar().getByRole("button", { name: "Undo" }));
    expect(details().getByRole("button", { name: "Edit Armor Class, 12" })).toBeVisible();
    expect(details().getByRole("checkbox", { name: /Featured NPC/ })).not.toBeChecked();
    expect(toolbar().getByRole("button", { name: "Save" })).toBeEnabled();

    // The stored AC is 14 now, so the restored 12 is kept aside like any other change.
    await pressRow("Goblin");
    await user.click(within(screen.getByRole("region", { name: "Unsaved changes" })).getByRole("button", { name: "Resume" }));
    await user.click(toolbar().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(currentUrl()).toBe(`/compendium?entity=${mara.templateId}`));
    expect(requests.puts.map(request => request.body.data.ac)).toEqual([14, 12]);
    // The settings are back to their stored values, so nothing is PATCHed again.
    expect(requests.patches).toHaveLength(1);
    expect(details().getByText("AC").nextElementSibling).toHaveTextContent("12");
  });

  test("06-R5: a duplicate of an entity without a speed map saves an empty one", async () => {
    const speedless = { ...owlbear, speeds: null } as unknown as DnD5eEntityDetails;
    const requests = serveCatalog([speedless]);
    render(`/compendium?entity=new&from=${speedless.templateId}`);
    const user = userEvent.setup();
    await screen.findByRole("toolbar", { name: "Editing" });
    await user.click(toolbar().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(requests.posts).toHaveLength(1));
    expect(requests.posts[0]?.speeds).toEqual({});
  });

  test("06-R6: Escape dismisses the narrow-reader discard confirmation and restores its origin", async () => {
    installMatchMedia(800);
    const user = userEvent.setup();
    serveCatalog([owlbear]);
    render(`/compendium?entity=${owlbear.templateId}`);
    await screen.findByRole("dialog", { name: "Owlbear" });
    const reader = () => within(screen.getByRole("dialog", { name: "Owlbear" }));
    await reader().findByRole("article", { name: "Owlbear" });
    await user.click(reader().getByRole("button", { name: "Actions for Owlbear" }));
    await user.click(screen.getByRole("menuitem", { name: "Edit" }));

    await user.click(reader().getByRole("button", { name: "Edit Armor Class, 12" }));
    await user.keyboard("14{Enter}");
    await user.click(reader().getByRole("button", { name: "Cancel" }));
    const cancel = within(reader().getByRole("group", { name: "Discard unsaved changes?" }));
    expect(cancel.getByRole("button", { name: "Keep editing" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog", { name: "Owlbear" })).toBeVisible();
    expect(reader().queryByRole("group", { name: "Discard unsaved changes?" })).not.toBeInTheDocument();
    await waitFor(() => expect(reader().getByRole("button", { name: "Cancel" })).toHaveFocus());
  });
});

describe("Step 15 corrections", () => {
  test("10-R8: a character's stat-block save leaves out the maximum HP, AC, saves, skills and passive Perception it did not change", async () => {
    const user = userEvent.setup();
    const bram = template(17, "Bram", {
      role: "pc", hp: 54, ac: 15, passivePerception: 12, saves: { dex: "+4" }, skills: { perception: "+2" },
    });
    const requests = serveCatalog([bram]);
    render(`/compendium?entity=${bram.templateId}&edit=1`);
    await screen.findByRole("toolbar", { name: "Editing" }, { timeout: 3000 });
    await user.click(details().getByRole("button", { name: "Edit Name, Bram" }));
    await user.keyboard("Bram Ashby{Enter}");
    await user.click(toolbar().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(requests.puts).toHaveLength(1));
    expect(requests.puts[0].body.data).toMatchObject({ name: "Bram Ashby" });
    for (const key of ["hp", "ac", "saves", "skills", "passivePerception"]) expect(requests.puts[0].body.data).not.toHaveProperty(key);
  });

  describe("passive Perception", () => {
    const open = async (user: User, patch: Partial<DnD5eEntityDetails>, options?: Parameters<typeof serveCatalog>[1]) => {
      const bram = template(17, "Bram", { role: "pc", senses: ["darkvision 60 ft."], ...patch });
      const requests = serveCatalog([bram], options);
      render(`/compendium?entity=${bram.templateId}&edit=1`);
      await screen.findByRole("toolbar", { name: "Editing" }, { timeout: 3000 });
      await user.click(details().getByRole("button", { name: "Edit Name, Bram" }));
      await user.keyboard("Bram Ashby{Enter}");
      return requests;
    };
    /** Sets the Perception modifier, or removes the skill. */
    const setPerception = async (user: User, modifier: string | null) => {
      await user.click(details().getByRole("button", { name: /(Edit|\+) Skills/ }));
      const skills = within(await screen.findByRole("dialog", { name: /Edit Skills/ }));
      if (modifier === null) await user.click(skills.getByRole("button", { name: "Remove Perception" }));
      else {
        if (!skills.queryByRole("combobox", { name: "Perception mode" })) {
          await user.selectOptions(skills.getByRole("combobox", { name: "Add skill" }), "Perception");
        }
        await user.selectOptions(skills.getByRole("combobox", { name: "Perception mode" }), "Custom");
        await replaceText(user, skills.getByRole("textbox", { name: "Perception modifier" }), modifier);
      }
      await user.click(skills.getByRole("button", { name: "Done" }));
    };
    /** Types passive Perception in Senses; "" ticks the automatic box. */
    const setPassive = async (user: User, text: string) => {
      await user.click(details().getByRole("button", { name: /Edit Senses/ }));
      const senses = within(await screen.findByRole("dialog", { name: /Edit Senses/ }));
      const automatic = senses.getByRole<HTMLInputElement>("checkbox", { name: /Passive Perception from Perception/ });
      if (automatic.checked !== (text === "")) await user.click(automatic);
      if (text) await replaceText(user, senses.getByRole("textbox", { name: "Passive Perception" }), text);
      await user.click(senses.getByRole("button", { name: "Done" }));
    };
    const setRole = async (user: User, role: "pc" | "npc") => {
      await user.click(details().getByRole("button", { name: /^Edit Type/ }));
      const type = within(await screen.findByRole("dialog", { name: /Edit Type/ }));
      await user.selectOptions(type.getByRole("combobox", { name: "Role" }), role);
      await user.click(type.getByRole("button", { name: "Done" }));
    };
    const save = async (user: User, requests: Requests, count = 1) => {
      await waitFor(() => expect(toolbar().getByRole("button", { name: "Save" })).toBeEnabled());
      await user.click(toolbar().getByRole("button", { name: "Save" }));
      await waitFor(() => expect(requests.puts).toHaveLength(count));
      const { data } = requests.puts[count - 1].body;
      return Object.fromEntries((["skills", "passivePerception"] as const).flatMap(key => data[key] === undefined ? [] : [[key, data[key]]]));
    };

    const answers = (saved: { shows: number; typed: number | null; automatic: number }): Partial<DnD5eEntityDetails> =>
      ({ passivePerception: saved.shows, passivePerceptionState: { typed: saved.typed !== null, automatic: saved.automatic } });
    const senses = (passive: number) => details().findByRole("button", { name: `Edit Senses, darkvision 60 ft., passive Perception ${passive}` });

    // The server takes the same bodies in `pcSheets.int.test.ts`. A character's save closes the editor; the next draft opens
    // from the answer.
    test.each(PASSIVE_PERCEPTION_SAVES.map(entry => [entry.name, entry] as const))("a character: %s", async (_, { wis, shown, steps }) => {
      const user = userEvent.setup();
      const requests = await open(user, { ...shown, abilityScores: { str: 10, dex: 14, con: 12, int: 10, wis, cha: 10 } }, {
        putAnswers: steps.map(({ saved }) => answers(saved)),
      });
      for (const [index, { edit, reads, body, saved }] of steps.entries()) {
        if (edit.perception !== undefined) await setPerception(user, edit.perception);
        if (edit.passive !== undefined) await setPassive(user, edit.passive);
        expect(await senses(reads)).toBeVisible();
        expect(await save(user, requests, index + 1)).toEqual(body);
        await waitFor(() => expect(currentUrl()).toBe("/compendium?entity=17"));
        await go("/compendium?entity=17&edit=1");
        await screen.findByRole("toolbar", { name: "Editing" });
        expect(await senses(saved.shows)).toBeVisible();
      }
    });

    test("an editor left open by settings that failed to save goes on from the number the server answered", async () => {
      const user = userEvent.setup();
      const requests = await open(user, { skills: { perception: "+3" }, passivePerception: 18, passivePerceptionState: { typed: false, automatic: 18 } }, {
        patchFailures: 2,
        putAnswers: [{ passivePerception: 20, passivePerceptionState: { typed: true, automatic: 21 } }, { passivePerception: 21, passivePerceptionState: { typed: false, automatic: 21 } }],
      });
      // Only an NPC has settings: the draft is one for a moment.
      await setRole(user, "npc");
      await user.click(details().getByRole("checkbox", { name: /death saves/ }));
      await setRole(user, "pc");
      await setPerception(user, "+5");
      expect(await save(user, requests)).toEqual({ skills: { perception: "+5" } });
      expect(await senses(20)).toBeVisible();
      await setPassive(user, "");
      expect(await senses(21)).toBeVisible();
      expect(await save(user, requests, 2)).toEqual({ passivePerception: null });
    });

    // 12 is the automatic number while it is typed.
    test.each([["pc", 12], ["npc", 17]] as const)("typed as the automatic number and Perception raised after: a %s sends %d", async (role, sent) => {
      const user = userEvent.setup();
      const requests = await open(user, { role, skills: { perception: "+2" }, passivePerception: 15 });
      await setPassive(user, "12");
      await setPerception(user, "+7");
      expect(await save(user, requests)).toEqual({ skills: { perception: "+7" }, passivePerception: sent });
    });

    test("an NPC sends neither while neither changed", async () => {
      const user = userEvent.setup();
      const requests = await open(user, { role: "npc", skills: { perception: "+2" }, passivePerception: 12 });
      expect(await save(user, requests)).toEqual({});
    });
  });

  test("10-R8: a changed maximum HP or Armor Class still goes out for a character", async () => {
    const user = userEvent.setup();
    const bram = template(17, "Bram", { role: "pc", hp: 54, ac: 15 });
    const requests = serveCatalog([bram, goblin]);
    render(`/compendium?entity=${bram.templateId}&edit=1`);
    await screen.findByRole("toolbar", { name: "Editing" }, { timeout: 3000 });
    await setAc(user, 15, 16);
    await user.click(details().getByRole("button", { name: "Edit Template HP, 54" }));
    const popover = within(await screen.findByRole("dialog", { name: /Edit Template HP/ }));
    await replaceText(user, popover.getByRole("textbox", { name: "Hit points" }), "50");
    await user.click(popover.getByRole("button", { name: "Done" }));
    await user.click(toolbar().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(requests.puts).toHaveLength(1));
    expect(requests.puts[0].body.data).toMatchObject({ hp: 50, ac: 16 });
  });
});

describe("a save sends only what the draft changed", () => {
  const leaves = { steps: [], effect: { duration: { kind: "manual" as const }, conditions: [{ name: "grappled" as const }] } };
  const claw = { name: "Claw", description: "Melee attack.", actionType: "action", use: leaves };
  const drake = template(21, "Drake", {
    role: "npc", creatureType: "dragon", hp: 30, ac: 13,
    traits: [{ name: "Stench", description: "It reeks.", use: leaves }],
    actions: [claw, { ...claw, name: "Bite" }],
    spellcasting: [{ name: "Spellcasting", descriptions: [], frequencyGroups: [{ frequency: "will", spells: [{ name: "Light" }] }] }],
  });

  const open = async (user: User, options?: Parameters<typeof serveCatalog>[1]) => {
    const requests = serveCatalog([drake], options);
    render(`/compendium?entity=${drake.templateId}`);
    await startEditing(user, "Drake");
    return requests;
  };
  const save = async (user: User, requests: Requests) => {
    await user.click(toolbar().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(requests.puts).toHaveLength(1));
    return requests.puts[0].body.data;
  };

  test("one changed number goes out alone, without the spells, traits and actions the editor opened", async () => {
    const user = userEvent.setup();
    const requests = await open(user);
    await setAc(user, 13, 15);
    expect(await save(user, requests)).toEqual({ ac: 15 });
  });

  test("a field the GM cleared is sent as cleared", async () => {
    const user = userEvent.setup();
    const requests = await open(user);
    await user.click(details().getByRole("button", { name: /^Edit Type/ }));
    const type = within(await screen.findByRole("dialog", { name: /Edit Type/ }));
    await replaceText(user, type.getByRole("combobox", { name: "Creature type" }), "");
    await user.click(type.getByRole("button", { name: "Done" }));
    expect(await save(user, requests)).toEqual({ creatureType: null });
  });

  test("a changed action list keeps what the other actions leave", async () => {
    const user = userEvent.setup();
    const requests = await open(user);
    await user.click(details().getByRole("button", { name: /^Edit Name of Claw, Actions$/ }));
    await replaceText(user, details().getByRole("textbox", { name: /^Name of Claw, Actions$/ }), "Rake{Enter}");
    const data = await save(user, requests);
    expect(Object.keys(data)).toEqual(["actions"]);
    expect(data.actions).toMatchObject([{ name: "Rake", use: claw.use }, { name: "Bite", use: claw.use }]);
  });

  test("a change of settings alone sends no stat block", async () => {
    const user = userEvent.setup();
    const requests = await open(user);
    await setAc(user, 13, 15);
    await setAc(user, 15, 13);
    await user.click(details().getByRole("checkbox", { name: /death saves/ }));
    await user.click(toolbar().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(currentUrl()).toBe(`/compendium?entity=${drake.templateId}`));
    expect(requests.patches).toHaveLength(1);
    expect(requests.puts).toEqual([]);
  });
});

describe("printed lines after a save whose settings failed", () => {
  const ac = "12 (16 with barkskin)";
  const initiative = "+2 (12)";
  const warden = template(22, "Warden", { role: "npc", printedDetails: { ac, initiative, hp: "40" } });

  test.each([
    ["Armor Class", async (user: User) => {
      await user.click(details().getByRole("button", { name: `Edit Armor Class, ${ac}` }));
      await user.keyboard("{Control>}a{/Control}15{Enter}");
    }, { initiative, hp: "41" }, { ac: 12, printedDetails: { ac, initiative, hp: "41" } }],
    ["role", async (user: User) => {
      await user.click(details().getByRole("button", { name: /^Edit Type/ }));
      const type = within(await screen.findByRole("dialog", { name: /Edit Type/ }));
      await user.selectOptions(type.getByRole("combobox", { name: "Role" }), "pc");
      await user.click(type.getByRole("button", { name: "Done" }));
    }, undefined, { role: "npc", printedDetails: { ac, initiative, hp: "40" } }],
  ])("Undo of a changed %s sends the lines that save dropped", async (_, change, answered, sent) => {
    const user = userEvent.setup();
    // The answer's lines: what the server kept, with one that changed elsewhere meanwhile.
    const requests = serveCatalog([warden], { patchFailures: 1, putAnswers: [{ printedDetails: answered }] });
    render(`/compendium?entity=${warden.templateId}`);
    await startEditing(user, "Warden");
    await user.click(details().getByRole("checkbox", { name: /death saves/ }));
    await change(user);
    await user.click(toolbar().getByRole("button", { name: "Save" }));
    await details().findByRole("alert");

    await user.click(toolbar().getByRole("button", { name: "Undo" }));
    await user.click(toolbar().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(requests.puts).toHaveLength(2));
    expect(requests.puts[1].body.data).toEqual(sent);
  });
});
