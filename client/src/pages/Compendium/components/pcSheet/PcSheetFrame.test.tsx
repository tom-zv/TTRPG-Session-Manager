import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import type { PcConditionId } from "shared/DTO/pcSheets/types.js";
import type { PcSheetFocus, PcSheetTab, PcCommandOutcome } from "./adapter.js";
import { PcSheetFrame, type PcSheetFrameProps } from "./PcSheetFrame.js";
import { BOUND_ENCOUNTER_NAME, boundNeris, nerisVoss, reprojectSheet } from "./testSupport/fixtures.js";
import { applyLocally, deferred, renderSheet, type RenderSheetOptions } from "./testSupport/renderSheet.js";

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

describe("PcSheetFrame while bound to an encounter", () => {
  test("shows the live binding, combat status and read-only vitals with rests disabled for a visible reason", () => {
    renderFrame({ liveEncounterName: BOUND_ENCOUNTER_NAME }, { sheet: boundNeris });
    expect(screen.getByText("Live in Ambush at the ford")).toBeInTheDocument();
    const status = screen.getByRole("list", { name: "Status" });
    expect(within(status).getByText("Concentrating")).toBeInTheDocument();
    expect(within(status).getByText("Reaction used")).toBeInTheDocument();
    expect(screen.getByText("22 / 40")).toBeInTheDocument();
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
    expect(within(vitals).getByLabelText("Amount")).toHaveFocus();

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
    const amount = within(screen.getByRole("dialog", { name: "Edit vitals" })).getByLabelText("Amount");
    expect(amount).toHaveFocus();

    const saved = reprojectSheet(nerisVoss, { play: { ...nerisVoss.play, xp: 14500 }, revisions: { ...nerisVoss.revisions, play: 13 } });
    await act(async () => pending.resolve({ kind: "ok", sheet: saved }));
    expect(screen.getByRole("button", { name: /experience 14,500 xp/i })).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Edit vitals" })).toBeInTheDocument();
    expect(amount).toHaveFocus();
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

  test("the HP card reflects the health band", () => {
    renderFrame({}, { sheet: reprojectSheet(nerisVoss, { currentHp: 10 }) });
    const card = screen.getByText("Hit Points").parentElement;
    expect(card).toHaveAttribute("data-health", "critical");
    expect(card).toHaveAttribute("data-temp", "true");
  });

  test("healing outside a binding sends one HP command with build and play revisions", async () => {
    const user = userEvent.setup();
    const { recorder } = renderFrame();
    await user.click(screen.getByRole("button", { name: /hit points 29 \/ 40 \+4 temp\. edit vitals/i }));
    const vitals = screen.getByRole("dialog", { name: "Edit vitals" });
    await user.type(within(vitals).getByLabelText("Amount"), "5");
    await user.click(within(vitals).getByRole("button", { name: "Heal" }));
    await waitFor(() => expect(screen.getByRole("button", { name: /hit points 34 \/ 40/i })).toBeInTheDocument());
    expect(recorder.runs).toEqual([{ kind: "setHp", hp: 34, expected: { build: 3, play: 12 } }]);
  });

  test("condition and exhaustion changes compare only the play revision", async () => {
    const user = userEvent.setup();
    const { recorder } = renderFrame();
    await user.click(screen.getByRole("button", { name: /edit vitals/i }));
    const vitals = screen.getByRole("dialog", { name: "Edit vitals" });

    await user.type(within(vitals).getByLabelText("New condition"), "Poisoned");
    await user.selectOptions(within(vitals).getByLabelText("Ends on"), "long");
    await user.click(within(vitals).getByRole("button", { name: "Add condition" }));
    await waitFor(() => expect(within(screen.getByRole("list", { name: "Status" })).getByText("Poisoned")).toBeInTheDocument());

    const exhaustion = within(vitals).getByLabelText("Exhaustion");
    await user.click(within(vitals).getByRole("button", { name: "Increase Exhaustion" }));
    await user.click(within(vitals).getByRole("button", { name: "Increase Exhaustion" }));
    expect(exhaustion).toHaveValue("2");
    await user.click(within(vitals).getByRole("button", { name: "Set exhaustion" }));
    await waitFor(() => expect(screen.getByText("Exhaustion 2")).toBeInTheDocument());

    expect(recorder.runs.map(run => [run.kind, run.expected])).toEqual([
      ["setConditions", { play: 12 }],
      ["setExhaustion", { play: 13 }],
    ]);
    const [conditions] = recorder.runs;
    expect(conditions.kind === "setConditions" && conditions.conditions.map(({ name, expiresOn }) => ({ name, expiresOn })))
      .toEqual([{ name: "Poisoned", expiresOn: "long" }]);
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
    // Magical Cunning is shown with its action and under Limited uses.
    expect(restores()).toHaveLength(2);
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
    await waitFor(() => expect(restores()[1]).toBeEnabled());
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Refresh sheet" })).not.toBeInTheDocument();
  });

  test("a command that fails after its control unmounted still locks the sheet", async () => {
    const user = userEvent.setup();
    const pending = deferred<PcCommandOutcome>();
    const { recorder } = renderFrame({}, { run: () => pending.promise });
    await user.click(screen.getByRole("button", { name: "Spend one Magic Initiate free cast use (pip 1)" }));
    // Another control on the same sheet waits for the first command.
    expect(screen.getByRole("button", { name: /heroic inspiration/i })).toBeDisabled();

    await user.click(screen.getByRole("tab", { name: "Story" }));
    await act(async () => pending.resolve({ kind: "failed", message: "Network error.", retryable: true }));
    await user.click(screen.getByRole("tab", { name: "Play" }));
    expect(screen.getByRole("button", { name: "Spend one Magic Initiate free cast use (pip 1)" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Refresh sheet" })).toBeInTheDocument();
    expect(recorder.runs).toHaveLength(1);
  });
});

describe("PcSheetFrame vitals editor drafts (06-R5)", () => {
  test("untouched fields follow the canonical sheet; an explicit edit is kept", async () => {
    const user = userEvent.setup();
    renderFrame({}, { sheet: reprojectSheet(nerisVoss, { context: {
      ...nerisVoss.context,
      capabilities: { ...nerisVoss.context.capabilities, commands: [...nerisVoss.context.capabilities.commands, "damage"] },
    } }) });
    await user.click(screen.getByRole("button", { name: /edit vitals/i }));
    const vitals = screen.getByRole("dialog", { name: "Edit vitals" });
    const temp = within(vitals).getByLabelText("Temporary HP");
    expect(temp).toHaveValue("4");

    await user.type(within(vitals).getByLabelText("Amount"), "1");
    await user.click(within(vitals).getByRole("button", { name: "Damage" }));
    await waitFor(() => expect(screen.getByRole("button", { name: /hit points 29 \/ 40 \+3 temp/i })).toBeInTheDocument());
    expect(temp).toHaveValue("3");

    const exhaustion = within(vitals).getByLabelText("Exhaustion");
    await user.clear(exhaustion);
    await user.type(exhaustion, "2");
    await user.type(within(vitals).getByLabelText("Amount"), "{Backspace}2");
    await user.click(within(vitals).getByRole("button", { name: "Heal" }));
    await waitFor(() => expect(screen.getByRole("button", { name: /hit points 31 \/ 40/i })).toBeInTheDocument());
    expect(exhaustion).toHaveValue("2");
  });

  test("damage, temporary HP and condition removal each send one command", async () => {
    const user = userEvent.setup();
    const { recorder } = renderFrame({}, { sheet: reprojectSheet(nerisVoss, {
      play: { ...nerisVoss.play, conditions: [{ id: "poisoned" as PcConditionId, name: "Poisoned", expiresOn: "long" }] },
      context: {
        ...nerisVoss.context,
        capabilities: { ...nerisVoss.context.capabilities, commands: [...nerisVoss.context.capabilities.commands, "damage"] },
      },
    }) });
    await user.click(screen.getByRole("button", { name: /edit vitals/i }));
    const vitals = screen.getByRole("dialog", { name: "Edit vitals" });
    await user.type(within(vitals).getByLabelText("Amount"), "6");
    await user.click(within(vitals).getByRole("button", { name: "Damage" }));
    await waitFor(() => expect(within(vitals).getByLabelText("Amount")).toHaveValue(null));

    const temp = within(vitals).getByLabelText("Temporary HP");
    await user.clear(temp);
    await user.type(temp, "5");
    await user.click(within(vitals).getByRole("button", { name: "Set temporary HP" }));
    await waitFor(() => expect(screen.getByRole("button", { name: /\+5 temp/i })).toBeInTheDocument());

    await user.click(within(vitals).getByRole("button", { name: "Remove Poisoned" }));
    await waitFor(() => expect(screen.queryByRole("list", { name: "Status" })).not.toBeInTheDocument());

    expect(recorder.runs).toEqual([
      { kind: "damage", amount: 6, expected: { build: 3, play: 12 } },
      { kind: "setTempHp", hp: 5, expected: { play: 13 } },
      { kind: "setConditions", conditions: [], expected: { play: 14 } },
    ]);
  });

  test("a conflict refreshes an untouched exhaustion field to the returned value", async () => {
    const user = userEvent.setup();
    const elsewhere = reprojectSheet(nerisVoss, {
      play: { ...nerisVoss.play, exhaustion: 3 }, revisions: { ...nerisVoss.revisions, play: 13 },
    });
    renderFrame({}, { run: () => ({ kind: "conflict", sheet: elsewhere, reason: "The character has changed." }) });
    await user.click(screen.getByRole("button", { name: /edit vitals/i }));
    const vitals = screen.getByRole("dialog", { name: "Edit vitals" });
    const temp = within(vitals).getByLabelText("Temporary HP");
    await user.clear(temp);
    await user.type(temp, "6");
    await user.click(within(vitals).getByRole("button", { name: "Set temporary HP" }));
    const note = await within(vitals).findByText(/changed elsewhere/i);
    expect(note).toHaveTextContent("not applied");
    expect(note).toHaveTextContent("Temporary HP: 4.");
    expect(within(vitals).getByLabelText("Exhaustion")).toHaveValue("3");
    expect(temp).toHaveValue("6");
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

    await user.click(screen.getByRole("button", { name: "Features & traits 9" }));
    const name = screen.getByRole("button", { name: "Fey Ancestry" });
    await user.click(name);
    const panel = screen.getByRole("dialog", { name: "Fey Ancestry" });
    expect(panel).toHaveAttribute("data-presentation", "panel");
    expect(panel.style.left).toBe("700px");
    expect(panel.style.width).toBe("320px");
    expect(panel.style.bottom).toBe("0px");
    expect(panel).toHaveTextContent("You have Advantage on saving throws you make to avoid or end the Charmed condition.");

    await user.click(within(panel).getByRole("button", { name: "Close Fey Ancestry" }));
    expect(screen.queryByRole("dialog", { name: "Fey Ancestry" })).not.toBeInTheDocument();
    expect(name).toHaveFocus();

    await user.click(name);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Fey Ancestry" })).not.toBeInTheDocument();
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
    await user.click(within(screen.getByRole("region", { name: "Features & traits" })).getByRole("button", { name: "Fey Ancestry" }));
    expect(screen.getByRole("dialog", { name: "Fey Ancestry" })).not.toHaveAttribute("data-presentation", "panel");
  });
});
