import { act, createEvent, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { CampaignDTO } from "shared/DTO/campaigns/types.js";
import type { NoteDTO } from "shared/DTO/notes/types.js";
import { useCampaignSelection } from "src/app/contexts/CampaignSelectionContext.js";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import "src/test/noteText.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { NOTE_KEYS } from "../api/query/keys.js";
import { getCarriedCue, putDownCue } from "../services/cueCarry.js";
import { NoteView } from "./NoteView.js";

const path = "Session.md";
const pair = (words: string, close: string) => `%%ttrpg[%%${words}%%ttrpg] :: ${close}%%`;
const captain = pair("the captain", "creature:Bandit Captain|MM");
const potion = pair("a flask", "item:Potion of Healing");
const spark = pair("sparks", "spell:Seed Spark|HB");

const creature = (templateId: number, name: string, source: string, extra: object = {}) =>
  ({ templateId, name, role: "creature", creatureType: "humanoid", size: "medium", source, ...extra });
const spell = (id: number, name: string, source: string) =>
  ({ id, name, source, level: 1, school: "evocation", aliases: [], components: {}, classes: [], subclasses: [] });

/** The Compendium's side: what each campaign has, and every question asked of it. */
let asked: { family: string; campaignId: string | null; names: string[] }[];
let creatures: Record<string, ReturnType<typeof creature>[]>;
let spells: ReturnType<typeof spell>[];
let failing: Set<string>;
let hold: Promise<void> | undefined;

function vault(content: string) {
  const state = { file: { path, content, hash: "hash-0" } as NoteDTO, saves: [] as string[], isChanged: false };
  server.use(
    http.get("/api/notes/note", () => json(state.file)),
    http.put("/api/notes/note", async ({ request }) => {
      if (state.isChanged) return apiError(412, "The note changed");
      const body = new TextDecoder("utf-8", { ignoreBOM: true }).decode(await request.arrayBuffer());
      state.saves.push(body);
      state.file = { path, content: body, hash: `hash-${state.saves.length}` };
      return json(state.file);
    }),
  );
  return state;
}

beforeEach(() => {
  installLayoutApis();
  localStorage.clear();
  asked = [];
  failing = new Set();
  hold = undefined;
  creatures = { 1: [creature(1, "Bandit Captain", "MM"), creature(2, "Orc", "HB", { hidden: true, gm: { hidden: true } })], 2: [] };
  spells = [spell(3, "Seed Spark", "HB")];
  const resolver = (family: string, answer: (ref: { name: string; source?: string }, campaignId: string) => object) =>
    http.post(`/api/dnd5e/${family}/resolve`, async ({ request }) => {
      const { refs } = await request.json() as { refs: { name: string; source?: string }[] };
      const campaignId = new URL(request.url).searchParams.get("campaignId");
      asked.push({ family, campaignId, names: refs.map(ref => ref.name) });
      await hold;
      if (failing.has(family)) return apiError(500, "No answer");
      return json({ results: refs.map(ref => ({ ref, ...answer(ref, campaignId!) })) });
    });
  server.use(
    resolver("entities", (ref, campaignId) => {
      const fitting = creatures[campaignId]!.filter(({ name, source }) => name === ref.name && (!ref.source || source === ref.source));
      return { entity: fitting.length === 1 ? fitting[0] : null };
    }),
    resolver("items", ref => ({
      item: ref.name === "Potion of Healing"
        ? { id: 5, name: ref.name, kind: "concrete", origin: "official", source: "DMG", category: "potion", rarity: "common" } : null,
    })),
    http.get("/api/dnd5e/entities/summary", ({ request }) => {
      const campaignId = new URL(request.url).searchParams.get("campaignId")!;
      return json({ entities: [...creatures[campaignId]!, creature(9, "Bandit Hero", "", { role: "pc" })] });
    }),
    http.post("/api/dnd5e/entities/batch", () => apiError(500, "Sheet not read")),
    http.get("/api/dnd5e/items/rows", () => json({ items: [], total: 0, offset: 0, limit: null })),
    http.get("/api/dnd5e/items/:id", () => apiError(500, "Item not read")),
    http.get("/api/dnd5e/library/vocabulary", () => apiError(500, "No terms")),
    http.get("/api/dnd5e/spells", () => (failing.has("spells") ? apiError(500, "No spells") : json({ spells }))),
    http.get("/api/dnd5e/spells/:id", () => apiError(500, "Spell not read")),
  );
});
afterEach(() => {
  act(() => putDownCue());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const Page = () => {
  const { select } = useCampaignSelection();
  const [columns, setColumns] = useState(false);
  return (
    <>
      <button type="button" onClick={() => select(2)}>Other campaign</button>
      <NoteView path={path} notePaths={[path]} assetPaths={[]} twoColumns={columns} onToggleColumns={() => setColumns(!columns)} />
    </>
  );
};
function show(content: string, campaigns: CampaignDTO[] = [testCampaign({ id: 1 }), testCampaign({ id: 2, name: "Brine" })], chosen = true) {
  if (chosen) localStorage.setItem("ttrpg.lastCampaign.1", "1");
  const state = vault(content);
  return { state, user: userEvent.setup(), ...renderWithProviders(<Page />, { route: "/notes", user: testUser(), campaigns }) };
}
const words = (name: string | RegExp) => screen.findByRole("button", { name });

test("References of all kinds are looked up together, and a click or Enter shows the record's preview, runs nothing and is no cue.", async () => {
  const orc = pair("an orc", "creature:Orc|HB");
  const { user } = show(`Ask ${captain} and ${orc} for ${potion} with ${spark}.\n\n%%ttrpg Bells :: sfx:41%%\n`);
  await user.click(await words("the captain"));

  const preview = within(await screen.findByRole("dialog", { name: "Bandit Captain" }));
  expect(preview.getByRole("heading", { name: "Bandit Captain" })).toBeVisible();
  expect(preview.getByRole("link", { name: "Open in Compendium" })).toHaveAttribute("href", expect.stringContaining("/compendium?"));
  expect(asked.filter(({ family }) => family === "entities")).toEqual([{ family: "entities", campaignId: "1", names: ["Bandit Captain", "Orc"] }]);
  expect(asked).toHaveLength(2);
  expect(screen.getByText("1 cue")).toBeVisible();

  (await words("an orc")).focus();
  await user.keyboard("{Enter}");
  expect(within(await screen.findByRole("dialog", { name: "Orc" })).getByText("Hidden from players.")).toBeVisible();
  await user.click(await words("a flask"));
  expect(await screen.findByRole("dialog", { name: "Potion of Healing" })).toBeVisible();
  await user.click(await words("sparks"));
  expect(await screen.findByRole("dialog", { name: "Seed Spark" })).toBeVisible();
});

test("While it is looked up the words are plain; a record that is missing or not the only one says so and offers to choose again.", async () => {
  let answer = () => {};
  hold = new Promise(resolve => { answer = resolve; });
  spells.push(spell(4, "Seed Spark", "XHB"));
  const { user } = show(`Ask ${pair("the ghoul", "creature:Ghoul|MM")} for ${pair("a spark", "spell:Seed Spark")}.`);
  expect(await screen.findByText("the ghoul")).toBeVisible();
  await waitFor(() => expect(asked).toHaveLength(1));
  expect(screen.queryByRole("button", { name: /^the ghoul/ })).toBeNull();
  answer();

  await user.click(await words(/^the ghoul ?\(not found, or several fit\)$/));
  const preview = within(await screen.findByRole("dialog", { name: "Ghoul, MM" }));
  expect(preview.getByText("Not found, or several fit.")).toBeVisible();
  await user.click(preview.getByRole("button", { name: "Choose again" }));
  expect(await screen.findByRole("dialog", { name: "Choose again" })).toBeVisible();
  await user.keyboard("{Escape}");
  expect(await words(/^a spark ?\(not found, or several fit\)$/)).toBeVisible();
});

test.each([["creature", captain, "the captain", "entities"], ["spell", spark, "sparks", "spells"]])(
  "A failed look-up of a %s is not shown as missing, and Try again finds it with the preview still open.",
  async (_kind, reference, name, family) => {
    failing.add(family);
    const { user } = show(`Ask ${reference}.`);
    await user.click(await words(name));
    expect(await screen.findByRole("alert")).toHaveTextContent(/^Could not be looked up: No/);
    expect(screen.queryByText(/not found/i)).toBeNull();
    failing.clear();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("link", { name: "Open in Compendium" })).toBeVisible();
    expect(screen.getByRole("dialog")).toContainElement(document.activeElement as HTMLElement);
  },
);

test("Another campaign gets its own answer, and nothing of the one before stays on screen.", async () => {
  const { user } = show(`Ask ${captain}.`);
  await user.click(await words("the captain"));
  await screen.findByRole("dialog", { name: "Bandit Captain" });
  let answer = () => {};
  hold = new Promise(resolve => { answer = resolve; });
  await user.click(screen.getByRole("button", { name: "Other campaign" }));

  await waitFor(() => expect(asked.map(({ campaignId }) => campaignId)).toEqual(["1", "2"]));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("button", { name: "the captain" })).toBeNull();
  expect(screen.getByText("the captain")).toBeVisible();
  answer();
  expect(await words(/^the captain ?\(not found, or several fit\)$/)).toBeVisible();
});

test("Without a selected campaign it says that, and nothing is asked.", async () => {
  const { user } = show(`Ask ${captain}.`, undefined, false);
  await user.click(await words("the captain"));
  expect(screen.getByText("No campaign is selected, so this cannot be looked up.")).toBeVisible();
  expect(asked).toEqual([]);
});

test("A campaign list that cannot be read is a failed look-up, not a missing campaign, and Try again finds the record.", async () => {
  let isFailing = true;
  const { user } = show(`Ask ${captain}.`);
  server.use(http.get("/api/campaigns", () => (isFailing ? apiError(500, "No answer") : json({ campaigns: [testCampaign({ id: 1 })] }))));
  await user.click(await words("the captain"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not be looked up: No answer");
  expect(screen.queryByText(/No campaign is selected/)).toBeNull();
  isFailing = false;
  await user.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(asked).toHaveLength(1));
  await user.click(await words("the captain"));
  expect(await screen.findByRole("dialog", { name: "Bandit Captain" })).toBeVisible();
});

test("Choose again by keyboard writes only the record, other words only the words, and Remove leaves the words; Undo brings it back.", async () => {
  const source = `\uFEFFAsk ${captain}.\r\nThen ${spark}\r\n`;
  const { state, user } = show(source);
  await words("the captain");
  screen.getByRole("button", { name: "Choose again for the captain" }).focus();
  await user.keyboard("{Enter}");
  const search = await screen.findByRole("combobox", { name: "Search the Compendium" });
  expect(search).toHaveFocus();
  // Characters are no choice for a note.
  await user.clear(search);
  await user.type(search, "bandit h");
  expect(await screen.findByText("Nothing named “bandit h”.")).toBeVisible();
  await user.clear(search);
  await user.type(search, "orc");
  await screen.findByRole("option", { name: /Orc.*Creature · HB.*Hidden/, selected: true });
  await user.keyboard("{Enter}");
  const chosen = source.replace("creature:Bandit Captain|MM", "creature:Orc|HB");
  await waitFor(() => expect(state.saves).toEqual([chosen]));

  await user.click(await screen.findByRole("button", { name: "Edit words the captain" }));
  const field = await screen.findByRole("textbox", { name: "Words for Orc, HB" });
  await user.clear(field);
  await user.type(field, "50%{Enter}");
  expect(screen.getByRole("alert")).toHaveTextContent("The words cannot end with %. Nothing was changed.");
  await user.clear(field);
  await user.type(field, "Vane{Enter}");
  const reworded = chosen.replace("the captain", "Vane");
  await waitFor(() => expect(state.saves.at(-1)).toBe(reworded));

  await user.click(await screen.findByRole("button", { name: "Remove reference Vane" }));
  await waitFor(() => expect(state.saves.at(-1)).toBe(`\uFEFFAsk Vane.\r\nThen ${spark}\r\n`));
  await user.click(await screen.findByRole("button", { name: "Undo" }));
  await waitFor(() => expect(state.saves.at(-1)).toBe(reworded));
});

test("Two records a note could not tell apart are refused with the reason.", async () => {
  creatures[1]!.push(creature(7, "Orc", "HB"));
  const { state, user } = show(`Ask ${captain}.`);
  await words("the captain");
  await user.click(screen.getByRole("button", { name: "Choose again for the captain" }));
  const search = await screen.findByRole("combobox", { name: "Search the Compendium" });
  await user.clear(search);
  await user.type(search, "orc");
  await user.click((await screen.findAllByRole("option"))[0]!);
  expect(screen.getByRole("alert")).toHaveTextContent("Several records are called Orc, HB, so a note cannot name this one. Nothing was changed.");
  expect(state.saves).toEqual([]);
});

test("A change is refused when the note changed on disk, or a newer version was loaded under the open dialog.", async () => {
  const { state, user, queryClient } = show(`Ask ${captain}.`);
  await words("the captain");
  state.isChanged = true;
  await user.click(screen.getByRole("button", { name: "Remove reference the captain" }));
  expect(await screen.findByText("Note changed on disk. Your change was not saved.")).toBeVisible();

  state.isChanged = false;
  await user.click(screen.getByRole("button", { name: "Edit words the captain" }));
  const field = await screen.findByRole("textbox", { name: "Words for Bandit Captain, MM" });
  act(() => { queryClient.setQueryData<NoteDTO>(NOTE_KEYS.note(path), { path, content: `New. Ask ${captain}.`, hash: "newer" }); });
  await user.type(field, "!{Enter}");
  expect(await screen.findByText("Note changed on disk. Your change was not saved.")).toBeVisible();
  expect(state.saves).toEqual([]);
});

test("A dragged reference is no cue to other places, and a picked up one opens nothing and is not for the shelf.", async () => {
  const { user } = show(`Ask ${captain}.\n\n%%ttrpg-shelf Creak :: sfx:41%%\n`);
  const trigger = await words("the captain");
  const data = new Map<string, string>();
  const dataTransfer = { setData: (type: string, text: string) => data.set(type, text), get types() { return [...data.keys()]; }, effectAllowed: "" };
  const start = createEvent.dragStart(trigger);
  Object.defineProperty(start, "dataTransfer", { value: dataTransfer });
  fireEvent(trigger, start);
  expect([...data.keys()]).not.toContain("application/x-ttrpg-note-action");
  expect(data.get("text/plain")).toBe(captain);
  act(() => putDownCue());

  await user.click(screen.getByRole("button", { name: "Move reference the captain" }));
  expect(getCarriedCue()?.kind).toBe("reference");
  expect(screen.getByText("Click the words it should be on.")).toBeVisible();
  expect(screen.queryByRole("button", { name: /put.*shelf/i })).toBeNull();
  await user.click(await words("the captain"));
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("A heading keeps the words of a reference in the outline.", async () => {
  show(`# Ask ${captain}\n\ntext\n\n# End %%ttrpg Bells :: sfx:41%%\n`);
  const outline = within(await screen.findByRole("navigation", { name: "On this page" }));
  expect(outline.getByRole("button", { name: "Ask the captain" })).toBeVisible();
  expect(outline.getByRole("button", { name: "End" })).toBeVisible();
});
