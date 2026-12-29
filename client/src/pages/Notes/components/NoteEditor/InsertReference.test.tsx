import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, expect, test } from "vitest";
import type { NoteTreeDTO } from "shared/DTO/notes/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { noteSelection, noteText, selectNoteText } from "src/test/noteText.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { Notes } from "../Notes.js";

const path = "Session 3.md";
const tree: NoteTreeDTO = { configured: true, vaultId: "fixture-vault", truncated: false, notes: [{ path }], assets: [], pdfs: [] };
const creature = (templateId: number, name: string, source: string, role = "creature") =>
  ({ templateId, name, role, source, hp: 7, size: "medium", featuredNpc: false, imported: true, locallyEdited: false });
const captain = "%%ttrpg[%%the captain%%ttrpg] :: creature:Bandit Captain|MM%%";

let file: { path: string; content: string; hash: string };
let saves: string[];

beforeEach(() => {
  installLayoutApis();
  installMatchMedia(1280);
  localStorage.clear();
  localStorage.setItem("ttrpg:notes:autosave", "off");
  saves = [];
  server.use(
    http.get("/api/notes/tree", () => json(tree)),
    http.get("/api/notes/note", () => json(file)),
    http.put("/api/notes/note", async ({ request }) => {
      saves.push(new TextDecoder("utf-8", { ignoreBOM: true }).decode(await request.arrayBuffer()));
      file = { ...file, content: saves.at(-1)!, hash: `hash-${saves.length}` };
      return json(file);
    }),
    http.get("/api/dnd5e/entities/summary", () => json({ entities: [
      creature(1, "Bandit Captain", "MM"), creature(2, "Vane; the Red", "HB", "npc"), creature(3, "Orc", "MM"), creature(4, "Bandit Hero", "", "pc"),
    ] })),
    http.get("/api/dnd5e/spells", () => json({ spells: [{ id: 5, name: "Banishment", level: 4, source: "PHB", aliases: [] }] })),
    http.get("/api/dnd5e/items/rows", () => json({
      items: [{ id: 6, name: "Bandolier", kind: "concrete", origin: "official", source: "DMG", category: "gear", rarity: "none" }],
      total: 1, offset: 0, limit: null,
    })),
    http.post("/api/dnd5e/entities/resolve", async ({ request }) =>
      json({ results: (await request.json() as { refs: object[] }).refs.map(ref => ({ ref, entity: null })) })),
  );
});

async function edit(content: string, at: number, end = at, campaigns = [testCampaign()]) {
  const user = userEvent.setup();
  file = { path, content, hash: "hash-0" };
  renderWithProviders(<Notes />, { route: "/notes?note=Session+3.md", user: testUser(), campaigns });
  await user.click(await screen.findByRole("button", { name: "Edit" }));
  const text = await screen.findByRole("textbox", { name: "Note text" });
  selectNoteText(text, at, end);
  return { user, text };
}
const search = () => screen.findByRole("combobox", { name: "Search the Compendium" });

test("By keyboard alone the selected words refer to a creature as one undo step, and every other byte is saved as it was.", async () => {
  const source = "\uFEFF# Night\r\n\r\nAsk the captain now.\r\n";
  const shown = "# Night\n\nAsk the captain now.\n";
  const at = shown.indexOf("the captain");
  const { user, text } = await edit(source, at, at + "the captain ".length);
  await user.keyboard("{Alt>}k{/Alt}");

  expect(screen.getByText("For the words “the captain”")).toBeVisible();
  const field = await search();
  expect(field).toHaveFocus();
  await user.clear(field);
  await user.keyboard("ban");
  // Creatures, spells and items of one name rank as in Ctrl+K; a player character is not there.
  await waitFor(() => expect(screen.getAllByRole("option").map(option => option.textContent)).toEqual([
    "Bandit CaptainCreature · MM", "BanishmentSpell · Level 4 · PHB", "BandolierItem · Gear · DMG",
  ]));
  await user.keyboard("{Enter}");

  expect(screen.queryByRole("dialog")).toBeNull();
  expect(noteText(text)).toBe(shown.replace("the captain", captain));
  await waitFor(() => expect(text).toHaveFocus());
  await user.keyboard("{Control>}z{/Control}");
  expect(noteText(text)).toBe(shown);
  await user.keyboard("{Control>}y{/Control}{Control>}s{/Control}");
  await waitFor(() => expect(saves).toEqual([source.replace("the captain", captain)]));
});

test("From the Insert menu a spell's own name goes in at the caret; a name no note can hold is refused.", async () => {
  const { user, text } = await edit("Cast .", 5);
  await user.click(screen.getByRole("button", { name: "Insert" }));
  const names = within(screen.getByRole("group", { name: "Insert commands" })).getAllByRole("button").map(button => button.getAttribute("aria-label"));
  expect(names).toEqual(["Insert round", "Insert picture or PDF", "From the Compendium…", "Insert table", "Insert template", "Copy open tasks…", "Recap of a fight…"]);
  await user.click(screen.getByRole("button", { name: "From the Compendium…" }));
  await search();
  await user.keyboard("vane");
  await user.click(await screen.findByRole("option", { name: /Vane/ }));
  expect(screen.getByRole("alert")).toHaveTextContent(/;.*Nothing was changed\./);
  expect(noteText(text)).toBe("Cast .");

  await user.clear(await search());
  await user.keyboard("banish");
  await user.click(await screen.findByRole("option", { name: /Banishment/ }));
  const written = "Cast %%ttrpg[%%Banishment%%ttrpg] :: spell:Banishment|PHB%%";
  expect(noteText(text)).toBe(`${written}.`);
  expect(noteSelection(text)).toEqual([written.length, written.length]);
});

test.each([
  ["code", "```\nabc\n```", 5],
  ["properties", "---\na: b\n---\n", 6],
  ["a comment", "a %%secret%% b", 6],
  ["another reference", `Ask ${captain}`, 18],
])("In %s the entry says why nothing can go there, and the shortcut opens nothing.", async (_where, content, at) => {
  const { user, text } = await edit(content, at);
  await user.keyboard("{Alt>}k{/Alt}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("alert")).toHaveTextContent("Nothing was inserted.");
  await user.click(screen.getByRole("button", { name: "Insert" }));
  expect(screen.getByRole("button", { name: "From the Compendium…" })).toHaveAttribute("aria-disabled", "true");
  expect(noteText(text)).toBe(content);
});

test("At a reference the editor offers another record, other words and Remove, and says what a chip refers to.", async () => {
  const content = `Ask ${captain} now.`;
  const { user, text } = await edit(content, 0);
  expect(await screen.findByTitle("Refers to the creature Bandit Captain, MM. Click to show its text.")).toHaveTextContent("Bandit Captain");
  selectNoteText(text, 10);
  await user.keyboard("{Alt>}{Enter}{/Alt}");
  expect(screen.getByRole("dialog", { name: "Choose again" })).toBeVisible();
  const field = await search();
  expect(field).toHaveValue("Bandit Captain");
  await user.clear(field);
  await user.keyboard("orc");
  await screen.findByRole("option", { name: /Orc/ });
  await user.keyboard("{Enter}");
  const orc = content.replace("Bandit Captain", "Orc");
  expect(noteText(text)).toBe(orc);

  await user.click(within(screen.getByRole("group", { name: "Reference to Orc" })).getByRole("button", { name: "Edit words" }));
  const words = screen.getByRole("textbox", { name: "Words for Orc, MM" });
  await user.clear(words);
  await user.type(words, "Vane{Enter}");
  expect(noteText(text)).toBe(orc.replace("the captain", "Vane"));

  await user.click(within(screen.getByRole("group", { name: "Reference to Orc" })).getByRole("button", { name: "Remove" }));
  expect(noteText(text)).toBe("Ask Vane now.");
  await user.keyboard("{Control>}z{/Control}");
  expect(noteText(text)).toBe(orc.replace("the captain", "Vane"));
});

test("Without a campaign the picker says so and lists nothing.", async () => {
  const { user } = await edit("Ask", 3, 3, []);
  await user.keyboard("{Alt>}k{/Alt}");
  await search();
  await user.keyboard("banish");
  expect(screen.getByText("Select a campaign first. Its Compendium is what a note can refer to.")).toBeVisible();
  expect(screen.queryByRole("option")).toBeNull();
});

test("When the campaigns cannot be read the picker says that, and Try again fills it.", async () => {
  let isFailing = true;
  const opened = edit("Ask him.\n", 4);
  server.use(http.get("/api/campaigns", () => (isFailing ? apiError(500, "No answer") : json({ campaigns: [testCampaign()] }))));
  const { user } = await opened;
  await user.keyboard("{Alt>}k{/Alt}");
  await user.type(await search(), "bandit cap");
  expect(await screen.findByText(/^Could not load your campaigns/)).toBeVisible();
  expect(screen.queryByText(/Select a campaign first/)).toBeNull();
  isFailing = false;
  await user.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("option", { name: /Bandit Captain/ })).toBeVisible();
  expect(await search()).toHaveFocus();
});
