import type { ReactNode } from "react";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, test, vi, type MockInstance } from "vitest";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { PcBuildSave, PcSheet } from "shared/DTO/pcSheets/types.js";
import { PcSheetSocketEvents } from "shared/sockets/encounters/socketEvents.js";
import { toEffectRow } from "shared/DTO/effects/library.js";
import { useCampaignSelection } from "src/app/contexts/CampaignSelectionContext.js";
import { installLayoutApis, installMatchMedia, setViewportWidth } from "src/test/fakes/matchMedia.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { ITEM_LISTS, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { currentUrl, go, RouterProbe } from "src/test/routerProbe.js";
import { PlayerEncounter } from "src/pages/EncounterManager/components/PlayerEncounter.js";
import { MY_CHARACTER_KEYS } from "../../api/query/myCharacterKeys.js";
import { Compendium } from "../Compendium.js";
import { NERIS_IDS, newPc, nerisVoss, reprojectSheet, withGrantedLevel } from "../pcSheet/testSupport/fixtures.js";
import { deferred } from "../pcSheet/testSupport/renderSheet.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);

const campaign = testCampaign();
const npc: DnD5eEntityDetails = { ...newPc.entity, templateId: 105, name: "The Mayor", role: "npc", cr: "2" };
const pcId = nerisVoss.entity.templateId;
const url = `/compendium?entity=${pcId}`;

function serveCharacters(read: (id: number) => PcSheet | undefined = id => id === pcId ? nerisVoss : newPc) {
  const entities = [nerisVoss.entity, newPc.entity, npc];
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
    http.get(ITEM_LISTS, () => json({ items: [] })),
    http.get("/api/dnd5e/spells", () => json({ spells: [] })),
  );
  return requests;
}

const renderCompendium = (route: string, isGm: boolean) => renderWithProviders(<><Compendium /><RouterProbe /></>, {
  route, user: testUser({ isGm }), campaigns: [campaign],
});

const brine = testCampaign({ id: 2, name: "Brine" });
/** The shell's campaign menu, reduced to the selected campaign and one button per campaign. */
const CampaignMenu = () => {
  const { campaigns, selected, select } = useCampaignSelection();
  return (
    <fieldset aria-label={`Campaign ${selected?.name}`}>
      {campaigns?.map(({ id, name }) => <button key={id} type="button" onClick={() => select(id)}>Switch to {name}</button>)}
    </fieldset>
  );
};

const sheet = (name = nerisVoss.entity.name) => screen.findByRole("article", { name: `${name} character sheet` });

/** A player's full-screen sheet on a phone. */
const mobileScreen = () => document.querySelector<HTMLElement>("[data-sheet-screen]");

beforeEach(() => {
  installLayoutApis();
  installMatchMedia(1280, { pointer: "coarse" });
  resetFakeSockets();
  fakeSocket("/encounter").autoAck(PcSheetSocketEvents.WATCH, () => ({ success: true }));
});

test("the GM gets a PC sheet that edits the build, and keeps a stat block for NPCs", async () => {
  const user = userEvent.setup();
  const reads = serveCharacters();
  renderCompendium(url, true);
  // Let the session, campaign and entity resolve before querying the first sheet's accessibility tree.
  await waitFor(() => expect(reads).toContain(pcId));
  expect(await within(within(await sheet()).getByRole("region", { name: "Actions" })).findByRole("button", { name: "Restore one Magical Cunning use (pip 1)" })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Actions for Neris Voss" }));
  expect(screen.getByRole("menuitem", { name: "Build" })).toBeVisible();
  expect(screen.queryByRole("menuitem", { name: /^Edit$|stat block/ })).not.toBeInTheDocument();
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
  expect(screen.getByRole("menuitem", { name: "Build" })).toBeVisible();
  expect(screen.queryByRole("menuitem", { name: /hide/i })).not.toBeInTheDocument();
  expect(reads).toContain(pcId);
});

test("a feature deep link selects its feature, tab changes replace history, and another entity clears sheet focus", async () => {
  serveCharacters();
  renderCompendium("/compendium?section=entities", true);
  await go(`${url}&tab=features&feature=${NERIS_IDS.magicalCunning}`);
  expect(await within(await sheet()).findByText(/Perform a 1-minute rite/)).toBeVisible();
  await userEvent.click(screen.getByRole("tab", { name: "Story" }));
  await waitFor(() => expect(currentUrl()).toBe(`${url}&tab=story`));
  await go(-1);
  await waitFor(() => expect(currentUrl()).toBe("/compendium?section=entities"));

  await go(`${url}&tab=features&feature=${NERIS_IDS.magicalCunning}`);
  const other = await screen.findByRole("option", { name: /^Old Bram/ });
  await act(() => void fireEvent.mouseDown(other));
  expect(await within(await sheet("Old Bram")).findByRole("tab", { name: "Play" })).toHaveAttribute("aria-selected", "true");
  await waitFor(() => expect(currentUrl()).toBe(`/compendium?entity=${newPc.entity.templateId}`));
  await go(`${url}&tab=bogus&feature=${NERIS_IDS.magicalCunning}`);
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
  const usageReads: string[] = [];
  server.use(
    http.get("/api/dnd5e/pc-options", () => json({ rows: [option], total: 1, offset: 0, limit: 25 })),
    http.get(`/api/dnd5e/pc-options/${option.id}`, () => json(option)),
    // The Spells tab stays mounted behind the Options reader.
    http.get("/api/dnd5e/spells", () => json({ spells: [] })),
  );
  // What carries an option is GM-only; only the GM's authoring view reads it. A player read has no
  // handler, so one sent even after the checks below fails this case.
  if (isGm) server.use(http.get(`/api/dnd5e/pc-options/${option.id}/usage`, ({ request }) => {
    usageReads.push(new URL(request.url).search);
    return json({ entities: [], items: [], spells: [], options: [], characters: [] });
  }));
  renderCompendium(`/compendium?option=${option.id}`, isGm);
  expect(await screen.findByText("Study two traditions and two spells.")).toBeVisible();
  expect(screen.getByRole("tab", { name: "Options" })).toHaveAttribute("aria-selected", "true");
  expect(screen.getByRole("button", { name: /Arcane Studies.*Feat/i })).toHaveAttribute("aria-current", "true");
  expect(Boolean(screen.queryByRole("button", { name: "New option" }))).toBe(isGm);
  await waitFor(() => expect(usageReads).toEqual(isGm ? ["?campaignId=1"] : []));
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
  const confirm = vi.spyOn(window, "confirm");
  renderCompendium("/compendium?section=entities", true);
  await go(url);
  expect(await sheet()).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Actions for Neris Voss" }));
  await user.click(screen.getByRole("menuitem", { name: "Build" }));
  // Details opens collapsed to its sections (design §7).
  await user.click(await screen.findByRole("button", { name: "Basics" }));
  const notes = await screen.findByRole("textbox", { name: "Progression notes" });
  // The split pane cancels the press that would focus it; focus it directly.
  act(() => notes.focus());
  await user.type(notes, "Training soon.", { skipClick: true });
  const question = () => within(screen.getByRole("group", { name: "Discard unsaved build changes?" }));

  // Back to the bare section: declined, so the draft stays and the URL returns to it.
  await go(-1);
  await user.click(question().getByRole("button", { name: "Keep editing" }));
  await waitFor(() => expect(currentUrl()).toBe(url));
  expect(screen.getByRole("textbox", { name: "Progression notes" })).toHaveValue("Training soon.");

  // A link to another entity: declined the same way.
  await go(`/compendium?entity=${newPc.entity.templateId}`);
  await user.click(question().getByRole("button", { name: "Keep editing" }));
  await waitFor(() => expect(currentUrl()).toBe(url));
  expect(screen.getByRole("textbox", { name: "Progression notes" })).toHaveValue("Training soon.");

  // Accepted: the link is followed.
  await go(`/compendium?entity=${newPc.entity.templateId}`);
  await user.click(question().getByRole("button", { name: "Discard changes" }));
  expect(await sheet("Old Bram")).toBeVisible();
  expect(currentUrl()).toBe(`/compendium?entity=${newPc.entity.templateId}`);
  expect(screen.queryByRole("form", { name: "Build" })).not.toBeInTheDocument();
  expect(confirm).not.toHaveBeenCalled();
  confirm.mockRestore();
});

test.each(["Back", "Escape"])("the narrow sheet returns focus to its chip on %s, leaving the sheet open", async exit => {
  installMatchMedia(390, { pointer: "coarse" });
  const user = userEvent.setup();
  serveCharacters(() => withGrantedLevel(nerisVoss, 7));
  server.use(http.get("/api/dnd5e/pc-options", () => json({ rows: [], total: 0, offset: 0, limit: 25 })));
  renderCompendium(`${url}&view=mine`, false);
  await sheet();
  const reader = within(mobileScreen()!);
  const chip = { name: /^Level up/ };
  await user.click(await reader.findByRole("button", chip));
  const back = await reader.findByRole("button", { name: "Back to sheet" });
  expect(back).toHaveFocus();
  await user.click(reader.getByRole("button", { name: "Take this level in another class…" }));
  expect(await screen.findByRole("dialog", { name: "Take this level in another class" })).toBeVisible();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog", { name: "Take this level in another class" })).toBeNull();
  // The dialog hands focus back a tick after it closes.
  await waitFor(() => expect(reader.getByRole("button", { name: "Take this level in another class…" })).toHaveFocus());
  expect(back).toBeVisible();
  if (exit === "Back") await user.click(back);
  else await user.keyboard("{Escape}");
  expect(await reader.findByRole("button", chip)).toHaveFocus();
  expect(screen.getByRole("article", { name: `${nerisVoss.entity.name} character sheet` })).toBeVisible();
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
  await sheet();
  await user.click(within(mobileScreen()!).getByRole("button", { name: "Short rest" }));

  const restDialog = within(await screen.findByRole("dialog", { name: "Short rest" }));
  await user.click(restDialog.getByRole("button", { name: "Finish short rest" }));

  await waitFor(() => expect(commands).toEqual([
    expect.objectContaining({ kind: "rest", rest: expect.objectContaining({ kind: "short" }) }),
  ]));
  expect(screen.queryByRole("dialog", { name: "Short rest" })).not.toBeInTheDocument();
  expect(screen.getByRole("article", { name: `${nerisVoss.entity.name} character sheet` })).toBeInTheDocument();
});

describe("leaving a build editor with unsaved changes", () => {
  let confirm: MockInstance<(message?: string) => boolean>;
  beforeEach(() => {
    confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  });
  afterEach(() => confirm.mockRestore());

  const bramUrl = `/compendium?entity=${newPc.entity.templateId}`;
  const notes = () => screen.getByRole("textbox", { name: "Progression notes" });
  const editor = () => screen.queryByRole("form", { name: "Build" });
  const row = (name: string) => screen.getByRole("option", { name: new RegExp(`^${name}`) });
  // In the split pane jsdom presses land on the separator: press rows with their mousedown.
  const press = (element: HTMLElement) => act(() => void fireEvent.mouseDown(element));
  const sectionTab = (name: string) => within(screen.getByRole("tablist", { name: "Compendium sections" })).getByRole("tab", { name });

  /** Opens Neris Voss's build from her sheet's actions and, unless `clean`, leaves an unsaved note. */
  async function openBuild(user: ReturnType<typeof userEvent.setup>, { clean = false } = {}) {
    await user.click(screen.getByRole("button", { name: "Actions for Neris Voss" }));
    await user.click(screen.getByRole("menuitem", { name: "Build" }));
    // Details opens collapsed to its sections (design §7).
    await user.click(await screen.findByRole("button", { name: "Basics" }));
    const box = await screen.findByRole("textbox", { name: "Progression notes" });
    if (clean) return;
    // The split pane cancels the press that would focus it; focus it directly.
    act(() => box.focus());
    await user.paste("Training soon.");
  }

  /** The GM on Neris Voss's sheet, reached by a link from the bare section so Back has somewhere to go. */
  async function gmOnSheet() {
    serveCharacters();
    renderCompendium("/compendium?section=entities", true);
    await go(url);
    expect(await sheet()).toBeVisible();
  }

  const unsavedBar = () => screen.queryByRole("region", { name: "Unsaved changes" });
  const resume = () => within(unsavedBar()!).getByRole("button", { name: "Resume" });
  const discardMayor = () => within(unsavedBar()!).getByRole("button", { name: "Discard" });

  /** The GM on Neris Voss's sheet, with a renamed creature waiting in the unsaved bar, `saving` or not. */
  async function mayorWaits(user: ReturnType<typeof userEvent.setup>, { saving = false } = {}) {
    serveCharacters();
    renderCompendium(`/compendium?entity=${npc.templateId}`, true);
    await user.click(await screen.findByRole("button", { name: `Actions for ${npc.name}` }));
    await user.click(screen.getByRole("menuitem", { name: "Edit" }));
    // The inline editor opens with its text selected, so typing replaces it.
    await user.click(await screen.findByRole("button", { name: `Edit Name, ${npc.name}` }));
    await user.keyboard("The Old Mayor{Enter}");
    if (saving) await user.click(screen.getByRole("button", { name: "Save" }));
    press(row("Neris Voss"));
    expect(await sheet()).toBeVisible();
    expect(resume()).toBeVisible();
  }

  const expectMayorResumed = async () => {
    expect(await screen.findByRole("button", { name: "Edit Name, The Old Mayor" })).toBeVisible();
    await waitFor(() => expect(currentUrl()).toBe(`/compendium?entity=${npc.templateId}&edit=1`));
    expect(editor()).not.toBeInTheDocument();
  };

  const question = () => screen.queryByRole("group", { name: "Discard unsaved build changes?" });

  /** Leaves by `how` and answers the build editor's own question, which takes focus on its safe choice. */
  async function leave(how: () => unknown, answer: "discard" | "keep") {
    await how();
    const asked = within(await screen.findByRole("group", { name: "Discard unsaved build changes?" }));
    expect(asked.getByText(`Discard unsaved build changes to ${nerisVoss.entity.name}?`)).toBeVisible();
    expect(asked.getByRole("button", { name: "Keep editing" })).toHaveFocus();
    await userEvent.click(asked.getByRole("button", { name: answer === "discard" ? "Discard changes" : "Keep editing" }));
    expect(question()).not.toBeInTheDocument();
    expect(confirm).not.toHaveBeenCalled();
  }

  const expectStillEditing = async () => {
    await waitFor(() => expect(currentUrl()).toBe(url));
    expect(notes()).toHaveValue("Training soon.");
  };

  describe("from another page, where the editor is not mounted", () => {
    const fight = "/encounter-manager/1/1";
    const dialog = () => screen.queryByRole("dialog", { name: "Discard unsaved build changes?" });
    const answerDialog = async (name: "Discard changes" | "Keep editing") => {
      const asked = within(await screen.findByRole("dialog", { name: "Discard unsaved build changes?" }));
      expect(asked.getByText(`Discard unsaved build changes to ${nerisVoss.entity.name}?`)).toBeVisible();
      await userEvent.click(asked.getByRole("button", { name }));
      expect(dialog()).not.toBeInTheDocument();
    };

    async function draftThenFight(isGm = true, { mayor = false }: { mayor?: boolean | "saving" } = {}) {
      if (mayor) await mayorWaits(userEvent.setup(), { saving: mayor === "saving" });
      else {
        serveCharacters();
        renderCompendium(isGm ? url : `${url}&view=mine`, isGm);
      }
      expect(await sheet()).toBeVisible();
      await openBuild(userEvent.setup());
      await go(fight);
      expect(editor()).not.toBeInTheDocument();
    }

    test.each([true, false])("a link to another character asks each time: keep returns there with the draft, discard follows it (GM %s)", async isGm => {
      await draftThenFight(isGm);
      const other = isGm ? bramUrl : `${bramUrl}&view=mine`;
      for (let attempt = 0; attempt < 2; attempt++) {
        await go(other);
        await answerDialog("Keep editing");
        await waitFor(() => expect(currentUrl()).toBe(fight));
      }
      await go("/compendium");
      expect(await screen.findByRole("textbox", { name: "Progression notes" })).toHaveValue("Training soon.");
      await go(fight);
      await go(other);
      await answerDialog("Discard changes");
      expect(await sheet("Old Bram")).toBeVisible();
      expect(editor()).not.toBeInTheDocument();
    });

    test("a spell opens without a question and keeps the draft; another entity from there asks", async () => {
      await draftThenFight();
      await go("/compendium?spell=7");
      expect(sectionTab("Spells")).toHaveAttribute("aria-selected", "true");
      expect(dialog()).not.toBeInTheDocument();

      await go(bramUrl);
      await answerDialog("Keep editing");
      await waitFor(() => expect(currentUrl()).toBe("/compendium?spell=7"));
      await go(url);
      expect(await screen.findByRole("textbox", { name: "Progression notes" })).toHaveValue("Training soon.");

      await go(fight);
      await go("/compendium?spell=7");
      await go(bramUrl);
      await answerDialog("Discard changes");
      expect(await sheet("Old Bram")).toBeVisible();
      await go(url);
      expect(await sheet()).toBeVisible();
      expect(editor()).not.toBeInTheDocument();
    });

    test("browser Back while asked closes the question and keeps the draft; the same link asks again", async () => {
      await draftThenFight();
      await go("/compendium?spell=7");
      await go(bramUrl);
      expect(dialog()).toBeVisible();
      await go(-2);
      expect(currentUrl()).toBe(fight);
      expect(dialog()).not.toBeInTheDocument();

      await go(bramUrl);
      await answerDialog("Discard changes");
      expect(await sheet("Old Bram")).toBeVisible();
    });

    test("a sheet that cannot be read again still asks", async () => {
      await draftThenFight();
      serveCharacters(id => id === pcId ? undefined : newPc);
      await go("/compendium");
      expect(await screen.findByText("This character is not available to you.")).toBeVisible();
      await go(fight);
      await go(bramUrl);
      await answerDialog("Keep editing");
      await waitFor(() => expect(currentUrl()).toBe(fight));
      await go(bramUrl);
      await answerDialog("Discard changes");
      expect(await sheet("Old Bram")).toBeVisible();
    });

    describe.each(["loading", "failed"] as const)("back in the Compendium with the sheet %s", state => {
      /** Returns to Neris Voss while her sheet is not shown; `recover` lets the read answer. */
      async function returnWithoutSheet(isGm = true, options?: { mayor?: boolean | "saving" }) {
        await draftThenFight(isGm, options);
        const pending = deferred<void>();
        let answers = false;
        server.use(http.get(`/api/dnd5e/entities/${pcId}/pc-sheet`, async () => {
          if (state === "loading") await pending.promise;
          return state === "loading" || answers ? json(nerisVoss) : json({ message: "The sheet could not be read." }, 500);
        }));
        await go("/compendium");
        expect(await screen.findByText(state === "loading" ? "Loading character sheet…" : "The sheet could not be read.")).toBeVisible();
        expect(editor()).not.toBeInTheDocument();
        return async () => {
          if (state === "loading") pending.resolve();
          else {
            answers = true;
            await userEvent.click(screen.getAllByRole("button", { name: "Retry" })[0]);
          }
          expect(await screen.findByRole("textbox", { name: "Progression notes" })).toHaveValue("Training soon.");
        };
      }

      test.each([true, false])("another row asks: keep stays with the draft, discard opens it (GM %s)", async isGm => {
        await returnWithoutSheet(isGm);
        press(row("Old Bram"));
        await answerDialog("Keep editing");
        expect(row("Neris Voss")).toHaveAttribute("aria-selected", "true");

        press(row("Old Bram"));
        await answerDialog("Discard changes");
        expect(await sheet("Old Bram")).toBeVisible();
        expect(editor()).not.toBeInTheDocument();
      });

      test("keep, and the draft is there once the sheet is", async () => {
        const recover = await returnWithoutSheet();
        press(row("Old Bram"));
        await answerDialog("Keep editing");
        await recover();
        expect(notes()).toHaveValue("Training soon.");
      });

      test("browser Back while a row asks closes the question and keeps the draft", async () => {
        const recover = await returnWithoutSheet();
        press(row("Old Bram"));
        expect(dialog()).toBeVisible();
        await go(-1);
        expect(currentUrl()).toBe(fight);
        expect(dialog()).not.toBeInTheDocument();
        await go("/compendium");
        expect(dialog()).not.toBeInTheDocument();
        expect(row("Neris Voss")).toHaveAttribute("aria-selected", "true");
        await recover();
        expect(notes()).toHaveValue("Training soon.");
      });

      test("closing the narrow reader asks: keep leaves it open, discard closes it", async () => {
        await returnWithoutSheet();
        act(() => setViewportWidth(390));
        const reader = await screen.findByRole("dialog", { name: nerisVoss.entity.name });
        await userEvent.click(within(reader).getByRole("button", { name: "Close" }));
        await answerDialog("Keep editing");
        expect(reader).toBeVisible();

        await userEvent.click(within(reader).getByRole("button", { name: "Close" }));
        await answerDialog("Discard changes");
        await waitFor(() => expect(reader).not.toBeInTheDocument());
      });

      test("another Compendium tab asks: keep stays on Entities, discard shows the tab", async () => {
        await returnWithoutSheet();
        await userEvent.click(sectionTab("Items"));
        await answerDialog("Keep editing");
        expect(sectionTab("Entities")).toHaveAttribute("aria-selected", "true");

        await userEvent.click(sectionTab("Items"));
        await answerDialog("Discard changes");
        expect(sectionTab("Items")).toHaveAttribute("aria-selected", "true");
      });

      test("Resume of a creature's unsaved edit asks: keep stays with the draft, discard opens the edit", async () => {
        await returnWithoutSheet(true, { mayor: true });
        await userEvent.click(resume());
        await answerDialog("Keep editing");
        expect(row("Neris Voss")).toHaveAttribute("aria-selected", "true");

        await userEvent.click(resume());
        await answerDialog("Discard changes");
        await expectMayorResumed();
      });

      test("the creature's save landing while Resume asks closes the question and keeps the draft", async () => {
        const saved = deferred<void>();
        server.use(http.put(`/api/dnd5e/entities/${npc.templateId}`, async () => {
          await saved.promise;
          return json({ entity: { ...npc, name: "The Old Mayor" } });
        }));
        const recover = await returnWithoutSheet(true, { mayor: "saving" });
        await userEvent.click(resume());
        expect(dialog()).toBeVisible();
        await act(async () => saved.resolve());
        await waitFor(() => expect(dialog()).not.toBeInTheDocument());
        expect(row("Neris Voss")).toHaveAttribute("aria-selected", "true");
        await recover();
      });

      test("a player's Browse asks: keep stays on My characters, discard shows it", async () => {
        await returnWithoutSheet(false);
        const view = (name: string) => screen.getByRole("button", { name });
        await userEvent.click(view("Browse"));
        await answerDialog("Keep editing");
        expect(view("My characters")).toHaveAttribute("aria-pressed", "true");

        await userEvent.click(view("Browse"));
        await answerDialog("Discard changes");
        expect(view("Browse")).toHaveAttribute("aria-pressed", "true");
      });
    });

    test("the sheet arrives while a row asks: the question stays and its answer holds", async () => {
      await draftThenFight();
      const pending = deferred<void>();
      server.use(http.get(`/api/dnd5e/entities/${pcId}/pc-sheet`, async () => {
        await pending.promise;
        return json(nerisVoss);
      }));
      await go("/compendium");
      expect(await screen.findByText("Loading character sheet…")).toBeVisible();
      press(row("Old Bram"));
      expect(dialog()).toBeVisible();
      pending.resolve();
      await screen.findByRole("form", { name: "Build", hidden: true });
      expect(within(dialog()!).getByRole("button", { name: "Keep editing" })).toHaveFocus();
      await answerDialog("Discard changes");
      expect(await sheet("Old Bram")).toBeVisible();
      expect(editor()).not.toBeInTheDocument();
    });

    test("Back after the sheet arrived while a row asks: the dialog asks about Back, and the editor does not", async () => {
      await gmOnSheet();
      await openBuild(userEvent.setup());
      await go(fight);
      const pending = deferred<void>();
      server.use(http.get(`/api/dnd5e/entities/${pcId}/pc-sheet`, async () => {
        await pending.promise;
        return json(nerisVoss);
      }));
      await go(-1);
      expect(await screen.findByText("Loading character sheet…")).toBeVisible();
      press(row("Old Bram"));
      expect(dialog()).toBeVisible();
      pending.resolve();
      await screen.findByRole("form", { name: "Build", hidden: true });

      await go(-1);
      expect(within(dialog()!).getByRole("button", { name: "Keep editing" })).toHaveFocus();
      await answerDialog("Keep editing");
      expect(question()).not.toBeInTheDocument();
      await expectStillEditing();

      // Without that dialog the editor asks, as before.
      await leave(() => go(-1), "discard");
      await waitFor(() => expect(currentUrl()).toBe("/compendium?section=entities"));
      expect(editor()).not.toBeInTheDocument();
    });

    test("a player whose character left the party is asked before the way back to another drops the draft", async () => {
      await draftThenFight(false);
      server.use(http.get("/api/dnd5e/entities/mine", () => json({ entities: [{ ...newPc.entity }] })));
      await go("/compendium");
      const back = await screen.findByRole("button", { name: "Show Old Bram" });
      await userEvent.click(back);
      await answerDialog("Keep editing");
      expect(back).toBeVisible();
      await userEvent.click(back);
      await answerDialog("Discard changes");
      expect(await sheet("Old Bram")).toBeVisible();
    });
  });

  describe("switching campaign", () => {
    const fight = "/encounter-manager/1/1";
    // Also behind the dialog, which hides the page from assistive technology.
    const inCampaign = (name: string) => screen.queryByRole("group", { name: `Campaign ${name}`, hidden: true });
    const switchTo = (name: string) => userEvent.click(screen.getByRole("button", { name: `Switch to ${name}` }));
    const dialog = () => screen.queryByRole("dialog", { name: "Discard unsaved build changes?" });
    const answerDialog = (name: "Discard changes" | "Keep editing") =>
      userEvent.click(within(dialog()!).getByRole("button", { name }));

    /** Neris Voss's sheet in the first of two campaigns, with an unsaved note. Every build save is recorded with its campaign. */
    async function draftIn(isGm: boolean, { clean = false, beside }: { clean?: boolean; beside?: ReactNode } = {}) {
      localStorage.setItem("ttrpg.lastCampaign.1", String(campaign.id));
      serveCharacters();
      const saves: { campaignId: string | null; notes: string | undefined }[] = [];
      server.use(http.put(`/api/dnd5e/entities/${pcId}/pc-sheet/build`, async ({ request }) => {
        const { build } = await request.json() as PcBuildSave;
        saves.push({ campaignId: new URL(request.url).searchParams.get("campaignId"), notes: build.progressionNotes });
        return json(reprojectSheet(nerisVoss, {
          build: { ...nerisVoss.build, progressionNotes: build.progressionNotes },
          revisions: { ...nerisVoss.revisions, build: nerisVoss.revisions.build + 1 },
        }));
      }));
      const own = isGm ? url : `${url}&view=mine`;
      renderWithProviders(<><Compendium /><RouterProbe /><CampaignMenu />{beside}</>, {
        route: own, user: testUser({ isGm }), campaigns: [campaign, brine],
      });
      expect(await sheet()).toBeVisible();
      await openBuild(userEvent.setup(), { clean });
      return { own, saves };
    }

    test.each([true, false])("asks: keep stays with the draft, which saves to its campaign; discard switches (GM %s)", async isGm => {
      const { saves } = await draftIn(isGm);
      await leave(() => switchTo("Brine"), "keep");
      expect(inCampaign(campaign.name)).toBeVisible();
      expect(notes()).toHaveValue("Training soon.");

      await leave(() => switchTo("Brine"), "discard");
      await waitFor(() => expect(inCampaign("Brine")).toBeVisible());
      expect(editor()).not.toBeInTheDocument();
      expect(saves).toEqual([]);

      await switchTo(campaign.name);
      await waitFor(() => expect(inCampaign(campaign.name)).toBeVisible());
      expect(await sheet()).toBeVisible();
      await openBuild(userEvent.setup());
      await leave(() => switchTo("Brine"), "keep");
      await userEvent.click(within(editor()!).getByRole("button", { name: "Save" }));
      await waitFor(() => expect(saves).toEqual([{ campaignId: String(campaign.id), notes: "Training soon." }]));
      await waitFor(() => expect(within(editor()!).getByRole("button", { name: "Save" })).toBeDisabled());
      await switchTo("Brine");
      expect(question()).not.toBeInTheDocument();
      await waitFor(() => expect(inCampaign("Brine")).toBeVisible());
    });

    test("a clean build asks nothing", async () => {
      await draftIn(true, { clean: true });
      await switchTo("Brine");
      expect(question()).not.toBeInTheDocument();
      await waitFor(() => expect(inCampaign("Brine")).toBeVisible());
    });

    test("choosing the campaign already selected asks nothing and keeps the draft", async () => {
      await draftIn(true);
      await switchTo(campaign.name);
      expect(question()).not.toBeInTheDocument();
      expect(notes()).toHaveValue("Training soon.");
    });

    test.each([
      { from: "another page", at: fight, then: "/encounter-manager/2" },
      { from: "another Compendium section", at: "/compendium?section=spells", then: "/compendium?section=spells" },
    ])("from $from it asks in a dialog", async ({ at, then }) => {
      const { own } = await draftIn(true);
      await go(fight);
      await go(at);
      await switchTo("Brine");
      await answerDialog("Keep editing");
      expect(currentUrl()).toBe(at);
      expect(inCampaign(campaign.name)).toBeVisible();
      await go(own);
      expect(await screen.findByRole("textbox", { name: "Progression notes" })).toHaveValue("Training soon.");

      await go(fight);
      await go(at);
      await switchTo("Brine");
      await answerDialog("Discard changes");
      await waitFor(() => expect(inCampaign("Brine")).toBeVisible());
      expect(currentUrl()).toBe(then);
      expect(dialog()).not.toBeInTheDocument();
      await go(own);
      expect(await sheet()).toBeVisible();
      expect(editor()).not.toBeInTheDocument();
    });

    test.each([true, false])("an address in another campaign waits: keep returns to the draft, discard follows it (GM %s)", async isGm => {
      const { own } = await draftIn(isGm);
      const other = "/encounter-manager/2/7";
      await go(other);
      expect(inCampaign(campaign.name)).toBeVisible();
      await answerDialog("Keep editing");
      await waitFor(() => expect(currentUrl()).toBe(own));
      expect(await screen.findByRole("textbox", { name: "Progression notes" })).toHaveValue("Training soon.");

      // Going on to an address in its own campaign withdraws the question.
      await go(other);
      expect(dialog()).toBeVisible();
      await go(fight);
      expect(dialog()).not.toBeInTheDocument();
      expect(inCampaign(campaign.name)).toBeVisible();

      await go(other);
      await answerDialog("Discard changes");
      await waitFor(() => expect(inCampaign("Brine")).toBeVisible());
      expect(currentUrl()).toBe(other);
      expect(dialog()).not.toBeInTheDocument();
    });

    test("an address waiting for an effect being saved asks about the draft next, once the save lands", async () => {
      const effect = { id: 7, revision: 1, origin: "homebrew", maker: { id: 1, name: "tester" }, preset: { name: "Frost" } } as const;
      let finish = () => {};
      const saving = new Promise<void>(resolve => { finish = resolve; });
      server.use(
        http.get("/api/dnd5e/effects/rows", () => json([toEffectRow(effect)])),
        http.get("/api/dnd5e/effects/7", () => json(effect)),
        http.put("/api/dnd5e/effects/7", async () => {
          await saving;
          return json({ ...effect, revision: 2 });
        }),
      );
      const { own } = await draftIn(true);
      await go(fight);
      await go("/compendium?effect=7");
      fireEvent.click(await screen.findByRole("button", { name: "Edit effect" }));
      fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Frostbite" } });
      fireEvent.click(screen.getByRole("button", { name: "Save effect" }));
      await go(fight);
      await go("/encounter-manager/2/7");
      expect(await screen.findByRole("dialog", { name: "Discard changes?" })).toBeVisible();

      finish();
      expect(await screen.findByRole("dialog", { name: "Discard unsaved build changes?" })).toBeVisible();
      await answerDialog("Keep editing");
      await waitFor(() => expect(currentUrl()).toBe(fight));
      expect(inCampaign(campaign.name)).toBeVisible();
      await go(own);
      expect(await screen.findByRole("textbox", { name: "Progression notes" })).toHaveValue("Training soon.");
    });

    test("a player's past fight in another campaign waits at its own address and opens after discard", async () => {
      const asked: string[] = [];
      server.use(
        http.get("/api/campaigns/:id/current-encounter", () => json({ encounter: null })),
        http.get("/api/campaigns/:id/encounter-history", ({ params }) => {
          asked.push(String(params.id));
          return json({ encounters: [] });
        }),
      );
      await draftIn(false, { beside: <PlayerEncounter /> });
      await waitFor(() => expect(asked).toContain(String(campaign.id)));
      const other = "/encounter-manager/2/7?run=";
      await go(other);
      // Long enough for the selected campaign's board to look the fight up in its own history.
      await act(() => new Promise(resolve => setTimeout(resolve, 50)));
      expect(dialog()).toBeVisible();
      expect(currentUrl()).toBe(other);

      await answerDialog("Discard changes");
      await waitFor(() => expect(inCampaign("Brine")).toBeVisible());
      // Brine has no such fight, so its own board answers the address.
      await waitFor(() => expect(currentUrl()).toBe("/encounter-manager/2?past=1&removed=7"));
      expect(asked).toContain("2");
    });
  });

  describe("a save still in flight as its page is left", () => {
    const fight = "/encounter-manager/1/1";
    const dialog = () => screen.queryByRole("dialog", { name: "Discard unsaved build changes?" });
    const stored = (text: string, base: PcSheet) => reprojectSheet(base, {
      build: { ...base.build, progressionNotes: text }, revisions: { ...base.revisions, build: base.revisions.build + 1 },
    });

    /** Saves a note and leaves for a fight before the answer. `land` lets the server answer, after storing what it accepts. */
    async function saveThenFight(isGm: boolean, reply: "stored" | "conflict" | "refused" | "lost" = "stored") {
      let current = nerisVoss;
      const sent: PcBuildSave[] = [];
      const answer = deferred<void>();
      const answered = deferred<void>();
      serveCharacters(id => id === pcId ? current : newPc);
      server.use(http.put(`/api/dnd5e/entities/${pcId}/pc-sheet/build`, async ({ request }) => {
        const body = await request.json() as PcBuildSave;
        sent.push(body);
        await answer.promise;
        try {
          if (reply === "refused") return json({ message: "Not a build." }, 400);
          current = stored(reply === "conflict" ? "The GM's note." : body.build.progressionNotes ?? "", current);
          if (reply === "conflict") return json({ message: "The build changed.", reason: "stale", domain: "build", sheet: current }, 409);
          return reply === "lost" ? HttpResponse.error() : json(current);
        } finally {
          answered.resolve();
        }
      }));
      const view = isGm ? "" : "&view=mine";
      renderCompendium(`${url}${view}`, isGm);
      expect(await sheet()).toBeVisible();
      await openBuild(userEvent.setup());
      await userEvent.click(within(editor()!).getByRole("button", { name: "Save" }));
      await waitFor(() => expect(sent).toHaveLength(1));
      await go(fight);
      expect(editor()).not.toBeInTheDocument();
      return {
        sent, own: `${url}${view}`, other: `${bramUrl}${view}`,
        land: () => act(async () => {
          answer.resolve();
          await answered.promise;
          // The reply passes through the client before the save settles.
          await new Promise(resolve => setTimeout(resolve, 20));
        }),
      };
    }

    test.each([
      { isGm: true, width: 1280 }, { isGm: false, width: 1280 }, { isGm: false, width: 390 },
    ])("once stored, a link to another character opens without a question (GM $isGm, $width px)", async ({ isGm, width }) => {
      installMatchMedia(width, { pointer: "coarse" });
      const { sent, own, other, land } = await saveThenFight(isGm);
      await land();
      await go(other);
      expect(dialog()).not.toBeInTheDocument();
      expect(await sheet("Old Bram")).toBeVisible();

      // A clean build left by a link is still open on the way back.
      await go(own);
      await userEvent.click(await screen.findByRole("button", { name: "Basics" }));
      expect(await screen.findByRole("textbox", { name: "Progression notes" })).toHaveValue("Training soon.");
      expect(sent).toHaveLength(1);
    });

    test.each(["conflict", "refused", "lost"] as const)("a %s save still asks, and its draft is there on the way back", async reply => {
      const { sent, own, other, land } = await saveThenFight(true, reply);
      await land();
      await go(other);
      await userEvent.click(within(dialog()!).getByRole("button", { name: "Keep editing" }));
      await waitFor(() => expect(currentUrl()).toBe(fight));
      await go(own);
      expect(await screen.findByRole("textbox", { name: "Progression notes" })).toHaveValue("Training soon.");
      expect(sent).toHaveLength(1);
    });

    test("until it is answered a link asks; the answer closes the question and the link goes on", async () => {
      const { other, land } = await saveThenFight(true);
      await go(other);
      expect(dialog()).toBeVisible();
      await land();
      await waitFor(() => expect(dialog()).not.toBeInTheDocument());
      expect(await sheet("Old Bram")).toBeVisible();
    });

    test.each([
      { isGm: true, edit: "a field" }, { isGm: false, edit: "a field" }, { isGm: true, edit: "training text not added yet" },
    ])("back before the answer, $edit changed since is kept and asked about (GM $isGm)", async ({ isGm, edit }) => {
      const { own, other, land } = await saveThenFight(isGm);
      await go(own);
      const training = edit !== "a field";
      if (training) await userEvent.click(await screen.findByRole("button", { name: "Proficiencies and languages" }));
      const box = () => training ? screen.getByRole("textbox", { name: "Languages" }) : notes();
      await waitFor(() => expect(box()).toBeEnabled());
      const text = training ? "Sylvan" : "Training soon. At dawn.";
      fireEvent.change(box(), { target: { value: text } });
      await land();
      act(() => fakeSocket("/encounter").serverEmit(PcSheetSocketEvents.CHANGED, { reason: "sheet" }));
      expect(box()).toHaveValue(text);

      await leave(() => go(other), "keep");
      await waitFor(() => expect(currentUrl()).toBe(own));
      expect(box()).toHaveValue(text);
    });

    test("back before the answer, a language half typed that so far names a listed one is not lost", async () => {
      const { own, land } = await saveThenFight(true);
      await go(own);
      await userEvent.click(await screen.findByRole("button", { name: "Proficiencies and languages" }));
      const box = await screen.findByRole("textbox", { name: "Languages" });
      await waitFor(() => expect(box).toBeEnabled());
      const listed = nerisVoss.build.training.languages[0];
      fireEvent.change(box, { target: { value: listed } });
      await land();
      expect(box).toHaveValue(listed);
    });

    test("back before the answer, it empties the draft and closes the question a row asked; the row then opens at once", async () => {
      const { own, land } = await saveThenFight(true);
      await go(own);
      await screen.findByRole("textbox", { name: "Progression notes" });
      press(row("Old Bram"));
      expect(question()).toBeVisible();
      await land();
      await waitFor(() => expect(question()).not.toBeInTheDocument());
      // The draft goes only once the sheet under it has the saved value.
      expect(notes()).toHaveValue("Training soon.");
      expect(screen.getByRole("button", { name: "Back to sheet" })).toHaveFocus();
      expect(row("Neris Voss")).toHaveAttribute("aria-selected", "true");

      // The dropped question leaves nothing behind: closing Details returns to the stop, not to the sheet.
      await userEvent.click(within(editor()!).getByRole("button", { name: "Close" }));
      expect(screen.getByRole("button", { name: "Back to sheet" })).toBeVisible();
      press(row("Old Bram"));
      expect(question()).not.toBeInTheDocument();
      expect(await sheet("Old Bram")).toBeVisible();
    });
  });

  describe("the editor goes while it asks", () => {
    /** The question, wherever it is asked now: in the editor or in the dialog. */
    const asked = () => waitFor(() => within(
      screen.queryByRole("dialog", { name: "Discard unsaved build changes?" }) ?? screen.getByRole("group", { name: "Discard unsaved build changes?" })));
    const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });

    async function askedOnSheet(isGm: boolean, read?: Parameters<typeof serveCharacters>[0]) {
      serveCharacters(read);
      const view = isGm ? "" : "&view=mine";
      renderCompendium(`/compendium?section=entities${view}`, isGm);
      await go(`${url}${view}`);
      expect(await sheet()).toBeVisible();
      await openBuild(userEvent.setup());
      await go(`${bramUrl}${view}`);
      expect(question()).toBeVisible();
      return { own: `${url}${view}`, other: `${bramUrl}${view}` };
    }

    test.each([
      { isGm: true, width: 800 }, { isGm: false, width: 820 },
    ])("across the narrow width and back, it is still asked and both answers work (GM $isGm)", async ({ isGm, width }) => {
      const { own, other } = await askedOnSheet(isGm);
      act(() => setViewportWidth(width));
      await settle();
      await asked();
      act(() => setViewportWidth(width + 1));
      await settle();
      await userEvent.click((await asked()).getByRole("button", { name: "Keep editing" }));
      await waitFor(() => expect(currentUrl()).toBe(own));
      expect(await screen.findByRole("textbox", { name: "Progression notes" })).toHaveValue("Training soon.");

      await go(other);
      await asked();
      act(() => setViewportWidth(width));
      await settle();
      await userEvent.click((await asked()).getByRole("button", { name: "Discard changes" }));
      expect(await sheet("Old Bram")).toBeVisible();
      await waitFor(() => expect(currentUrl()).toBe(other));
      expect(editor()).not.toBeInTheDocument();
    });

    test.each([true, false])("when the sheet becomes unavailable, it is still asked and both answers work (GM %s)", async isGm => {
      let allowed = true;
      const { own, other } = await askedOnSheet(isGm, id => id !== pcId ? newPc : allowed ? nerisVoss : undefined);
      allowed = false;
      act(() => fakeSocket("/encounter").serverEmit(PcSheetSocketEvents.CHANGED, { reason: "sheet" }));
      expect(await screen.findByText("This character is not available to you.")).toBeVisible();
      await userEvent.click((await asked()).getByRole("button", { name: "Keep editing" }));
      await waitFor(() => expect(currentUrl()).toBe(own));
      await go(other);
      await userEvent.click((await asked()).getByRole("button", { name: "Discard changes" }));
      expect(await sheet("Old Bram")).toBeVisible();
    });
  });

  test("Back: keep stays on the draft and its address; discard goes back", async () => {
    const user = userEvent.setup();
    serveCharacters();
    renderCompendium("/compendium?section=entities", true);
    await go(bramUrl);
    await go(url);
    expect(await sheet()).toBeVisible();
    await openBuild(user);

    await leave(() => go(-1), "keep");
    await expectStillEditing();

    // E24: keeping stepped forward to the editor's entry, so Back reaches the same entry again.
    await leave(() => go(-1), "discard");
    await waitFor(() => expect(currentUrl()).toBe(bramUrl));
    expect(await sheet("Old Bram")).toBeVisible();
    expect(editor()).not.toBeInTheDocument();
  });

  test("E24: keeping after Forward or a link steps back to the editor's entry, so the history is as it was", async () => {
    const user = userEvent.setup();
    serveCharacters();
    renderCompendium("/compendium?section=entities", true);
    await go(url);
    await go(bramUrl);
    await go(-1);
    expect(await sheet()).toBeVisible();
    await openBuild(user);
    const mayorUrl = `/compendium?entity=${npc.templateId}`;

    // Forward: Old Bram's entry is still ahead after keeping, and asks again.
    await leave(() => go(1), "keep");
    await expectStillEditing();
    await go(1);
    expect(currentUrl()).toBe(bramUrl);
    await user.click(within(question()!).getByRole("button", { name: "Keep editing" }));
    await expectStillEditing();

    // A link: keeping leaves no second entry of the editor's address, so Back reaches the bare section.
    await leave(() => go(mayorUrl), "keep");
    await expectStillEditing();
    await go(-1);
    expect(currentUrl()).toBe("/compendium?section=entities");
    await user.click(within(question()!).getByRole("button", { name: "Discard changes" }));
    expect(editor()).not.toBeInTheDocument();
    await waitFor(() => expect(currentUrl()).toBe("/compendium?section=entities"));
  });

  test("E24: a link while a Level stop's save is in flight is declined at once and leaves no entry behind", async () => {
    const user = userEvent.setup();
    const ready = withGrantedLevel(nerisVoss, 7);
    serveCharacters(id => id === pcId ? ready : newPc);
    const saved = deferred<void>();
    server.use(http.put(`/api/dnd5e/entities/${pcId}/pc-sheet/build`, async () => {
      await saved.promise;
      return json(ready);
    }));
    renderCompendium("/compendium?section=entities", true);
    await go(url);
    expect(await sheet()).toBeVisible();
    // The header chip opens Build on the Level stop.
    await user.click(await screen.findByRole("button", { name: /^Level up/ }));
    const stop = within(await screen.findByRole("form", { name: "Level 7" }));
    await user.click(stop.getByRole("radio", { name: "Wizard 4 → 5" }));
    await waitFor(() => expect(stop.getByRole("button", { name: "Confirm Level 7" })).toBeEnabled());
    await user.click(stop.getByRole("button", { name: "Confirm Level 7" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Back to sheet" })).toBeDisabled());

    await go(bramUrl);
    await waitFor(() => expect(currentUrl()).toBe(url));
    expect(question()).not.toBeInTheDocument();
    // Build stays open on the stop (Details shows only once one of its sections is chosen).
    expect(screen.getByRole("form", { name: "Level 7" })).toBeInTheDocument();

    // The link's entry was stepped back off, so once the save is done Back reaches the bare section.
    await act(async () => saved.resolve());
    await waitFor(() => expect(screen.getByRole("button", { name: "Back to sheet" })).toBeEnabled());
    await go(-1);
    await waitFor(() => expect(currentUrl()).toBe("/compendium?section=entities"));
    expect(confirm).not.toHaveBeenCalled();
  });

  test("another record in the list: keep stays on the draft; discard opens that record", async () => {
    const user = userEvent.setup();
    await gmOnSheet();
    await openBuild(user);

    await leave(() => press(row("Old Bram")), "keep");
    await expectStillEditing();
    expect(row("Neris Voss")).toHaveAttribute("aria-selected", "true");

    await leave(() => press(row("Old Bram")), "discard");
    expect(await sheet("Old Bram")).toBeVisible();
    await waitFor(() => expect(currentUrl()).toBe(bramUrl));
    expect(editor()).not.toBeInTheDocument();
  });

  test("Resume of a creature's unsaved edit: keep stays on the draft; discard opens the creature's edit", async () => {
    const user = userEvent.setup();
    await mayorWaits(user);
    await openBuild(user);

    await leave(() => user.click(resume()), "keep");
    await expectStillEditing();
    expect(row("Neris Voss")).toHaveAttribute("aria-selected", "true");

    await leave(() => user.click(resume()), "discard");
    await expectMayorResumed();
    // The build was closed with its draft: her row shows the sheet again.
    press(row("Neris Voss"));
    expect(await sheet()).toBeVisible();
    expect(editor()).not.toBeInTheDocument();
  });

  describe("the creature's draft goes while Resume asks", () => {
    /** Holds the creature's save until it is let go with an answer. */
    function holdMayorSave() {
      const held = deferred<"saved" | "failed">();
      server.use(http.put(`/api/dnd5e/entities/${npc.templateId}`, async () => await held.promise === "saved"
        ? json({ entity: { ...npc, name: "The Old Mayor" } })
        : json({ message: "The entity could not be saved." }, 500)));
      return (answer: "saved" | "failed") => act(async () => held.resolve(answer));
    }

    /** The character's edits are as they were, on her address, and save. */
    async function expectDetailsSave(user: ReturnType<typeof userEvent.setup>) {
      await expectStillEditing();
      expect(row("Neris Voss")).toHaveAttribute("aria-selected", "true");
      const saves: unknown[] = [];
      server.use(http.put(`/api/dnd5e/entities/${pcId}/pc-sheet/build`, async ({ request }) => {
        saves.push(await request.json());
        return json(nerisVoss);
      }));
      await user.click(within(editor()!).getByRole("button", { name: "Save" }));
      await waitFor(() => expect(saves).toMatchObject([{ build: { progressionNotes: "Training soon." } }]));
    }

    test("discarding it closes the question, and the character's edits stay and save", async () => {
      const user = userEvent.setup();
      await mayorWaits(user);
      await openBuild(user);
      await user.click(resume());
      expect(question()).toBeInTheDocument();

      // By keyboard: in the split pane jsdom presses land on the separator, which takes focus.
      act(() => discardMayor().focus());
      await user.keyboard("{Enter}");
      expect(unsavedBar()).not.toBeInTheDocument();
      expect(question()).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Back to sheet" })).toHaveFocus();
      await expectDetailsSave(user);
    });

    test("its save landing closes the question, and the character's edits stay and save", async () => {
      const user = userEvent.setup();
      const answer = holdMayorSave();
      await mayorWaits(user, { saving: true });
      await openBuild(user);
      await user.click(resume());
      expect(question()).toBeInTheDocument();

      await answer("saved");
      await waitFor(() => expect(unsavedBar()).not.toBeInTheDocument());
      expect(question()).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Back to sheet" })).toHaveFocus();
      await expectDetailsSave(user);
    });

    test("its save failing keeps the draft and the question, and Discard changes resumes it", async () => {
      const user = userEvent.setup();
      const answer = holdMayorSave();
      await mayorWaits(user, { saving: true });
      await openBuild(user);
      await leave(async () => {
        await user.click(resume());
        await answer("failed");
      }, "discard");
      await expectMayorResumed();
      expect(await screen.findByText("The entity could not be saved.")).toBeVisible();
    });

    test("a leave asked after Resume keeps its question, and its answer applies to that leave", async () => {
      const user = userEvent.setup();
      await mayorWaits(user);
      await openBuild(user);
      await user.click(resume());
      await user.click(sectionTab("Items"));
      await user.click(discardMayor());
      expect(question()).toBeInTheDocument();
      await user.click(within(question()!).getByRole("button", { name: "Discard changes" }));
      expect(sectionTab("Items")).toHaveAttribute("aria-selected", "true");
    });
  });

  test("Resume beside a clean build opens the creature's edit without a question", async () => {
    const user = userEvent.setup();
    await mayorWaits(user);
    await openBuild(user, { clean: true });
    await user.click(resume());
    expect(question()).not.toBeInTheDocument();
    await expectMayorResumed();
  });

  test("another Compendium tab: keep stays on Entities; discard shows the tab", async () => {
    const user = userEvent.setup();
    await gmOnSheet();
    await openBuild(user);

    await leave(() => user.click(sectionTab("Items")), "keep");
    expect(sectionTab("Entities")).toHaveAttribute("aria-selected", "true");
    await expectStillEditing();

    await leave(() => user.click(sectionTab("Items")), "discard");
    expect(sectionTab("Items")).toHaveAttribute("aria-selected", "true");
    // Discard closed the editor, as Cancel then Discard does: Entities shows the saved sheet again.
    await user.click(sectionTab("Entities"));
    expect(await sheet()).toBeVisible();
    expect(editor()).not.toBeInTheDocument();
  });

  test("a link that would drop a changed effect and a kept Details draft asks about each, and goes on after both", async () => {
    const effect = { id: 7, revision: 1, origin: "homebrew", maker: { id: 1, name: "tester" }, preset: { name: "Frost" } } as const;
    server.use(
      http.get("/api/dnd5e/effects/rows", () => json([toEffectRow(effect)])),
      http.get("/api/dnd5e/effects/7", () => json(effect)),
    );
    const editEffect = async () => {
      fireEvent.click(await screen.findByRole("button", { name: "Edit effect" }));
      fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Frostbite" } });
    };
    const asked = (name: string) => screen.findByRole("dialog", { name });
    const answer = async (name: string, choice: string) =>
      userEvent.click(within(await asked(name)).getByRole("button", { name: choice }));
    await gmOnSheet();
    await openBuild(userEvent.setup());
    await go("/encounter-manager/1");
    await go("/compendium?effect=7");
    await editEffect();

    await go(bramUrl);
    await answer("Discard changes?", "Discard changes");
    await answer("Discard unsaved build changes?", "Keep editing");
    await waitFor(() => expect(currentUrl()).toBe("/compendium?effect=7"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await editEffect();
    await go(bramUrl);
    await answer("Discard changes?", "Discard changes");
    await answer("Discard unsaved build changes?", "Discard changes");
    expect(await sheet("Old Bram")).toBeVisible();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  test.each([true, false])("Details keeps a draft and its revision through pane → dialog → pane (GM %s)", async isGm => {
    const user = userEvent.setup();
    const saves: unknown[] = [];
    serveCharacters();
    server.use(http.put(`/api/dnd5e/entities/${pcId}/pc-sheet/build`, async ({ request }) => {
      saves.push(await request.json());
      return json(nerisVoss);
    }));
    renderCompendium(isGm ? url : `${url}&view=mine`, isGm);
    await sheet();
    await openBuild(user);
    // The GM's reader turns into a dialog at 800; a player's sheet fills the page from 820.
    act(() => setViewportWidth(isGm ? 800 : 820));
    const narrow = isGm ? await screen.findByRole("dialog", { name: nerisVoss.entity.name }) : mobileScreen()!;
    const box = await within(narrow).findByRole("textbox", { name: "Progression notes" });
    expect(box).toHaveValue("Training soon.");
    await user.type(box, " More.");
    act(() => setViewportWidth(isGm ? 801 : 821));
    await waitFor(() => expect(narrow).not.toBeInTheDocument());
    expect(await screen.findByRole("textbox", { name: "Progression notes" })).toHaveValue("Training soon. More.");
    expect(saves).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(saves).toMatchObject([{
      expectedRevision: nerisVoss.revisions.build, build: { progressionNotes: "Training soon. More.", classes: nerisVoss.build.classes },
    }]));
  });

  test("closing the narrow reader: keep leaves it open on the draft; discard closes it", async () => {
    installMatchMedia(390, { pointer: "coarse" });
    const user = userEvent.setup();
    serveCharacters();
    renderCompendium(url, true);
    const reader = within(await screen.findByRole("dialog", { name: nerisVoss.entity.name }));
    expect(await reader.findByRole("article", { name: `${nerisVoss.entity.name} character sheet` })).toBeVisible();
    await openBuild(user);

    await leave(() => user.click(reader.getByRole("button", { name: "Close" })), "keep");
    expect(screen.getByRole("dialog", { name: nerisVoss.entity.name })).toBeInTheDocument();
    expect(notes()).toHaveValue("Training soon.");

    await leave(() => user.click(reader.getByRole("button", { name: "Close" })), "discard");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: nerisVoss.entity.name })).not.toBeInTheDocument());
    expect(editor()).not.toBeInTheDocument();
  });

  test("a player's other character and New character: keep stays on the draft; discard goes", async () => {
    const user = userEvent.setup();
    serveCharacters();
    renderCompendium(`${url}&view=mine`, false);
    expect(await sheet()).toBeVisible();
    await openBuild(user);
    const list = within(screen.getByRole("listbox", { name: "My characters" }));

    await leave(() => press(list.getByRole("option", { name: /^Old Bram/ })), "keep");
    await waitFor(() => expect(currentUrl()).toBe(`${url}&view=mine`));
    expect(notes()).toHaveValue("Training soon.");

    await leave(() => user.click(screen.getByRole("button", { name: "New character" })), "keep");
    expect(notes()).toHaveValue("Training soon.");
    expect(screen.queryByRole("form", { name: "New character" })).not.toBeInTheDocument();

    await leave(() => user.click(screen.getByRole("button", { name: "New character" })), "discard");
    expect(await screen.findByRole("form", { name: "New character" })).toBeVisible();
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveFocus();
    expect(editor()).not.toBeInTheDocument();
  });

  test("a clean build editor is left at once, without a question", async () => {
    const user = userEvent.setup();
    await gmOnSheet();
    await openBuild(user, { clean: true });
    await go(bramUrl);
    expect(editor()).not.toBeInTheDocument();
    expect(await sheet("Old Bram")).toBeVisible();

    await press(row("Neris Voss"));
    expect(await sheet()).toBeVisible();
    await openBuild(user, { clean: true });
    await press(row("Old Bram"));
    expect(row("Old Bram")).toHaveAttribute("aria-selected", "true");
    expect(editor()).not.toBeInTheDocument();
    expect(await sheet("Old Bram")).toBeVisible();

    await press(row("Neris Voss"));
    expect(await sheet()).toBeVisible();
    await openBuild(user, { clean: true });
    await user.click(sectionTab("Items"));
    expect(sectionTab("Items")).toHaveAttribute("aria-selected", "true");
    expect(question()).not.toBeInTheDocument();
    expect(confirm).not.toHaveBeenCalled();
  });

  test("two leaves before an answer: one question, and the answer applies to the last", async () => {
    const user = userEvent.setup();
    await gmOnSheet();
    await openBuild(user);
    const mayorUrl = `/compendium?entity=${npc.templateId}`;

    // A row, then a link: Keep stays on the draft and puts the editor's address back.
    await press(row("Old Bram"));
    await go(mayorUrl);
    expect(screen.getAllByRole("group", { name: "Discard unsaved build changes?" })).toHaveLength(1);
    await user.click(within(question()!).getByRole("button", { name: "Keep editing" }));
    await expectStillEditing();
    expect(row("Neris Voss")).toHaveAttribute("aria-selected", "true");

    // Two links: Discard follows the second, once.
    await go(bramUrl);
    await go(mayorUrl);
    expect(screen.getAllByRole("group", { name: "Discard unsaved build changes?" })).toHaveLength(1);
    await user.click(within(question()!).getByRole("button", { name: "Discard changes" }));
    expect(await screen.findByRole("article", { name: npc.name })).toBeVisible();
    await waitFor(() => expect(currentUrl()).toBe(mayorUrl));
    expect(row("The Mayor")).toHaveAttribute("aria-selected", "true");

    // A link, then a row: Discard opens the row's record.
    await press(row("Neris Voss"));
    expect(await sheet()).toBeVisible();
    await openBuild(user);
    await go(mayorUrl);
    await press(row("Old Bram"));
    expect(screen.getAllByRole("group", { name: "Discard unsaved build changes?" })).toHaveLength(1);
    await user.click(within(question()!).getByRole("button", { name: "Discard changes" }));
    expect(await sheet("Old Bram")).toBeVisible();
    await waitFor(() => expect(currentUrl()).toBe(bramUrl));
  });

  test("Escape or typing declines a waiting leave, and Cancel replaces it with its own question", async () => {
    const user = userEvent.setup();
    await gmOnSheet();
    await openBuild(user);

    await go(bramUrl);
    expect(question()).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(question()).not.toBeInTheDocument();
    await expectStillEditing();

    await go(bramUrl);
    expect(question()).toBeInTheDocument();
    act(() => notes().focus());
    await user.type(notes(), "!", { skipClick: true });
    expect(question()).not.toBeInTheDocument();
    await waitFor(() => expect(currentUrl()).toBe(url));
    expect(notes()).toHaveValue("Training soon.!");

    // Cancel after a link: the link is declined, and Discard only closes Details: Build stays, on its stop (X29).
    await go(bramUrl);
    await user.click(within(editor()!).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(currentUrl()).toBe(url));
    await user.click(within(question()!).getByRole("button", { name: "Discard changes" }));
    expect(screen.getByRole("article", { name: "Neris Voss build" })).toBeVisible();
    expect(within(screen.getByRole("navigation", { name: "Details" })).queryByRole("button", { current: true })).not.toBeInTheDocument();
    expect(currentUrl()).toBe(url);
    expect(confirm).not.toHaveBeenCalled();
  });

  test("E18: Back to the editor's own address closes the question it no longer needs", async () => {
    const user = userEvent.setup();
    await gmOnSheet();
    await openBuild(user);

    await go(bramUrl);
    expect(question()).toBeInTheDocument();
    await go(-1);
    await waitFor(() => expect(question()).not.toBeInTheDocument());
    await expectStillEditing();
    // A leave's question is drawn beside Back to sheet, and focus returns there (X21).
    expect(screen.getByRole("button", { name: "Back to sheet" })).toHaveFocus();

    // Cancel's own question is not the link's: it stays after the same Back.
    await user.click(within(editor()!).getByRole("button", { name: "Cancel" }));
    await go(bramUrl);
    await go(-1);
    await expectStillEditing();
    expect(question()).toBeInTheDocument();
    await user.click(within(question()!).getByRole("button", { name: "Keep editing" }));

    // The next leave asks again, and Discard follows it.
    await leave(() => go(bramUrl), "discard");
    expect(await sheet("Old Bram")).toBeVisible();
    await waitFor(() => expect(currentUrl()).toBe(bramUrl));
  });

  test("E18: a newer held address keeps the question open with focus on Keep editing", async () => {
    const user = userEvent.setup();
    await gmOnSheet();
    await openBuild(user);

    await go(bramUrl);
    expect(within(question()!).getByRole("button", { name: "Keep editing" })).toHaveFocus();
    await go(`/compendium?entity=${npc.templateId}`);
    expect(question()).toBeInTheDocument();
    expect(notes()).toHaveValue("Training soon.");
    expect(within(question()!).getByRole("button", { name: "Keep editing" })).toHaveFocus();

    // The last address is the one the answer follows.
    await user.click(within(question()!).getByRole("button", { name: "Discard changes" }));
    await waitFor(() => expect(currentUrl()).toBe(`/compendium?entity=${npc.templateId}`));
  });

  test("E18: a link's question does not come back after Retry once its address is no longer held", async () => {
    const user = userEvent.setup();
    await gmOnSheet();
    server.use(http.put(`/api/dnd5e/entities/${pcId}/pc-sheet/build`, () => json({ message: "Could not save build." }, 500)));
    await openBuild(user);
    await user.click(within(editor()!).getByRole("button", { name: "Save" }));
    expect(await within(editor()!).findByRole("alert")).toHaveTextContent("Could not save build.");

    await go(bramUrl);
    expect(question()).toBeInTheDocument();
    const refreshed = deferred<void>();
    server.use(http.get(`/api/dnd5e/entities/${pcId}/pc-sheet`, async () => {
      await refreshed.promise;
      return json(nerisVoss);
    }));
    await user.click(within(editor()!).getByRole("button", { name: "Retry" }));
    expect(question()).not.toBeInTheDocument();

    // A leave during Retry is declined and puts the editor's address back over the link's.
    await go(`/compendium?entity=${npc.templateId}`);
    await expectStillEditing();

    await act(async () => refreshed.resolve());
    expect(await screen.findByText(/Sheet refreshed/)).toBeVisible();
    expect(question()).not.toBeInTheDocument();
    expect(currentUrl()).toBe(url);
    expect(notes()).toHaveValue("Training soon.");
    expect(confirm).not.toHaveBeenCalled();
  });

  test("while a save is in flight, leaving does nothing and asks nothing", async () => {
    const user = userEvent.setup();
    await gmOnSheet();
    const saved = deferred<void>();
    server.use(http.put(`/api/dnd5e/entities/${pcId}/pc-sheet/build`, async () => {
      await saved.promise;
      return json(nerisVoss);
    }));
    await openBuild(user);
    await user.click(within(editor()!).getByRole("button", { name: "Save" }));
    expect(within(editor()!).getByRole("button", { name: "Saving…" })).toBeDisabled();

    await go(bramUrl);
    await expectStillEditing();
    await press(row("Old Bram"));
    expect(row("Neris Voss")).toHaveAttribute("aria-selected", "true");
    await user.click(sectionTab("Items"));
    expect(sectionTab("Entities")).toHaveAttribute("aria-selected", "true");
    await go(-1);
    await expectStillEditing();
    expect(question()).not.toBeInTheDocument();
    expect(confirm).not.toHaveBeenCalled();

    await act(async () => saved.resolve());
    expect(await screen.findByText("Build saved.")).toBeVisible();
  });
});

describe("focus after Retry", () => {
  const retry = () => screen.getByRole("button", { name: "Retry" });
  const heading = (view = "character sheet") => within(screen.getByRole("article", { name: `${nerisVoss.entity.name} ${view}` })).getByRole("heading", { level: 2, name: nerisVoss.entity.name });
  type Answer = "sheet" | "error" | "gone";

  /** Opens Neris. Every sheet read answers with `state.answer`, once `state.gate` opens. */
  async function open(width: number, isGm: boolean, first: Answer) {
    installMatchMedia(width);
    const state: { answer: Answer; gate?: Promise<void> } = { answer: first };
    const reads = serveCharacters();
    const writes: string[] = [];
    server.use(
      http.get(`/api/dnd5e/entities/${pcId}/pc-sheet`, async () => {
        reads.push(pcId);
        await state.gate;
        return state.answer === "sheet" ? json(nerisVoss) : state.answer === "gone" ? json({ message: "Not found" }, 404) : json({ message: "The sheet could not be read." }, 500);
      }),
      http.post(`/api/dnd5e/entities/${pcId}/pc-sheet/commands`, () => { writes.push("command"); return json(nerisVoss); }),
      http.put(`/api/dnd5e/entities/${pcId}/pc-sheet/build`, () => { writes.push("build"); return json(nerisVoss); }),
    );
    const { queryClient } = renderCompendium(isGm ? url : `${url}&view=mine`, isGm);
    if (first === "error") await screen.findByRole("button", { name: "Retry" });
    else await sheet();
    return { state, reads, writes, queryClient, user: userEvent.setup() };
  }

  /** The player's list no longer has Neris. */
  const dropNeris = (left = [newPc.entity]) => server.use(
    http.get("/api/dnd5e/entities/mine", () => json({ entities: left.map(entity => ({ ...entity, gm: { hidden: false, libraryHidden: false } })) })),
  );

  /** The watch joined and nothing is being read, so every late focus move has had its chance. */
  const settled = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });

  const hosts = [["a player on a phone", 390, false], ["a player on a desktop", 1280, false], ["the GM's pane", 1280, true], ["the GM's narrow reader", 390, true]] as const;

  test.each(hosts)("%s: a repeated failure keeps Retry focused and a slow success focuses the character's name", async (_, width, isGm) => {
    const { state, reads, writes, user } = await open(width, isGm, "error");
    await settled();
    act(() => retry().focus());
    await user.keyboard("{Enter}");
    await settled();
    expect(retry()).toHaveFocus();

    const slow = deferred<void>();
    Object.assign(state, { answer: "sheet", gate: slow.promise });
    const before = reads.length;
    await user.keyboard("{Enter}");
    await settled();
    expect(screen.getByText("Loading character sheet…")).toBeVisible();
    await act(async () => slow.resolve());
    await waitFor(() => expect(heading()).toHaveFocus());
    await settled();
    expect(heading()).toHaveFocus();
    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
    expect(reads.length).toBeGreaterThan(before);
    await user.tab();
    expect(heading()).not.toHaveFocus();
    expect(heading()).not.toHaveAttribute("tabindex");
    expect(writes).toEqual([]);
  });

  test.each(hosts)("%s: a retry that finds the character unavailable leaves focus on what is shown instead", async (_, width, isGm) => {
    const { state, user } = await open(width, isGm, "error");
    await settled();
    if (!isGm) dropNeris();
    state.answer = "gone";
    act(() => retry().focus());
    await user.keyboard("{Enter}");
    await settled();
    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
    const shown = isGm ? screen.getByText("This character is not available to you.") : screen.getByRole("button", { name: "Show Old Bram" });
    expect(shown).toBeVisible();
    expect(shown).toHaveFocus();
  });

  test.each([390, 1280])("a player at %i whose last character is gone is left on the message", async width => {
    const { state, user } = await open(width, false, "error");
    await settled();
    dropNeris([]);
    state.answer = "gone";
    act(() => retry().focus());
    await user.keyboard("{Enter}");
    await settled();
    expect(screen.getByRole("heading", { name: "Create your character" })).toBeVisible();
    expect(screen.getByText("This character is not available to you.")).toHaveFocus();
  });

  test.each([390, 1280])("a player's list at %i that drops the character during a slow retry leaves focus on the way back", async width => {
    const { state, queryClient, user } = await open(width, false, "error");
    await settled();
    const slow = deferred<void>();
    Object.assign(state, { answer: "gone", gate: slow.promise });
    act(() => retry().focus());
    await user.keyboard("{Enter}");
    await settled();
    dropNeris();
    await act(() => queryClient.invalidateQueries({ queryKey: MY_CHARACTER_KEYS.all }));
    await settled();
    expect(screen.getByRole("button", { name: "Show Old Bram" })).toHaveFocus();
    await act(async () => slow.resolve());
    await settled();
    expect(screen.getByRole("button", { name: "Show Old Bram" })).toHaveFocus();
  });

  test.each([true, false])("a retry never takes focus back from a control used meanwhile (GM %s)", async isGm => {
    const { state, user } = await open(1280, isGm, "error");
    await settled();
    const slow = deferred<void>();
    Object.assign(state, { answer: "sheet", gate: slow.promise });
    act(() => retry().focus());
    await user.keyboard("{Enter}");
    await settled();
    const elsewhere = within(screen.getByRole("tablist", { name: "Compendium sections" })).getByRole("tab", { name: "Entities" });
    act(() => elsewhere.focus());
    await act(async () => slow.resolve());
    await sheet();
    await settled();
    expect(elsewhere).toHaveFocus();
  });

  test("a switch to another character during a slow retry keeps focus on the switcher", async () => {
    const { state, user } = await open(390, false, "error");
    await settled();
    const slow = deferred<void>();
    Object.assign(state, { answer: "sheet", gate: slow.promise });
    act(() => retry().focus());
    await user.keyboard("{Enter}");
    const switcher = screen.getByRole("combobox", { name: "Character" });
    await user.selectOptions(switcher, "Old Bram");
    await sheet("Old Bram");
    await act(async () => slow.resolve());
    await settled();
    expect(switcher).toHaveFocus();
  });

  test.each(hosts)("%s: a failed reread of a shown sheet offers one Retry, which returns focus to the name", async (_, width, isGm) => {
    const { state, writes, user } = await open(width, isGm, "sheet");
    await settled();
    state.answer = "error";
    act(() => fakeSocket("/encounter").serverEmit(PcSheetSocketEvents.CHANGED, { reason: "sheet" }));
    await screen.findByRole("alert");
    await settled();
    expect(screen.getAllByRole("button", { name: "Retry" })).toHaveLength(1);
    act(() => retry().focus());
    await user.keyboard("{Enter}");
    await settled();
    expect(retry()).toHaveFocus();
    state.answer = "sheet";
    await user.keyboard("{Enter}");
    await settled();
    expect(heading()).toHaveFocus();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Hit points.*Edit vitals/i })).toBeEnabled();
    expect(writes).toEqual([]);
  });

  test.each([true, false])("a failed reread behind Build returns focus to the character's name in Build (GM %s)", async isGm => {
    const { state, writes, user } = await open(1280, isGm, "sheet");
    await user.click(screen.getByRole("button", { name: "Actions for Neris Voss" }));
    await user.click(screen.getByRole("menuitem", { name: "Build" }));
    await screen.findByRole("article", { name: "Neris Voss build" });
    await settled();
    state.answer = "error";
    act(() => fakeSocket("/encounter").serverEmit(PcSheetSocketEvents.CHANGED, { reason: "sheet" }));
    await screen.findByRole("button", { name: "Retry" });
    state.answer = "sheet";
    act(() => retry().focus());
    await user.keyboard("{Enter}");
    await settled();
    expect(heading("build")).toHaveFocus();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(writes).toEqual([]);
  });

  test("a failed watch keeps its own Retry until it joins, then focuses the name and allows edits", async () => {
    let joins: "no" | "yes" = "no";
    fakeSocket("/encounter").autoAck(PcSheetSocketEvents.WATCH, () => joins === "yes" ? { success: true } : { success: false, error: "Could not follow this character." });
    const { user } = await open(390, false, "sheet");
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not follow this character.");
    const vitals = { name: /Hit points.*Edit vitals/i };
    expect(screen.queryByRole("button", vitals)).not.toBeInTheDocument();
    act(() => retry().focus());
    await user.keyboard("{Enter}");
    await settled();
    expect(retry()).toHaveFocus();
    joins = "yes";
    await user.keyboard("{Enter}");
    await settled();
    expect(heading()).toHaveFocus();
    expect(screen.getByRole("button", vitals)).toBeEnabled();
  });
});

describe("a player's sheet on a phone", () => {
  const bramId = newPc.entity.templateId;
  const mine = `${url}&view=mine`;
  const switcher = () => screen.getByRole("combobox", { name: "Character" });
  const section = (name: string) => within(screen.getByRole("tablist", { name: "Compendium sections" })).getByRole("tab", { name });

  beforeEach(() => installMatchMedia(390, { pointer: "coarse" }));

  test.each([390, 820])("fills the page at %i with no dialog, column or card, and switches characters", async width => {
    installMatchMedia(width, { pointer: "coarse" });
    const user = userEvent.setup();
    serveCharacters();
    renderCompendium(mine, false);
    expect(mobileScreen()).toBeNull();
    expect(await sheet()).toBeVisible();
    expect(mobileScreen()).toContainElement(screen.getByRole("article", { name: /character sheet/ }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByRole("listbox", { name: "My characters" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit sheet" })).not.toBeInTheDocument();

    await user.selectOptions(switcher(), "Old Bram");
    expect(await sheet("Old Bram")).toBeVisible();
    await waitFor(() => expect(currentUrl()).toBe(`/compendium?entity=${bramId}&view=mine`));
    await go(mine);
    expect(await sheet()).toBeVisible();
    expect(switcher()).toHaveValue(String(pcId));
  });

  test.each([
    [820, "mine", false, true],
    [821, "mine", false, false],
    [820, "browse", false, false],
    [820, "mine", true, false],
  ])("at %i the outer panels give the page to the sheet only for a player's My characters (view %s, GM %s)", async (width, view, isGm, filled) => {
    installMatchMedia(width);
    serveCharacters();
    renderCompendium(`${url}&view=${view}`, isGm);
    expect(await screen.findByRole("article", { name: new RegExp(nerisVoss.entity.name) })).toBeVisible();
    const page = screen.getByRole("heading", { name: "Compendium" }).closest("[data-group]")!.parentElement!;
    expect(page.hasAttribute("data-mobile-sheet")).toBe(filled);
    // The reader stays mounted for the other sections; the stylesheet hides it, by the ids the
    // library puts on the elements it styles inline.
    expect(screen.getByRole("separator")).toBeInTheDocument();
    for (const id of ["compendium-finder", "compendium-reader"]) {
      const panel = document.getElementById(id)!;
      expect(panel.parentElement).toHaveAttribute("data-group");
      expect(panel.style.display).toBe("flex");
    }
  });

  test("another section keeps its own layout, and coming back shows the sheet on the same tab", async () => {
    installMatchMedia(810);
    const user = userEvent.setup();
    serveCharacters();
    renderCompendium(`${mine}&tab=spells`, false);
    await sheet();
    const page = screen.getByRole("heading", { name: "Compendium" }).closest("[data-group]")!.parentElement!;
    await user.click(section("Items"));
    expect(page).not.toHaveAttribute("data-mobile-sheet");
    expect(screen.queryByRole("article", { name: /character sheet/ })).not.toBeInTheDocument();
    await user.click(section("Entities"));
    expect(page).toHaveAttribute("data-mobile-sheet");
    expect(within(await sheet()).getByRole("tab", { name: "Spells" })).toHaveAttribute("aria-selected", "true");
  });

  test("a dirty build asks before the switcher or New character leaves it", async () => {
    const user = userEvent.setup();
    serveCharacters();
    renderCompendium(mine, false);
    await sheet();
    await user.click(screen.getByRole("button", { name: "Actions for Neris Voss" }));
    await user.click(screen.getByRole("menuitem", { name: "Build" }));
    expect(await screen.findByRole("button", { name: "Back to sheet" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Basics" }));
    await user.type(await screen.findByRole("textbox", { name: "Progression notes" }), "Training soon.");
    const answer = async (name: string) => user.click(
      within(await screen.findByRole("group", { name: "Discard unsaved build changes?" })).getByRole("button", { name }),
    );

    await user.selectOptions(switcher(), "Old Bram");
    await answer("Keep editing");
    expect(switcher()).toHaveValue(String(pcId));
    expect(screen.getByRole("textbox", { name: "Progression notes" })).toHaveValue("Training soon.");

    await user.click(screen.getByRole("button", { name: "New character" }));
    await answer("Keep editing");
    expect(screen.queryByRole("form", { name: "New character" })).not.toBeInTheDocument();

    await user.selectOptions(switcher(), "Old Bram");
    await answer("Discard changes");
    expect(await sheet("Old Bram")).toBeVisible();
    expect(screen.queryByRole("form", { name: "Build" })).not.toBeInTheDocument();
  });

  test("New character takes the page; Cancel or a link returns to a sheet", async () => {
    const user = userEvent.setup();
    serveCharacters();
    renderCompendium(mine, false);
    await sheet();
    await user.click(screen.getByRole("button", { name: "New character" }));
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveFocus();
    expect(screen.queryByRole("article", { name: /character sheet/ })).not.toBeInTheDocument();
    await user.click(within(screen.getByRole("form", { name: "New character" })).getByRole("button", { name: "Cancel" }));
    expect(await sheet()).toBeVisible();

    await user.click(screen.getByRole("button", { name: "New character" }));
    await go(`/compendium?entity=${bramId}&view=mine`);
    expect(await sheet("Old Bram")).toBeVisible();
    expect(screen.queryByRole("form", { name: "New character" })).not.toBeInTheDocument();
  });

  test("a link to the character already selected closes the form, on the page or on coming back to it", async () => {
    const user = userEvent.setup();
    serveCharacters();
    renderCompendium(mine, false);
    await user.click(within(await sheet()).getByRole("tab", { name: "Spells" }));
    const form = () => screen.queryByRole("form", { name: "New character" });
    const link = `${url}&tab=play&view=mine`;
    for (const away of [null, "/encounter-manager"]) {
      await user.click(screen.getByRole("button", { name: "New character" }));
      if (away) await go(away);
      await go(link);
      expect(form()).not.toBeInTheDocument();
      expect(within(await sheet()).getByRole("tab", { name: "Play" })).toHaveAttribute("aria-selected", "true");
    }
  });

  test("another section or page keeps the form and the typed name", async () => {
    const user = userEvent.setup();
    serveCharacters();
    renderCompendium(mine, false);
    await sheet();
    await user.click(screen.getByRole("button", { name: "New character" }));
    await user.type(screen.getByRole("textbox", { name: "Name" }), "Wren");
    await user.click(section("Items"));
    await user.click(section("Entities"));
    await go("/notes");
    await go("/compendium");
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("Wren");
  });

  test.each([[820, 821], [821, 820]])("the typed name survives resizing from %i to %i and back", async (from, to) => {
    installMatchMedia(from, { pointer: "coarse" });
    const user = userEvent.setup();
    serveCharacters();
    renderCompendium(mine, false);
    await sheet();
    await user.click(screen.getByRole("button", { name: "New character" }));
    const name = () => screen.getByRole("textbox", { name: "Name" });
    // Not typed: jsdom has no geometry, so beside the split panels a click lands on the separator.
    const enter = (value: string) => void fireEvent.change(name(), { target: { value } });
    enter("Wren");
    act(() => setViewportWidth(to));
    expect(name()).toHaveValue("Wren");
    enter("Wrena");
    expect(name()).toHaveValue("Wrena");
    act(() => setViewportWidth(from));
    expect(name()).toHaveValue("Wrena");

    await user.click(within(screen.getByRole("form", { name: "New character" })).getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "New character" }));
    expect(name()).toHaveValue("");
  });

  test("a first character is created from the full page and opens in Build", async () => {
    const user = userEvent.setup();
    const created = { ...newPc.entity, gm: { hidden: false, libraryHidden: false } };
    let summaries: (typeof created)[] = [];
    serveCharacters();
    server.use(
      http.get("/api/dnd5e/entities/mine", () => json({ entities: summaries })),
      http.post("/api/dnd5e/entities/mine", () => {
        summaries = [created];
        return json({ entity: newPc.entity }, 201);
      }),
      http.get("/api/dnd5e/pc-options", () => json({ rows: [], total: 0, offset: 0, limit: 25 })),
    );
    renderCompendium("/compendium?section=entities", false);
    const form = within(await screen.findByRole("form", { name: "Create your character" }));
    await user.type(form.getByRole("textbox", { name: "Name" }), "Old Bram");
    await user.click(form.getByRole("button", { name: "Create character" }));
    expect(await screen.findByRole("button", { name: "Back to sheet" })).toHaveFocus();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(await sheet("Old Bram")).toBeVisible();
  });

  test("a link to a character that is not theirs offers the way back", async () => {
    const user = userEvent.setup();
    const reads = serveCharacters();
    renderCompendium(`/compendium?entity=${npc.templateId}&view=mine`, false);
    expect(await screen.findByText("This character is not one of yours in this campaign.")).toBeVisible();
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
    expect(reads).not.toContain(npc.templateId);
    await user.click(screen.getByRole("button", { name: "Show Neris Voss" }));
    expect(await sheet()).toBeVisible();
  });
});
