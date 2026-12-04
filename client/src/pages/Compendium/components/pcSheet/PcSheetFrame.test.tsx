import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import type { PcSheetFocus, PcSheetTab, PcCommandOutcome } from "./adapter.js";
import { PcSheetFrame, type PcSheetFrameProps } from "./PcSheetFrame.js";
import { BOUND_ENCOUNTER_NAME, boundNeris, nerisVoss, reprojectSheet } from "./testSupport/fixtures.js";
import { deferred, renderSheet, type RenderSheetOptions } from "./testSupport/renderSheet.js";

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
  test("Set XP sends one play command", async () => {
    const user = userEvent.setup();
    const { recorder } = renderFrame();
    await user.click(screen.getByRole("button", { name: "Set XP" }));
    const input = screen.getByLabelText("Experience points");
    await user.clear(input);
    await user.type(input, "14500");
    await user.click(screen.getByRole("button", { name: "Save XP" }));
    await waitFor(() => expect(screen.getByText(/14,500 XP/)).toBeInTheDocument());
    expect(recorder.runs).toEqual([{ kind: "setXp", xp: 14500, expected: { play: 12 } }]);
  });

  test("healing outside a binding sends one HP command with build and play revisions", async () => {
    const user = userEvent.setup();
    const { recorder } = renderFrame();
    await user.click(screen.getByRole("button", { name: /hit points 29 \/ 40 \+4 temp\. edit vitals/i }));
    const vitals = screen.getByRole("region", { name: "Edit vitals" });
    await user.type(within(vitals).getByLabelText("Amount"), "5");
    await user.click(within(vitals).getByRole("button", { name: "Heal" }));
    await waitFor(() => expect(screen.getByRole("button", { name: /hit points 34 \/ 40/i })).toBeInTheDocument());
    expect(recorder.runs).toEqual([{ kind: "setHp", hp: 34, expected: { build: 3, play: 12 } }]);
  });

  test("condition and exhaustion changes compare only the play revision", async () => {
    const user = userEvent.setup();
    const { recorder } = renderFrame();
    await user.click(screen.getByRole("button", { name: /edit vitals/i }));
    const vitals = screen.getByRole("region", { name: "Edit vitals" });

    await user.type(within(vitals).getByLabelText("New condition"), "Poisoned");
    await user.selectOptions(within(vitals).getByLabelText("Ends on"), "long");
    await user.click(within(vitals).getByRole("button", { name: "Add condition" }));
    await waitFor(() => expect(within(screen.getByRole("list", { name: "Status" })).getByText("Poisoned")).toBeInTheDocument());

    const exhaustion = within(vitals).getByLabelText("Exhaustion level");
    await user.clear(exhaustion);
    await user.type(exhaustion, "2");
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
