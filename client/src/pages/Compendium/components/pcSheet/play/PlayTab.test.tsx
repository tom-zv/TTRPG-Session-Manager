import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import type { PcCommandOutcome } from "../adapter.js";
import { NERIS_IDS, nerisVoss, reprojectSheet } from "../testSupport/fixtures.js";
import { deferred, renderSheet } from "../testSupport/renderSheet.js";
import { http } from "msw";
import type { SpellSummary } from "shared/domain/dnd5e/spell.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { testCampaign, testUser } from "src/test/render.js";
import { PcSheetFrame } from "../PcSheetFrame.js";
import { PlayTab } from "./PlayTab.js";
import { CatalogSpellPreviews } from "./SpellActionPreview.js";

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
});

afterEach(() => {
  vi.useRealTimers();
});

const grantNames = [...nerisVoss.build.features, ...nerisVoss.legacyFeatures].map(grant => grant.name);
const region = (name: string | RegExp) => screen.getByRole("region", { name });

describe("Play on a wide sheet", () => {
  test("shows all 18 skills with Arcana +10 marked Expertise", () => {
    renderSheet(<PlayTab layout="wide" />, { sheet: nerisVoss });
    const skillsRegion = region("Skills");
    const skills = within(within(skillsRegion).getByRole("list")).getAllByRole("button");
    expect(skills).toHaveLength(18);
    const arcana = within(skillsRegion).getByRole("button", { name: /arcana/i });
    expect(arcana).toHaveTextContent("+10");
    expect(arcana).toHaveTextContent("INT");
    expect(arcana).toHaveTextContent("Expertise");
  });

  test("names every acquired grant once in Features & traits without opening anything", () => {
    renderSheet(<PlayTab layout="wide" />, { sheet: nerisVoss });
    const features = region("Features & traits");
    expect(grantNames).toHaveLength(9);
    for (const name of grantNames) {
      expect(within(features).getAllByRole("button", { name })).toHaveLength(1);
    }
    expect(within(features).getByRole("button", { name: "Ink-Stained Familiar" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  test("hovering a name opens its full text after the preview delay", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderSheet(<PlayTab layout="wide" />, { sheet: nerisVoss });
    await user.hover(within(region("Features & traits")).getByRole("button", { name: "Fey Ancestry" }));
    await act(async () => vi.advanceTimersByTime(300));
    expect(screen.getByRole("dialog", { name: "Fey Ancestry" }))
      .toHaveTextContent("You have Advantage on saving throws you make to avoid or end the Charmed condition.");
  });

  test("focus peeks, Enter pins, Escape closes and returns focus to the name", async () => {
    const user = userEvent.setup();
    renderSheet(<PlayTab layout="wide" />, { sheet: nerisVoss });
    const name = within(region("Features & traits")).getByRole("button", { name: "Magical Cunning" });
    // Reach the name from the keyboard so it matches :focus-visible.
    act(() => within(region("Features & traits")).getByRole("button", { name: "Potent Cantrip" }).focus());
    await user.tab();
    expect(name).toHaveFocus();
    const peek = screen.getByRole("dialog", { name: "Magical Cunning" });
    expect(peek).toHaveTextContent("Perform a 1-minute rite to regain half your expended Pact Magic slots");

    await user.keyboard("{Enter}");
    expect(screen.getByRole("button", { name: "Close Magical Cunning" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Magical Cunning" })).not.toBeInTheDocument();
    expect(name).toHaveFocus();
  });

  test("Open in Features switches to the grant in Features", async () => {
    const user = userEvent.setup();
    const onTabChange = vi.fn();
    renderSheet(<PlayTab layout="wide" onTabChange={onTabChange} />, { sheet: nerisVoss });
    await user.click(within(region("Features & traits")).getByRole("button", { name: "Magic Initiate (Wizard)" }));
    const preview = screen.getByRole("dialog", { name: "Magic Initiate (Wizard)" });
    expect(preview).toHaveTextContent("Granted by Sage");
    await user.click(within(preview).getByRole("button", { name: "Open in Features" }));
    expect(onTabChange).toHaveBeenCalledWith("features", { grantId: NERIS_IDS.magicInitiate });
    expect(screen.queryByRole("dialog", { name: "Magic Initiate (Wizard)" })).not.toBeInTheDocument();
  });

  test("lists Training as tag chips on desktop and shows spell slot chips with Spells link", async () => {
    const user = userEvent.setup();
    const onTabChange = vi.fn();
    renderSheet(<PlayTab layout="wide" onTabChange={onTabChange} />, { sheet: nerisVoss });
    const training = within(region("Training"));
    for (const language of ["Common", "Elvish", "Draconic"]) {
      expect(training.getByText(language)).toBeInTheDocument();
    }
    const limited = within(region("Limited uses"));
    expect(limited.getByLabelText("Level 1 spell slots: 3 of 4 remaining")).toBeInTheDocument();
    await user.click(limited.getByRole("button", { name: "Spells →" }));
    expect(onTabChange).toHaveBeenCalledWith("spells");
  });

  test("filters skills with the All / Proficient toggle and opens skill derivation preview", async () => {
    const user = userEvent.setup();
    renderSheet(<PlayTab layout="wide" />, { sheet: nerisVoss });
    const skillsRegion = region("Skills");
    const skillButtons = () => within(within(skillsRegion).getByRole("list")).getAllByRole("button");
    const allToggle = within(skillsRegion).getByRole("button", { name: "All" });
    const proficientToggle = within(skillsRegion).getByRole("button", { name: "Proficient" });
    expect(allToggle).toHaveAttribute("aria-pressed", "true");
    expect(proficientToggle).toHaveAttribute("aria-pressed", "false");

    await user.click(proficientToggle);
    expect(proficientToggle).toHaveAttribute("aria-pressed", "true");
    expect(skillButtons()).toHaveLength(5);
    expect(within(skillsRegion).queryByRole("button", { name: /athletics/i })).not.toBeInTheDocument();

    await user.click(within(skillsRegion).getByRole("button", { name: /arcana/i }));
    const preview = screen.getByRole("dialog", { name: /arcana/i });
    expect(preview).toHaveTextContent("Intelligence modifier");
    expect(preview).toHaveTextContent("Expertise");
    await user.keyboard("{Escape}");

    await user.click(allToggle);
    expect(skillButtons()).toHaveLength(18);
  });
});

describe("Play on a compact sheet", () => {
  test("puts actions and limited uses before abilities, with skills and features one disclosure away", async () => {
    const user = userEvent.setup();
    renderSheet(<PlayTab layout="compact" />, { sheet: nerisVoss });
    const order = ["Actions", "Limited uses", /^Abilities & saves/].map(name => region(name));
    expect(order[0].compareDocumentPosition(order[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(order[1].compareDocumentPosition(order[2]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const skills = screen.getByRole("button", { name: "All skills 18" });
    const features = screen.getByRole("button", { name: "Features & traits 9" });
    expect(skills).toHaveAttribute("aria-expanded", "false");
    expect(features).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: /^.*Athletics/ })).not.toBeInTheDocument();
    expect(screen.getByText(/Arcana \+10, History \+7, Insight \+4, Investigation \+7, Stealth \+5/)).toBeVisible();
    expect(screen.queryByRole("region", { name: "Training" })).not.toBeInTheDocument();

    await user.click(skills);
    expect(skills).toHaveAttribute("aria-expanded", "true");
    expect(within(region("All skills 18")).getAllByRole("button", { name: /[+−]\d/ })).toHaveLength(18);
  });

  test("the quick variant omits Training", () => {
    renderSheet(<PlayTab layout="wide" variant="quick" />, { sheet: nerisVoss });
    expect(region("Actions")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Training" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "All skills 18" })).toHaveAttribute("aria-expanded", "false");
  });
});

describe("Counters without optimism", () => {
  const pactId = `pact:${NERIS_IDS.warlock}` as const;
  const pact = () => screen.getByRole("status", { name: "Pact Magic (level 1) remaining" });
  const spendPip = () => screen.getByRole<HTMLButtonElement>("button", { name: "Spend one Pact Magic (level 1) use (pip 1)" });
  const restorePip = (index = 2) => screen.getByRole("button", { name: `Restore one Pact Magic (level 1) use (pip ${index})` });

  test("a pending spend changes nothing; a conflict shows the returned state and a note", async () => {
    const user = userEvent.setup();
    const pending = deferred<PcCommandOutcome>();
    const { recorder } = renderSheet(<PlayTab layout="compact" variant="quick" />, { sheet: nerisVoss, run: () => pending.promise });
    expect(pact()).toHaveTextContent("1 / 2");

    await user.click(spendPip());
    expect(pact()).toHaveTextContent("1 / 2");
    expect(spendPip()).toBeDisabled();
    expect(restorePip(2)).toBeDisabled();

    const spentElsewhere = reprojectSheet(nerisVoss, {
      play: { ...nerisVoss.play, spent: { ...nerisVoss.play.spent, [pactId]: 2 } },
      revisions: { ...nerisVoss.revisions, play: 13 },
    });
    await act(async () => pending.resolve({ kind: "conflict", sheet: spentElsewhere, reason: "The pool has too few uses remaining." }));
    expect(pact()).toHaveTextContent("0 / 2");
    expect(screen.getByText(
      "Changed elsewhere, so this was not applied. The pool has too few uses remaining. Pact Magic (level 1): 0 of 2 left.",
    )).toBeInTheDocument();
    expect(recorder.runs).toEqual([{ kind: "spendPool", poolId: pactId, amount: 1, expected: { build: 3, play: 12 } }]);
    expect(screen.queryByRole("button", { name: /Spend one Pact Magic \(level 1\) use/ })).not.toBeInTheDocument();
    expect(restorePip(1)).toBeEnabled();
    expect(restorePip(2)).toBeEnabled();
  });

  test("01-R1: when a pending pip loses focus to body (as in a real browser), focus returns to that pip on settlement", async () => {
    const user = userEvent.setup();
    const pending = deferred<PcCommandOutcome>();
    renderSheet(<PlayTab layout="compact" variant="quick" />, { sheet: nerisVoss, run: () => pending.promise });

    const firstPip = spendPip();
    await user.click(firstPip);
    expect(firstPip).toBeDisabled();
    // Mimic browser behavior where disabling the active button drops focus to body
    // (jsdom ignores .blur() on a disabled button).
    act(() => {
      firstPip.disabled = false;
      firstPip.blur();
      firstPip.disabled = true;
    });
    expect(document.activeElement).toBe(document.body);

    const spent = reprojectSheet(nerisVoss, {
      play: { ...nerisVoss.play, spent: { ...nerisVoss.play.spent, [pactId]: 2 } },
      revisions: { ...nerisVoss.revisions, play: 13 },
    });
    await act(async () => pending.resolve({ kind: "ok", sheet: spent }));
    expect(pact()).toHaveTextContent("0 / 2");
    expect(restorePip(1)).toHaveFocus();
  });

  test("after a failed transport, Retry refreshes before another spend is allowed", async () => {
    const user = userEvent.setup();
    let attempt = 0;
    const refresh = vi.fn(async () => {});
    const { recorder } = renderSheet(<PlayTab layout="compact" variant="quick" />, {
      sheet: nerisVoss,
      refresh,
      run: (_command, current) => {
        attempt += 1;
        if (attempt === 1) return { kind: "failed", message: "Network error.", retryable: true };
        return { kind: "ok", sheet: reprojectSheet(current, { play: { ...current.play, spent: { ...current.play.spent, [pactId]: 2 } } }) };
      },
    });

    await user.click(spendPip());
    await screen.findByText("Network error.");
    expect(pact()).toHaveTextContent("1 / 2");
    expect(spendPip()).toBeDisabled();
    expect(refresh).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(spendPip()).toBeEnabled());
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(recorder.runs).toHaveLength(1);

    await user.click(spendPip());
    await waitFor(() => expect(pact()).toHaveTextContent("0 / 2"));
    expect(recorder.runs).toHaveLength(2);
  });
});

describe("Quick cast choice", () => {
  test("paying with Pact Magic sends one cast with the Pact pool and keeps the Wizard source and DC", async () => {
    const user = userEvent.setup();
    const { recorder } = renderSheet(<PlayTab layout="compact" variant="quick" />, { sheet: nerisVoss });
    await user.click(screen.getByRole("button", { name: "Cast Burning Hands" }));
    const dialog = screen.getByRole("dialog", { name: "Cast Burning Hands" });
    expect(dialog).toHaveTextContent("Wizard · Save DC 15");
    const choices = within(dialog).getAllByRole("radio").map(radio => radio.closest("label")?.textContent);
    expect(choices).toEqual([
      "Level 1 spell slots · 3 of 4 left",
      "Level 2 spell slots · 1 of 3 left · cast at level 2",
      "Pact Magic (level 1) · 1 of 2 left",
    ]);

    await user.click(within(dialog).getByRole("radio", { name: /Pact Magic/ }));
    expect(dialog).toHaveTextContent("Wizard · Save DC 15");
    await user.click(within(dialog).getByRole("button", { name: "Cast" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Cast Burning Hands" })).not.toBeInTheDocument());
    expect(recorder.runs).toEqual([{
      kind: "cast", sourceId: NERIS_IDS.wizardSource, spellId: NERIS_IDS.burningHands,
      payment: { kind: "slot", poolId: `pact:${NERIS_IDS.warlock}` }, expected: { build: 3, play: 12 },
    }]);
    expect(screen.getByRole("status", { name: "Pact Magic (level 1) remaining" })).toHaveTextContent("0 / 2");
  });
});

describe("Spell actions (06-R2, 06-R3, 06-R4)", () => {
  const actionRow = (castName: string) => screen.getByRole("button", { name: castName }).closest("li") as HTMLElement;

  test("a rejected cast does not claim the spell was cast", async () => {
    const user = userEvent.setup();
    renderSheet(<PlayTab layout="wide" />, {
      sheet: nerisVoss,
      run: (_command, current) => ({ kind: "conflict", sheet: current, reason: "The pool has too few uses remaining." }),
    });
    await user.click(screen.getByRole("button", { name: "Cast Burning Hands" }));
    const dialog = screen.getByRole("dialog", { name: "Cast Burning Hands" });
    await user.click(within(dialog).getByRole("radio", { name: /Pact Magic/ }));
    await user.click(within(dialog).getByRole("button", { name: "Cast" }));
    const note = await within(dialog).findByText(/changed elsewhere/i);
    expect(note).toHaveTextContent("not applied");
    expect(note).toHaveTextContent("The pool has too few uses remaining.");
    expect(note).toHaveTextContent("Pact Magic (level 1): 1 of 2 left.");
    expect(note).not.toHaveTextContent(/cast burning hands/i);
  });

  test("a leveled spell action shows every eligible pool's state inline without choosing one", () => {
    const { recorder } = renderSheet(<PlayTab layout="wide" />, { sheet: nerisVoss });
    const slots = within(actionRow("Cast Burning Hands")).getByRole("list", { name: "Burning Hands slots" });
    expect(within(slots).getAllByRole("listitem").map(item => item.textContent)).toEqual([
      "Level 1 spell slots 3 / 4",
      "Level 2 spell slots 1 / 3",
      "Pact Magic (level 1) 1 / 2",
    ]);
    expect(recorder.runs).toEqual([]);
  });

  test("a spell action name previews the sheet's own spell text from the keyboard and returns focus", async () => {
    const user = userEvent.setup();
    renderSheet(<PlayTab layout="wide" />, { sheet: nerisVoss });
    const actions = region("Actions");
    const name = within(actions).getByRole("button", { name: "Fire Bolt" });
    await user.click(name);
    const preview = screen.getByRole("dialog", { name: "Fire Bolt" });
    expect(preview).toHaveTextContent("Cantrip · Wizard");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Fire Bolt" })).not.toBeInTheDocument();
    expect(name).toHaveFocus();
  });

  test("inside CatalogSpellPreviews a catalog spell action previews the catalog spell", async () => {
    const fireBolt: SpellSummary = {
      id: 31, name: "Fire Bolt", source: "XPHB", level: 0, school: "evocation", ritual: false, concentration: false,
      castingTime: "1 action", castingUnit: "action", components: { v: true, s: true, m: false },
      classes: ["wizard"], damageTypes: ["fire"], saves: [], aliases: [],
    };
    server.use(
      http.get("/api/dnd5e/spells", () => json({ spells: [fireBolt] })),
      http.get("/api/dnd5e/spells/:id", () => json({ spell: {
        ...fireBolt, range: "120 feet", materialConsumed: false, duration: "Instantaneous", conditions: [], locallyEdited: false,
        description: "You hurl a mote of fire at a creature or an object within range.",
      } })),
    );
    const user = userEvent.setup();
    renderSheet(<CatalogSpellPreviews><PlayTab layout="wide" /></CatalogSpellPreviews>, {
      sheet: nerisVoss,
      providers: { user: testUser(), campaigns: [testCampaign()] },
    });
    await user.click(await within(region("Actions")).findByRole("button", { name: "Fire Bolt" }));
    const preview = screen.getByRole("dialog", { name: "Fire Bolt" });
    expect(await within(preview).findByText(/You hurl a mote of fire/)).toBeInTheDocument();
    expect(within(preview).getByRole("link", { name: "Open in Compendium" })).toHaveAttribute("href", "/compendium?spell=31");
  });
});


test("damage spanning temporary and current HP uses one command and the returned values", async () => {
  const user = userEvent.setup();
  const sheet = reprojectSheet(nerisVoss, {
    context: {
      ...nerisVoss.context,
      capabilities: { ...nerisVoss.context.capabilities, commands: [...nerisVoss.context.capabilities.commands, "damage"] },
    },
  });
  const { recorder } = renderSheet(<PcSheetFrame tab="play" onTabChange={() => {}} />, { sheet });
  await user.click(screen.getByRole("button", { name: /Hit points.*Edit vitals/ }));
  await user.type(screen.getByRole("spinbutton", { name: "Amount" }), "6");
  await user.click(screen.getByRole("button", { name: "Damage" }));
  expect(recorder.runs).toEqual([{ kind: "damage", amount: 6, expected: { build: sheet.revisions.build, play: sheet.revisions.play } }]);
  expect(await screen.findByRole("button", { name: /Hit points 27.*40.*Edit vitals/ })).toBeVisible();
  expect(screen.getByRole("textbox", { name: "Temporary HP" })).toHaveValue("0");
});
