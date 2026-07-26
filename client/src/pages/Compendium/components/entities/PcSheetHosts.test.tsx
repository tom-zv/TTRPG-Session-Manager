import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, expect, test, vi } from "vitest";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { PcSheetSocketEvents } from "shared/sockets/encounters/socketEvents.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { currentUrl, go, RouterProbe } from "src/test/routerProbe.js";
import { Compendium } from "../Compendium.js";
import { NERIS_IDS, legacyPc, nerisVoss } from "../pcSheet/testSupport/fixtures.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);

const campaign = testCampaign();
const npc: DnD5eEntityDetails = { ...legacyPc.entity, templateId: 105, name: "The Mayor", role: "npc", cr: "2" };
const pcId = nerisVoss.entity.templateId;
const url = `/compendium?entity=${pcId}`;

function serveCharacters(read: (id: number) => PcSheet | undefined = id => id === pcId ? nerisVoss : legacyPc) {
  const entities = [nerisVoss.entity, legacyPc.entity, npc];
  const summaries = entities.map(entity => ({ ...entity, gm: { hidden: false, libraryHidden: false } }));
  const requests: number[] = [];
  server.use(
    http.get("/api/dnd5e/entities/summary", () => json({ entities: summaries })),
    http.post("/api/dnd5e/entities/batch", async ({ request }) => {
      const { entityIds } = await request.json() as { entityIds: number[] };
      return json({ entities: entities.filter(entity => entityIds.includes(entity.templateId)) });
    }),
    http.get("/api/dnd5e/entities/mine", () => json({ entities: summaries.filter(entity => entity.role === "pc") })),
    http.get("/api/dnd5e/entities/mine/:id", ({ params }) => {
      const entity = entities.find(entry => entry.templateId === Number(params.id) && entry.role === "pc");
      return entity ? json({ entity }) : json({ message: "Not found" }, 404);
    }),
    http.get("/api/dnd5e/entities/:id", ({ params }) => json({ entity: entities.find(entity => entity.templateId === Number(params.id)) })),
    http.get("/api/dnd5e/entities/:id/pc-sheet", ({ params }) => {
      const id = Number(params.id);
      requests.push(id);
      const sheet = read(id);
      return sheet ? json(sheet) : json({ message: "Not found" }, 404);
    }),
    http.get("/api/dnd5e/spells", () => json({ spells: [] })),
  );
  return requests;
}

const renderCompendium = (route: string, isGm: boolean) => renderWithProviders(<><Compendium /><RouterProbe /></>, {
  route, user: testUser({ isGm }), campaigns: [campaign],
});

const sheet = (name = nerisVoss.entity.name) => screen.findByRole("article", { name: `${name} character sheet` });

beforeEach(() => {
  installLayoutApis();
  installMatchMedia(1280, { pointer: "coarse" });
  resetFakeSockets();
  fakeSocket("/encounter").autoAck(PcSheetSocketEvents.WATCH, () => ({ success: true }));
});

test("the GM gets a PC sheet and keeps a stat block for NPCs", async () => {
  const user = userEvent.setup();
  const reads = serveCharacters();
  renderCompendium(url, true);
  expect(await within(within(await sheet()).getByRole("region", { name: "Limited uses" })).findByRole("button", { name: "Restore one Magical Cunning use (pip 1)" })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Actions for Neris Voss" }));
  expect(screen.getByRole("menuitem", { name: "Edit stat block" })).toBeVisible();
  expect(screen.getByRole("menuitem", { name: "Hide from players in this campaign" })).toBeVisible();
  await go(`/compendium?entity=${npc.templateId}`);
  expect(await screen.findByRole("article", { name: npc.name })).toHaveTextContent("CR");
  expect(reads).not.toContain(npc.templateId);
});

test("Browse uses the reference reader and an explicit private link switches directly to My characters", async () => {
  const reads = serveCharacters();
  renderCompendium(`${url}&view=browse`, false);
  expect(await screen.findByRole("article", { name: nerisVoss.entity.name })).toBeVisible();
  expect(reads).toEqual([]);
  await go(url);
  expect(screen.getByRole("button", { name: "Browse" })).toHaveAttribute("aria-pressed", "true");
  expect(reads).toEqual([]);
  await go(`${url}&tab=play&view=mine`);
  expect(await sheet()).toBeVisible();
  expect(screen.getByRole("button", { name: "My characters" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("tab", { name: "Play" })).toHaveAttribute("aria-selected", "true");
  await userEvent.click(screen.getByRole("button", { name: "Actions for Neris Voss" }));
  expect(screen.getByRole("menuitem", { name: "Edit stat block" })).toBeVisible();
  expect(screen.queryByRole("menuitem", { name: /hide/i })).not.toBeInTheDocument();
  expect(reads).toContain(pcId);
});

test("a feature deep link selects its grant, tab changes replace history, and another entity clears sheet focus", async () => {
  serveCharacters();
  renderCompendium("/compendium?section=entities", true);
  await go(`${url}&tab=features&grant=${NERIS_IDS.magicalCunning}`);
  expect(await within(await sheet()).findByText(/Perform a 1-minute rite/)).toBeVisible();
  await userEvent.click(screen.getByRole("tab", { name: "Story" }));
  await waitFor(() => expect(currentUrl()).toBe(`${url}&tab=story`));
  await go(-1);
  await waitFor(() => expect(currentUrl()).toBe("/compendium?section=entities"));

  await go(`${url}&tab=features&grant=${NERIS_IDS.magicalCunning}`);
  const other = await screen.findByRole("option", { name: /^Old Bram/ });
  await act(() => void fireEvent.mouseDown(other));
  expect(await within(await sheet("Old Bram")).findByRole("tab", { name: "Play" })).toHaveAttribute("aria-selected", "true");
  await waitFor(() => expect(currentUrl()).toBe(`/compendium?entity=${legacyPc.entity.templateId}`));
  await go(`${url}&tab=bogus&grant=${NERIS_IDS.magicalCunning}`);
  expect(await within(await sheet()).findByRole("tab", { name: "Play" })).toHaveAttribute("aria-selected", "true");
  await waitFor(() => expect(currentUrl()).toBe(url));
});

test("a notification reauthorizes a cached sheet and removes the private view when access is revoked", async () => {
  let allowed = true;
  serveCharacters(() => allowed ? nerisVoss : undefined);
  renderCompendium(`${url}&view=mine`, false);
  expect(await within(await sheet()).findByRole("button", { name: /Hit points.*Edit vitals/i })).toBeEnabled();
  allowed = false;
  act(() => fakeSocket("/encounter").serverEmit(PcSheetSocketEvents.CHANGED, { reason: "sheet" }));
  expect(await screen.findByText("This character is not available to you.")).toBeVisible();
  expect(screen.queryByRole("article", { name: /character sheet/ })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Actions for Neris Voss" })).not.toBeInTheDocument();
});

test("a first sheet read denied by the server shows the unavailable view", async () => {
  serveCharacters(() => undefined);
  renderCompendium(url, true);
  expect(await screen.findByText("This character is not available to you.")).toBeVisible();
  expect(screen.queryByRole("article", { name: /character sheet/ })).not.toBeInTheDocument();
});

test.each([true, false])("an option deep link opens the Options reader with authoring only for the GM (isGm=%s)", async isGm => {
  const { arcaneStudies: option } = await import("../pcSheet/testSupport/catalogFixtures.js");
  server.use(
    http.get("/api/dnd5e/pc-options", () => json({ rows: [option], total: 1, offset: 0, limit: 25 })),
    http.get(`/api/dnd5e/pc-options/${option.id}`, () => json(option)),
  );
  renderCompendium(`/compendium?option=${option.id}`, isGm);
  expect(await screen.findByText("Study two traditions and two spells.")).toBeVisible();
  expect(screen.getByRole("tab", { name: "Options" })).toHaveAttribute("aria-selected", "true");
  expect(screen.getByRole("button", { name: /Arcane Studies.*Feat/i })).toHaveAttribute("aria-current", "true");
  expect(Boolean(screen.queryByRole("button", { name: "New option" }))).toBe(isGm);
});

test("the GM saves a legacy stat block through its existing PUT and the PC reader reloads the result", async () => {
  const user = userEvent.setup();
  let canonical = legacyPc;
  const reads = serveCharacters(id => id === legacyPc.entity.templateId ? canonical : undefined);
  const puts: unknown[] = [];
  server.use(http.put(`/api/dnd5e/entities/${legacyPc.entity.templateId}`, async ({ request }) => {
    const body = await request.json() as { data: Partial<DnD5eEntityDetails> };
    puts.push(body);
    canonical = { ...legacyPc, entity: { ...legacyPc.entity, ...body.data }, revisions: { ...legacyPc.revisions, build: 1 } };
    return json({ entity: canonical.entity });
  }));
  renderCompendium(`/compendium?entity=${legacyPc.entity.templateId}`, true);
  expect(await sheet(legacyPc.entity.name)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Actions for Old Bram" }));
  expect(screen.getByRole("menuitem", { name: "Edit build" })).toBeVisible();
  await user.click(screen.getByRole("menuitem", { name: "Edit stat block" }));
  const editor = within(screen.getByLabelText("Entity details"));
  await user.click(editor.getByRole("button", { name: "Edit Name, Old Bram" }));
  await user.keyboard("Bram at the Ford{Enter}");
  const beforeSave = reads.length;
  await user.click(editor.getByRole("button", { name: "Save" }));
  expect(await sheet("Bram at the Ford")).toBeVisible();
  expect(puts).toEqual([{ data: expect.objectContaining({ name: "Bram at the Ford" }) }]);
  expect(reads.length).toBeGreaterThan(beforeSave);
});

test("10-R2: closing the owner's narrow reader keeps an unsaved stat-block draft", async () => {
  installMatchMedia(390, { pointer: "coarse" });
  const user = userEvent.setup();
  serveCharacters();
  renderCompendium(`${url}&view=mine`, false);
  const dialog = within(await screen.findByRole("dialog", { name: nerisVoss.entity.name }));
  await user.click(await dialog.findByRole("button", { name: "Actions for Neris Voss" }));
  await user.click(screen.getByRole("menuitem", { name: "Edit stat block" }));
  await user.click(await dialog.findByRole("button", { name: "Edit Name, Neris Voss" }));
  await user.keyboard("Neris the Bold{Enter}");
  expect(await dialog.findByRole("button", { name: "Edit Name, Neris the Bold" })).toBeVisible();

  await user.click(dialog.getByRole("button", { name: "Close" }));
  // The reader stays on the editor, as before PC hosts: the editor's own Cancel or Save leaves it.
  const reader = within(await screen.findByRole("dialog", { name: nerisVoss.entity.name }));
  expect(await reader.findByRole("button", { name: "Edit Name, Neris the Bold" })).toBeVisible();
  expect(reader.getByRole("button", { name: "Save" })).toBeVisible();
});

test("10-R3: a player's return to Options reads the catalog again and never shows a since-hidden option", async () => {
  const user = userEvent.setup();
  const { arcaneStudies: option } = await import("../pcSheet/testSupport/catalogFixtures.js");
  serveCharacters();
  let visible = true;
  let held: Promise<void> | null = null;
  const reads = { list: 0, detail: 0 };
  server.use(
    http.get("/api/dnd5e/pc-options", async () => {
      reads.list++;
      const answer = json({ rows: visible ? [option] : [], total: visible ? 1 : 0, offset: 0, limit: 25 });
      await held;
      return answer;
    }),
    http.get(`/api/dnd5e/pc-options/${option.id}`, async () => {
      reads.detail++;
      const answer = visible ? json(option) : json({ message: "Not found" }, 404);
      await held;
      return answer;
    }),
  );
  renderCompendium(`/compendium?option=${option.id}`, false);
  expect(await screen.findByText("Study two traditions and two spells.")).toBeVisible();
  const before = { ...reads };

  await user.click(screen.getByRole("tab", { name: "Spells" }));
  // The GM hides the option in another browser while the player reads spells.
  visible = false;
  let release = () => {};
  held = new Promise(resolve => { release = resolve; });
  await user.click(screen.getByRole("tab", { name: "Options" }));
  // While the fresh reads are in flight, the old answer is not shown.
  await waitFor(() => expect(reads.list).toBeGreaterThan(before.list));
  expect(screen.queryByText("Study two traditions and two spells.")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Arcane Studies/i })).not.toBeInTheDocument();

  act(() => release());
  await waitFor(() => expect(reads.detail).toBeGreaterThan(before.detail));
  await act(async () => {});
  expect(screen.queryByText("Study two traditions and two spells.")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Arcane Studies/i })).not.toBeInTheDocument();
});

test("10-R1: Back or a link that leaves a dirty build asks first; declining keeps the draft and the URL", async () => {
  const user = userEvent.setup();
  serveCharacters();
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  renderCompendium("/compendium?section=entities", true);
  await go(url);
  expect(await sheet()).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Actions for Neris Voss" }));
  await user.click(screen.getByRole("menuitem", { name: "Edit build" }));
  const notes = await screen.findByRole("textbox", { name: "Progression notes" });
  // The split pane cancels the press that would focus it; focus it directly.
  act(() => notes.focus());
  await user.type(notes, "Training soon.", { skipClick: true });

  // Back to the bare section: declined, so the draft stays and the URL returns to it.
  await go(-1);
  await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(currentUrl()).toBe(url));
  expect(screen.getByRole("textbox", { name: "Progression notes" })).toHaveValue("Training soon.");

  // A link to another entity: declined the same way.
  await go(`/compendium?entity=${legacyPc.entity.templateId}`);
  await waitFor(() => expect(confirm).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(currentUrl()).toBe(url));
  expect(screen.getByRole("textbox", { name: "Progression notes" })).toHaveValue("Training soon.");

  // Accepted: the link is followed.
  confirm.mockReturnValue(true);
  await go(`/compendium?entity=${legacyPc.entity.templateId}`);
  expect(await sheet("Old Bram")).toBeVisible();
  expect(confirm).toHaveBeenCalledTimes(3);
  expect(currentUrl()).toBe(`/compendium?entity=${legacyPc.entity.templateId}`);
  expect(screen.queryByRole("form", { name: "Edit build" })).not.toBeInTheDocument();
  confirm.mockRestore();
});

test("A-1: finishing a rest inside the narrow reader sends the rest command and keeps the reader open", async () => {
  installMatchMedia(390, { pointer: "coarse" });
  const user = userEvent.setup();
  serveCharacters();
  const commands: unknown[] = [];
  server.use(
    http.post(`/api/dnd5e/entities/${pcId}/pc-sheet/commands`, async ({ request }) => {
      const body = await request.json();
      commands.push(body);
      return json(nerisVoss);
    }),
  );

  renderCompendium(`${url}&view=mine`, false);
  const reader = within(await screen.findByRole("dialog", { name: nerisVoss.entity.name }));
  await user.click(await reader.findByRole("button", { name: "Short rest" }));

  const restDialog = within(await screen.findByRole("dialog", { name: "Short rest" }));
  await user.click(restDialog.getByRole("button", { name: "Finish short rest" }));

  await waitFor(() => expect(commands).toEqual([
    expect.objectContaining({ kind: "rest", rest: expect.objectContaining({ kind: "short" }) }),
  ]));
  expect(screen.queryByRole("dialog", { name: "Short rest" })).not.toBeInTheDocument();
  expect(screen.getByRole("dialog", { name: nerisVoss.entity.name })).toBeInTheDocument();
});
