import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import type { PcClassId, PcFeatureId, PcManualPoolId } from "shared/DTO/pcSheets/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { PcSheetFrame } from "../PcSheetFrame.js";
import { PlayTab } from "../play/PlayTab.js";
import { boundNeris, newPc, reprojectSheet } from "../testSupport/fixtures.js";
import { renderSheet } from "../testSupport/renderSheet.js";

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
});

const classId = "monk" as PcClassId;
const poolId = "focus" as PcManualPoolId;
const allowanceId = "use" as PcManualPoolId;
const source = { name: "Uncanny Metabolism", applied: ["effect.dice=1d8"] };
const sheet = reprojectSheet(newPc, {
  build: {
    ...newPc.build,
    classes: [{ id: classId, origin: { name: "Monk" }, level: 7, hitDie: 8, spellcasting: "third" }],
    features: [
      { id: "mystic" as PcFeatureId, name: "Mystic Focus", classId, category: "subclass", choices: [], paragraphs: [],
        source: { name: "Mystic Focus", applied: ["effect.slotConversion=focus-points:recover:2@6,3@7,5@13,6@19"] } },
      { id: "metabolism" as PcFeatureId, name: source.name, source, classId, category: "class",
        choices: [], paragraphs: [], poolIds: [allowanceId] },
    ],
    pools: [
      { id: poolId, source, label: "Focus Points", capacity: 7, resourceKey: "focus-points",
        scaling: { kind: "fixed", amount: 7, classId }, recovery: [{ on: "short", kind: "all" },
          { on: "initiative", kind: "optional", allowance: "use", healsLevelPlusDie: true }] },
      { id: allowanceId, source, label: source.name, capacity: 1, resourceKey: "use",
        scaling: { kind: "fixed", amount: 1, classId }, recovery: [{ on: "long", kind: "all" }] },
    ],
  },
  play: { ...newPc.play, spent: { [poolId]: 7, "slot:2": 1 } },
});

test("short rest previews the net Focus cost and sends one exchange with the rest", async () => {
  const user = userEvent.setup();
  const { recorder } = renderSheet(<PcSheetFrame layout="wide" tab="play" onTabChange={() => {}} />, { sheet });
  await user.click(screen.getByRole("button", { name: "Short rest" }));
  const dialog = within(screen.getByRole("dialog", { name: "Short rest" }));
  const select = dialog.getByRole("combobox", { name: "Mystic Focus" });
  expect(within(select).getAllByRole("option").map(option => option.textContent)).toEqual([
    "Keep all Focus", "Spell slot · level 2 · 3 Focus",
  ]);
  await user.selectOptions(select, "slot:2");
  expect(dialog.getByText("Focus 0 → 7 → 4 · Level 2 slots 1 → 2")).toBeVisible();
  expect(dialog.getByRole("region", { name: "Changes" })).toHaveTextContent(/Focus Points.*0.*4 \/ 7/);
  await user.click(dialog.getByRole("button", { name: "Finish short rest" }));
  expect(recorder.runs).toMatchObject([{ kind: "rest", rest: { kind: "short", completed: true, mysticSlot: "slot:2" } }]);
});

test.each(["Use", "Skip"])("the quick sheet includes the exchange only on Use (%s)", async action => {
  const user = userEvent.setup();
  const live = reprojectSheet(sheet, {
    context: { ...boundNeris.context, capabilities: { editBuild: false, liveActions: false, commands: ["answerRecovery"] } },
    play: { ...sheet.play, offers: [{ poolId, allowanceId, restores: 7 }] },
  });
  const { recorder } = renderSheet(<PlayTab layout="compact" variant="quick" />, { sheet: live });
  const offer = within(screen.getByRole("region", { name: source.name }));
  await user.selectOptions(offer.getByRole("combobox", { name: "Mystic Focus" }), "slot:2");
  expect(offer.getByText("Focus 0 → 7 → 4 · Level 2 slots 1 → 2")).toBeVisible();
  await user.click(offer.getByRole("button", { name: action }));
  expect(recorder.runs).toEqual([{ kind: "answerRecovery", allowanceId, accept: action === "Use",
    ...(action === "Use" ? { mysticSlot: "slot:2" } : {}), expected: { build: live.revisions.build, play: live.revisions.play } }]);
});
