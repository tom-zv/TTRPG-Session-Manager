import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { KeyboardShortcutsProvider } from "src/app/contexts/KeyboardShortcutsContext.js";
import type { PcConditionId, PcFeature, PcFeatureId } from "shared/DTO/pcSheets/types.js";
import type { PcSheetFocus, PcSheetTab, PcCommandOutcome } from "./adapter.js";
import { BrowserActiveContext } from "../browser/BrowserLayout.js";
import { PcSheetFrame, type PcSheetFrameProps } from "./PcSheetFrame.js";
import { BOUND_ENCOUNTER_NAME, boundNeris, nerisVoss, reprojectSheet } from "./testSupport/fixtures.js";
import { applyLocally, deferred, renderSheet, type RenderSheetOptions } from "./testSupport/renderSheet.js";
import { realSheet } from "./testSupport/realShapes.js";
import { statusChips } from "./play/VitalsStrip.js";

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
});

type FrameOptions = Partial<Omit<PcSheetFrameProps, "tab" | "onTabChange">> & {
  initialTab?: PcSheetTab;
  onTabChange?: (tab: PcSheetTab, focus?: PcSheetFocus) => void;
};

function ControlledFrame({ initialTab = "play", onTabChange, ...props }: FrameOptions) {
  const [tab, setTab] = useState(initialTab);
  return (
    <PcSheetFrame
      layout="wide"
      {...props}
      tab={tab}
      onTabChange={(next, focus) => {
        onTabChange?.(next, focus);
        setTab(next);
      }}
    />
  );
}

const renderFrame = (frame: FrameOptions = {}, options: Partial<RenderSheetOptions> = {}) =>
  renderSheet(<ControlledFrame {...frame} />, { sheet: nerisVoss, ...options });

describe("PcSheetFrame tabs", () => {
  test("arrow keys, Home and End move the selection and focus and report the tab", async () => {
    const user = userEvent.setup();
    const onTabChange = vi.fn();
    renderFrame({ onTabChange });
    const play = screen.getByRole("tab", { name: "Play" });
    expect(play).toHaveAttribute("aria-selected", "true");

    act(() => play.focus());
    await user.keyboard("{ArrowRight}");
    const spells = screen.getByRole("tab", { name: "Spells" });
    expect(spells).toHaveAttribute("aria-selected", "true");
    expect(spells).toHaveFocus();
    expect(screen.getByRole("tabpanel", { name: "Spells" })).toBeInTheDocument();

    await user.keyboard("{End}");
    expect(screen.getByRole("tab", { name: "Story" })).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("tab", { name: "Play" })).toHaveFocus();
    await user.keyboard("{ArrowLeft}{Home}");
    expect(screen.getByRole("tab", { name: "Play" })).toHaveAttribute("aria-selected", "true");
    expect(onTabChange.mock.calls.map(([tab]) => tab)).toEqual(["spells", "story", "play", "story", "play"]);
  });

  test("a tab without a panel from the host says it is not available", () => {
    renderFrame({ initialTab: "gear", panels: { spells: <p>Spell panel</p> } });
    expect(within(screen.getByRole("tabpanel", { name: "Gear" })).getByText("Not available here.")).toBeInTheDocument();
  });
});

describe("PcSheetFrame with a subset of tabs", () => {
  const combat: readonly PcSheetTab[] = ["play", "spells", "features", "gear"];
  const tabNames = () => screen.getAllByRole("tab").map(tab => tab.textContent);

  test("offers only those tabs, and arrows, Home, End and the tab shortcuts cycle within them", async () => {
    const user = userEvent.setup();
    const onTabChange = vi.fn();
    // The `,` and `.` tab shortcuts run only on the active Compendium section.
    renderSheet(
      <KeyboardShortcutsProvider>
        <BrowserActiveContext.Provider value={true}><ControlledFrame visibleTabs={combat} onTabChange={onTabChange} /></BrowserActiveContext.Provider>
      </KeyboardShortcutsProvider>,
      { sheet: nerisVoss },
    );
    expect(tabNames()).toEqual(["Play", "Spells", "Features", "Gear"]);

    act(() => screen.getByRole("tab", { name: "Play" }).focus());
    await user.keyboard("{End}");
    expect(screen.getByRole("tab", { name: "Gear" })).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("tab", { name: "Play" })).toHaveFocus();
    await user.keyboard("{ArrowLeft}");
    expect(screen.getByRole("tab", { name: "Gear" })).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{Home}");
    expect(screen.getByRole("tab", { name: "Play" })).toHaveFocus();
    await user.keyboard(",");
    expect(screen.getByRole("tab", { name: "Gear" })).toHaveAttribute("aria-selected", "true");
    await user.keyboard(".");
    expect(screen.getByRole("tab", { name: "Play" })).toHaveAttribute("aria-selected", "true");
    expect(onTabChange.mock.calls.map(([tab]) => tab)).toEqual(["gear", "play", "gear", "play", "gear", "play"]);
  });

  test("a tab outside the list shows the first one, without asking the host to change it", () => {
    const onTabChange = vi.fn();
    renderFrame({ initialTab: "story", visibleTabs: ["spells", "gear"], onTabChange, panels: { spells: <p>Spell panel</p> } });
    const spells = screen.getByRole("tab", { name: "Spells" });
    expect(spells).toHaveAttribute("aria-selected", "true");
    expect(spells).toHaveAttribute("tabindex", "0");
    const panel = screen.getByRole("tabpanel", { name: "Spells" });
    expect(panel).toHaveTextContent("Spell panel");
    expect(spells).toHaveAttribute("aria-controls", panel.id);
    expect(onTabChange).not.toHaveBeenCalled();
  });

  test("a quick sheet is Play without tabs by default, and keeps its header above the tabs it is given", async () => {
    const user = userEvent.setup();
    const { unmount } = renderFrame({ variant: "quick", initialTab: "spells" }, { sheet: boundNeris });
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
    expect(screen.getByText("Change HP on the board.")).toBeInTheDocument();
    unmount();

    renderFrame({ variant: "quick", visibleTabs: combat, panels: { spells: <p>Spell panel</p> } }, { sheet: boundNeris });
    expect(tabNames()).toEqual(["Play", "Spells", "Features", "Gear"]);
    expect(screen.getByText("Change HP on the board.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Short rest" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "Spells" }));
    expect(screen.getByRole("tabpanel", { name: "Spells" })).toHaveTextContent("Spell panel");
    expect(screen.getByText("Change HP on the board.")).toBeInTheDocument();
  });
});

describe("PcSheetFrame while bound to an encounter", () => {
  test("the live sheet replaces death saves with Stable until an explicit death", () => {
    const context = structuredClone(boundNeris.context);
    const { authority } = context;
    if (authority.kind !== "live") throw new Error("Expected a live sheet");
    authority.vitals.currentHp = 0;
    authority.combat.stable = true;
    const chips = () => statusChips(reprojectSheet(boundNeris, { context }));
    expect(chips()).toContain("Stable");
    expect(chips().some(label => label.startsWith("Death saves"))).toBe(false);
    authority.vitals.exhaustion = 6;
    expect(chips()).toContain("Dead");
    expect(chips()).not.toContain("Stable");
  });

  test("shows the live binding, combat status and read-only vitals with rests disabled for a visible reason", () => {
    renderFrame({ liveEncounterName: BOUND_ENCOUNTER_NAME }, { sheet: boundNeris });
    expect(screen.getByText("Live in Ambush at the ford")).toBeInTheDocument();
    const status = screen.getByRole("list", { name: "Status" });
    expect(within(status).getByText("Concentrating")).toBeInTheDocument();
    expect(within(status).getByText("Reaction used")).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Hit points 22 / 40" })).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Change hit points" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit conditions" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /edit vitals/i })).not.toBeInTheDocument();

    const shortRest = screen.getByRole("button", { name: "Short rest" });
    const longRest = screen.getByRole("button", { name: "Long rest" });
    expect(shortRest).toBeDisabled();
    expect(longRest).toBeDisabled();
    expect(shortRest).toHaveAccessibleDescription(/encounter controls hit points/i);
    expect(screen.getByText(/rests are unavailable while the encounter controls hit points/i)).toBeVisible();
  });
});

describe("PcSheetFrame play-state commands", () => {
  test("the XP chip opens an anchored editor that sends one play command and returns focus", async () => {
    const user = userEvent.setup();
    const { recorder } = renderFrame();
    expect(screen.queryByRole("button", { name: "Set XP" })).not.toBeInTheDocument();
    const chip = screen.getByRole("button", { name: "Experience 14,000 XP. Edit experience points" });
    await user.click(chip);
    const editor = screen.getByRole("dialog", { name: "Edit experience points" });
    expect(chip).toHaveAttribute("aria-controls", editor.id);
    const input = within(editor).getByLabelText("Experience points");
    expect(input).toHaveFocus();
    await user.clear(input);
    await user.type(input, "14500");
    await user.click(within(editor).getByRole("button", { name: "Save XP" }));
    await waitFor(() => expect(screen.getByRole("button", { name: /experience 14,500 xp/i })).toBeInTheDocument());
    expect(screen.queryByRole("dialog", { name: "Edit experience points" })).not.toBeInTheDocument();
    expect(chip).toHaveFocus();
    expect(recorder.runs).toEqual([{ kind: "setXp", xp: 14500, expected: { play: 12 } }]);
  });

  test("Escape closes the XP editor without sending anything", async () => {
    const user = userEvent.setup();
    const { recorder } = renderFrame();
    const chip = screen.getByRole("button", { name: /edit experience points/i });
    await user.click(chip);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Edit experience points" })).not.toBeInTheDocument();
    expect(chip).toHaveFocus();
    expect(recorder.runs).toEqual([]);
  });

  test("HP opens an anchored vitals popover that closes on Escape and on an outside press", async () => {
    const user = userEvent.setup();
    renderFrame();
    const hp = screen.getByRole("button", { name: /hit points 29 \/ 40 \+4 temp\. edit vitals/i });
    expect(hp).toHaveAttribute("aria-expanded", "false");
    await user.click(hp);
    const vitals = screen.getByRole("dialog", { name: "Edit vitals" });
    expect(hp).toHaveAttribute("aria-expanded", "true");
    expect(hp).toHaveAttribute("aria-controls", vitals.id);
    expect(within(vitals).getByLabelText("Current HP")).toHaveFocus();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Edit vitals" })).not.toBeInTheDocument();
    expect(hp).toHaveFocus();

    await user.click(hp);
    await user.click(screen.getByRole("tab", { name: "Play" }));
    expect(screen.queryByRole("dialog", { name: "Edit vitals" })).not.toBeInTheDocument();
  });

  test("an XP save that lands after its editor closed updates the chip without taking focus from vitals", async () => {
    const user = userEvent.setup();
    const pending = deferred<PcCommandOutcome>();
    const { recorder } = renderFrame({}, { run: () => pending.promise });
    const chip = screen.getByRole("button", { name: /edit experience points/i });
    await user.click(chip);
    const input = within(screen.getByRole("dialog", { name: "Edit experience points" })).getByLabelText("Experience points");
    await user.clear(input);
    await user.type(input, "14500");
    await user.keyboard("{Enter}");
    expect(recorder.runs).toEqual([{ kind: "setXp", xp: 14500, expected: { play: 12 } }]);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Edit experience points" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /edit vitals/i }));
    const current = within(screen.getByRole("dialog", { name: "Edit vitals" })).getByLabelText("Current HP");
    expect(current).toHaveFocus();

    const saved = reprojectSheet(nerisVoss, { play: { ...nerisVoss.play, xp: 14500 }, revisions: { ...nerisVoss.revisions, play: 13 } });
    await act(async () => pending.resolve({ kind: "ok", sheet: saved }));
    expect(screen.getByRole("button", { name: /experience 14,500 xp/i })).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Edit vitals" })).toBeInTheDocument();
    expect(current).toHaveFocus();
  });

  test("closing vitals leaves focus on a pressed control, or on HP when the press had no focus target", async () => {
    const user = userEvent.setup();
    renderFrame();
    const hp = screen.getByRole("button", { name: /edit vitals/i });

    await user.click(hp);
    await user.click(screen.getByRole("heading", { name: "Neris Voss" }));
    expect(screen.queryByRole("dialog", { name: "Edit vitals" })).not.toBeInTheDocument();
    expect(hp).toHaveFocus();

    await user.click(hp);
    const play = screen.getByRole("tab", { name: "Play" });
    await user.click(play);
    expect(screen.queryByRole("dialog", { name: "Edit vitals" })).not.toBeInTheDocument();
    expect(play).toHaveFocus();

    await user.click(hp);
    await user.click(within(screen.getByRole("dialog", { name: "Edit vitals" })).getByRole("button", { name: "Close vitals" }));
    expect(hp).toHaveFocus();

    await user.click(hp);
    await user.keyboard("{Escape}");
    expect(hp).toHaveFocus();

    // A later click on plain text, after focus moved on, does not pull focus back to HP.
    act(() => play.focus());
    await user.click(screen.getByRole("heading", { name: "Neris Voss" }));
    expect(hp).not.toHaveFocus();
  });

  test("the HP line reflects the health band", () => {
    renderFrame({}, { sheet: reprojectSheet(nerisVoss, { currentHp: 10 }) });
    const line = screen.getByRole("button", { name: /hit points 10 \/ 40/i }).parentElement;
    expect(line).toHaveAttribute("data-health", "critical");
  });

  test.each(["highElfHeld", "highElfHidden"] as const)("10cut-R1: %s takes precedence over a stray typed lineage", name => {
    const elf = realSheet(name);
    const sheet = { ...elf, lineageFeatureId: elf.build.features[0].id };
    renderFrame({}, { sheet: { ...sheet, build: { ...sheet.build, lineage: "Wood Elf" } } });
    expect(screen.getByText("Elf – High Elf Lineage")).toBeVisible();
    expect(screen.queryByText("Wood Elf")).not.toBeInTheDocument();
  });

  test("a homebrew gift before the hidden lineage does not replace the character's identity", () => {
    const gift: PcFeature = { id: "gift" as PcFeatureId, name: "Duskborn", category: "species", paragraphs: [], choices: [],
      source: { name: "Duskborn" }, from: { ref: "species", choice: "kin-gift" } };
    const moon: PcFeature = { ...gift, id: "moon" as PcFeatureId, name: "Moonshadow",
      source: { name: "Moonshadow" }, from: { ref: "species", choice: "descent" } };
    const species = { name: "Wildkin", choices: [gift, moon].map(feature => ({
      key: feature.from!.choice, selections: [{ key: feature.id, label: feature.name }],
    })) };
    const sheet = { ...nerisVoss, lineageFeatureId: moon.id, build: { ...nerisVoss.build, species, features: [gift, moon], lineage: undefined } };
    renderFrame({}, { sheet });
    expect(screen.getByText("Moonshadow")).toBeVisible();
  });

  test.each([["Moonshadow", "Moonshadow"], [undefined, "Wildkin"]] as const)("an unconfirmed species pick leaves the saved identity %s alone", (lineage, expected) => {
    const gift: PcFeature = { id: "gift" as PcFeatureId, name: "Duskborn", category: "species", paragraphs: [], choices: [],
      source: { name: "Duskborn" }, from: { ref: "species", choice: "kin-gift" } };
    renderFrame({}, { sheet: { ...nerisVoss, build: { ...nerisVoss.build, species: { name: "Wildkin" }, features: [gift], lineage } } });
    expect(screen.getByText(expected)).toBeVisible();
  });

  test("combat vitals only render on Play while rests stay in the persistent header", async () => {
    const user = userEvent.setup();
    renderFrame({ panels: { spells: <p>Spells panel</p> } });
    expect(screen.getByRole("region", { name: "Combat vitals" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Short rest" })).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Spells" }));
    expect(screen.queryByRole("region", { name: "Combat vitals" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Short rest" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Long rest" })).toBeInTheDocument();
  });

  test("healing outside a binding sends one HP command with build and play revisions", async () => {
    const user = userEvent.setup();
    const { recorder } = renderFrame();
    await user.type(screen.getByLabelText("Amount"), "5");
    await user.click(screen.getByRole("button", { name: "Heal" }));
    await waitFor(() => expect(screen.getByRole("button", { name: /hit points 34 \/ 40/i })).toBeInTheDocument());
    expect(recorder.runs).toEqual([{ kind: "setHp", hp: 34, expected: { build: 3, play: 12 } }]);
  });

  test("condition and exhaustion changes compare only the play revision", async () => {
    const user = userEvent.setup();
    const { recorder } = renderFrame();
    await user.click(screen.getByRole("button", { name: "Edit conditions" }));
    const editor = screen.getByRole("dialog", { name: "Edit conditions" });

    await user.type(within(editor).getByLabelText("New condition"), "Poisoned");
    await user.selectOptions(within(editor).getByLabelText("Ends on"), "long");
    await user.click(within(editor).getByRole("button", { name: "Add condition" }));
    await waitFor(() => expect(within(screen.getByRole("list", { name: "Status" })).getByText("Poisoned")).toBeInTheDocument());

    const exhaustion = within(editor).getByLabelText("Exhaustion");
    await user.click(within(editor).getByRole("button", { name: "Increase Exhaustion" }));
    await user.click(within(editor).getByRole("button", { name: "Increase Exhaustion" }));
    expect(exhaustion).toHaveValue("2");
    await user.click(within(editor).getByRole("button", { name: "Set exhaustion" }));
    await waitFor(() => expect(screen.getByText("Exhaustion 2")).toBeInTheDocument());

    expect(recorder.runs.map(run => [run.kind, run.expected])).toEqual([
      ["setConditions", { play: 12 }],
      ["setExhaustion", { play: 13 }],
    ]);
    const [conditions] = recorder.runs;
    expect(conditions.kind === "setConditions" && conditions.conditions.map(({ name, expiresOn }) => ({ name, expiresOn })))
      .toEqual([{ name: "Poisoned", expiresOn: "long" }]);
  });

  test("the status pills show a standard condition capitalized and a typed one as typed", () => {
    const conditions = [{ name: "poisoned" }, { name: "cursed by Vex" }] as typeof nerisVoss.vitals.conditions;
    const sheet = { ...nerisVoss, vitals: { ...nerisVoss.vitals, exhaustion: 0, conditions } };
    expect(statusChips(sheet)).toEqual(["Poisoned", "cursed by Vex"]);
  });

  test("Heroic Inspiration does not flip until the command succeeds", async () => {
    const user = userEvent.setup();
    const pending = deferred<PcCommandOutcome>();
    const { recorder } = renderFrame({}, { run: () => pending.promise });
    const toggle = screen.getByRole("button", { name: /heroic inspiration/i });
    expect(toggle).toHaveAttribute("aria-pressed", "true");

    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(toggle).toBeDisabled();
    await user.click(toggle);
    expect(recorder.runs).toHaveLength(1);

    const spent = reprojectSheet(nerisVoss, { play: { ...nerisVoss.play, inspired: false }, revisions: { ...nerisVoss.revisions, play: 13 } });
    await act(async () => pending.resolve({ kind: "ok", sheet: spent }));
    expect(screen.getByRole("button", { name: /heroic inspiration/i })).toHaveAttribute("aria-pressed", "false");
    expect(recorder.runs).toEqual([{ kind: "setInspiration", inspired: false, expected: { play: 12 } }]);
  });
});

describe("PcSheetFrame after an unconfirmed command (06-R1)", () => {
  const restores = () => screen.getAllByRole("button", { name: "Restore one Magical Cunning use (pip 1)" });

  test("a failure locks every write across tab switches until the sheet is refreshed", async () => {
    const user = userEvent.setup();
    const refresh = vi.fn(async () => {});
    let attempt = 0;
    const { recorder } = renderFrame({}, {
      refresh,
      run: (command, current) => {
        attempt += 1;
        return attempt === 1 ? { kind: "failed", message: "Network error.", retryable: true } : applyLocally(current, command);
      },
    });
    // Magical Cunning's counter is shown once, with its action; Limited uses does not repeat it.
    expect(restores()).toHaveLength(1);
    await user.click(restores()[0]);
    await screen.findByText("Network error.");

    await user.click(screen.getByRole("tab", { name: "Story" }));
    await user.click(screen.getByRole("tab", { name: "Play" }));
    for (const button of restores()) expect(button).toBeDisabled();
    expect(screen.getByRole("button", { name: "Spend one Magic Initiate free cast use (pip 1)" })).toBeDisabled();
    expect(screen.getByRole("button", { name: /heroic inspiration/i })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: /heroic inspiration/i }));
    expect(recorder.runs).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "Refresh sheet" }));
    await waitFor(() => expect(restores()[0]).toBeEnabled());
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Refresh sheet" })).not.toBeInTheDocument();
  });

  test("a command that fails after its control unmounted still locks the sheet", async () => {
    const user = userEvent.setup();
    const pending = deferred<PcCommandOutcome>();
    const { recorder } = renderFrame({}, { run: () => pending.promise });
    await user.click(screen.getByRole("button", { name: "Spend one Magic Initiate free cast use (pip 1)" }));
    expect(screen.getByRole("button", { name: /heroic inspiration/i })).toBeEnabled();

    await user.click(screen.getByRole("tab", { name: "Story" }));
    await act(async () => pending.resolve({ kind: "failed", message: "Network error.", retryable: true }));
    await user.click(screen.getByRole("tab", { name: "Play" }));
    expect(screen.getByRole("button", { name: "Spend one Magic Initiate free cast use (pip 1)" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Refresh sheet" })).toBeInTheDocument();
    expect(recorder.runs).toHaveLength(1);
  });
});

describe("PcSheetFrame vitals editor drafts (06-R5)", () => {
  const withDamage = {
    ...nerisVoss.context,
    capabilities: { ...nerisVoss.context.capabilities, commands: [...nerisVoss.context.capabilities.commands, "damage" as const] },
  };
  const openVitals = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(screen.getByRole("button", { name: /edit vitals/i }));
    return within(screen.getByRole("dialog", { name: "Edit vitals" }));
  };

  test.each(["18", "012", ""])("a late Set keeps the newer current HP draft '%s'", async next => {
    const user = userEvent.setup();
    const pending = deferred<PcCommandOutcome>();
    const { recorder } = renderFrame({}, { run: () => pending.promise });
    const vitals = await openVitals(user);
    const current = vitals.getByLabelText("Current HP");
    const set = vitals.getByRole("button", { name: "Set current HP" });
    // The sheet returns 12, making an explicit re-entry of the same text observable.
    await user.clear(current);
    await user.type(current, "012");
    await user.click(set);
    await user.click(current);
    await user.keyboard("{Control>}a{/Control}");
    if (next) await user.paste(next);
    else await user.keyboard("{Backspace}");
    await user.keyboard("{Enter}");
    expect(set).toBeDisabled();
    await act(async () => pending.resolve(applyLocally(nerisVoss, recorder.runs[0])));
    expect(screen.getByLabelText(/^Hit points 12 \/ 40/)).toBeVisible();
    expect(current).toHaveValue(next);
    expect(set).toHaveProperty("disabled", next === "");
    expect(recorder.runs).toEqual([{ kind: "setHp", hp: 12, expected: { build: 3, play: 12 } }]);
  });

  test("a failed temporary HP change keeps the next entry through refresh", async () => {
    const user = userEvent.setup();
    const pending = deferred<PcCommandOutcome>();
    const { recorder } = renderFrame({}, { run: () => pending.promise });
    const vitals = await openVitals(user);
    const temp = vitals.getByLabelText("Temporary HP");
    const set = vitals.getByRole("button", { name: "Set temporary HP" });
    await user.clear(temp);
    await user.type(temp, "7");
    await user.click(set);
    await user.clear(temp);
    await user.type(temp, "3");
    await act(async () => pending.resolve({ kind: "failed", message: "Network error.", retryable: true }));
    expect(set).toBeDisabled();
    await user.click(vitals.getByRole("button", { name: "Retry" }));
    expect(set).toBeEnabled();
    expect(temp).toHaveValue("3");
    expect(recorder.runs).toEqual([{ kind: "setTempHp", hp: 7, expected: { play: 12 } }]);
  });

  test("stepping exhaustion while Set is pending leaves the next level ready", async () => {
    const user = userEvent.setup();
    const pending = deferred<PcCommandOutcome>();
    const { recorder } = renderFrame({ layout: "compact" }, { run: () => pending.promise });
    await user.click(screen.getByRole("button", { name: "Edit conditions" }));
    const editor = within(screen.getByRole("dialog", { name: "Edit conditions" }));
    const increase = editor.getByRole("button", { name: "Increase Exhaustion" });
    await user.click(increase);
    await user.click(editor.getByRole("button", { name: "Set exhaustion" }));
    await user.click(increase);
    await act(async () => pending.resolve(applyLocally(nerisVoss, recorder.runs[0])));
    expect(screen.getByText("Exhaustion 1")).toBeVisible();
    expect(editor.getByLabelText("Exhaustion")).toHaveValue("2");
    expect(recorder.runs).toEqual([{ kind: "setExhaustion", level: 1, expected: { play: 12 } }]);
  });

  test("untouched fields follow the canonical sheet; an explicit edit is kept", async () => {
    const user = userEvent.setup();
    const elsewhere = reprojectSheet(nerisVoss, {
      currentHp: 20, play: { ...nerisVoss.play, tempHp: 1 }, revisions: { ...nerisVoss.revisions, play: 13 },
    });
    renderFrame({}, { run: () => ({ kind: "conflict", sheet: elsewhere, reason: "The character has changed." }) });
    const vitals = await openVitals(user);
    const temp = vitals.getByLabelText("Temporary HP");
    expect(vitals.getByLabelText("Current HP")).toHaveValue("29");
    await user.clear(temp);
    await user.type(temp, "6");
    await user.click(vitals.getByRole("button", { name: "Set temporary HP" }));
    const note = await vitals.findByText(/changed elsewhere/i);
    expect(note).toHaveTextContent("not applied");
    expect(note).toHaveTextContent("Temporary HP: 1.");
    expect(vitals.getByLabelText("Current HP")).toHaveValue("20");
    expect(temp).toHaveValue("6");
  });

  test("damage, exact HP, temporary HP and condition removal each send one command", async () => {
    const user = userEvent.setup();
    const { recorder } = renderFrame({}, { sheet: reprojectSheet(nerisVoss, {
      play: { ...nerisVoss.play, conditions: [{ id: "poisoned" as PcConditionId, name: "Poisoned", expiresOn: "long" }] },
      context: withDamage,
    }) });
    await user.type(screen.getByLabelText("Amount"), "6");
    await user.click(screen.getByRole("button", { name: "Damage" }));
    await waitFor(() => expect(screen.getByLabelText("Amount")).toHaveValue(null));

    const vitals = await openVitals(user);
    const current = vitals.getByLabelText("Current HP");
    expect(current).toHaveValue("27");
    await user.clear(current);
    await user.type(current, "12");
    await user.click(vitals.getByRole("button", { name: "Set current HP" }));
    await waitFor(() => expect(screen.getByRole("button", { name: /hit points 12 \/ 40/i })).toBeInTheDocument());
    const temp = vitals.getByLabelText("Temporary HP");
    await user.clear(temp);
    await user.type(temp, "5");
    await user.click(vitals.getByRole("button", { name: "Set temporary HP" }));
    await waitFor(() => expect(screen.getByRole("button", { name: /\+5 temp/i })).toBeInTheDocument());
    expect(vitals.getByText(/Set replaces temporary HP even on a tie/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Edit conditions" }));
    await user.click(screen.getByRole("button", { name: "Remove Poisoned" }));
    await waitFor(() => expect(screen.queryByRole("list", { name: "Status" })).not.toBeInTheDocument());

    expect(recorder.runs).toEqual([
      { kind: "damage", amount: 6, expected: { build: 3, play: 12 } },
      { kind: "setHp", hp: 12, expected: { build: 3, play: 13 } },
      { kind: "setTempHp", hp: 5, expected: { play: 14 } },
      { kind: "setConditions", conditions: [], expected: { play: 15 } },
    ]);
  });
});

describe("PcSheetFrame previews in a narrow container (06-R6)", () => {
  const rect = (left: number, top: number, width: number, height: number) =>
    ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;

  // jsdom has no layout: every element reports this box, and the frame measures its own.
  const sheetBox = (box: DOMRect) => vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(box);

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("a sheet narrower than the popover shows previews as a panel along the sheet's visible bottom edge", async () => {
    // A 320 px sidebar on the right of a 1024 × 768 window, running past the bottom of the window.
    sheetBox(rect(700, 100, 320, 1200));
    const user = userEvent.setup();
    renderFrame({ layout: "compact" });

    await user.click(screen.getByRole("button", { name: "Features 6" }));
    const name = screen.getByRole("button", { name: "Potent Cantrip" });
    await user.click(name);
    const panel = screen.getByRole("dialog", { name: "Potent Cantrip" });
    expect(panel).toHaveAttribute("data-presentation", "panel");
    expect(panel.style.left).toBe("700px");
    expect(panel.style.width).toBe("320px");
    expect(panel.style.bottom).toBe("0px");
    expect(panel).toHaveTextContent("Damaging cantrips deal half damage on a miss or a successful save.");

    await user.click(within(panel).getByRole("button", { name: "Close Potent Cantrip" }));
    expect(screen.queryByRole("dialog", { name: "Potent Cantrip" })).not.toBeInTheDocument();
    expect(name).toHaveFocus();

    await user.click(name);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Potent Cantrip" })).not.toBeInTheDocument();
    expect(name).toHaveFocus();
  });

  test("a sheet that ends above the window bottom anchors the panel to the sheet's own bottom", async () => {
    sheetBox(rect(0, 100, 340, 500));
    const user = userEvent.setup();
    renderFrame({ layout: "compact" });
    await user.click(screen.getByRole("button", { name: "All skills 18" }));
    await user.click(screen.getByRole("button", { name: /Arcana/ }));
    const panel = screen.getByRole("dialog", { name: /^Arcana/ });
    expect(panel).toHaveAttribute("data-presentation", "panel");
    expect(panel.style.bottom).toBe(`${window.innerHeight - 600}px`);
  });

  test("a sheet wide enough for the popover keeps the anchored popover", async () => {
    sheetBox(rect(0, 0, 1200, 900));
    const user = userEvent.setup();
    renderFrame();
    await user.click(within(screen.getByRole("region", { name: "Features" })).getByRole("button", { name: "Potent Cantrip" }));
    expect(screen.getByRole("dialog", { name: "Potent Cantrip" })).not.toHaveAttribute("data-presentation", "panel");
  });
});
