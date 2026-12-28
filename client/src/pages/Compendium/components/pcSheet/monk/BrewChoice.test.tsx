import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import { brewer, focusId, play, sheetOf } from "shared/domain/encounters/dnd5e/pcMonk/monk.testSupport.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { PcSheetFrame } from "../PcSheetFrame.js";
import { renderSheet } from "../testSupport/renderSheet.js";

beforeEach(() => {
  installMatchMedia(380);
  installLayoutApis();
});

test.each(["short", "long"])("the %s rest makes one enhanced blend and only drinking it applies the benefits", async kind => {
  const user = userEvent.setup();
  const sheet = sheetOf(brewer(17), { play: play({ spent: { [focusId]: 17 } }) });
  const { recorder } = renderSheet(<PcSheetFrame layout="compact" tab="play" onTabChange={() => {}} />, { sheet });
  const title = kind === "short" ? "Short rest" : "Long rest";
  await user.click(screen.getByRole("button", { name: title }));
  const rest = within(screen.getByRole("dialog", { name: title }));
  await user.selectOptions(rest.getByLabelText("Make one pint"), "Heavenly Spirit");
  const another = rest.getByLabelText("Second flavor");
  expect(within(another).queryByRole("option", { name: "Heavenly Spirit" })).not.toBeInTheDocument();
  await user.selectOptions(another, "Refreshing Dip");
  const finish = rest.getByRole("button", { name: "Finish " + title.toLowerCase() });
  expect(finish).toBeDisabled();
  await user.selectOptions(rest.getByLabelText("Container"), "flask");
  await user.click(rest.getByLabelText(/I’m holding Brewer/));
  await user.click(rest.getByLabelText(/Spend 1 Focus/));
  expect(rest.getByRole("region", { name: "Changes" })).toHaveTextContent(/focus-points.*0.*16 \/ 17/);
  await user.click(finish);
  expect(recorder.runs).toMatchObject([{ kind: "rest", rest: { kind, brew: {
    flavors: ["Heavenly Spirit", "Refreshing Dip"], supplies: true, vessel: "flask", enhance: true,
  } } }]);
  await user.click(screen.getByRole("button", { name: /Monk actions/ }));
  const dialog = within(screen.getByRole("dialog", { name: "Monk actions" }));
  await user.click(dialog.getByRole("button", { name: /Drink Heavenly Spirit/ }));
  expect(dialog.queryByRole("region", { name: "Active Monk effects" })).not.toBeInTheDocument();
  await user.selectOptions(dialog.getByLabelText("Resistance 2"), "Cold");
  const drink = dialog.getByRole("button", { name: "Use Mystic Brew" });
  expect(drink).toBeDisabled();
  await user.selectOptions(dialog.getByLabelText("Resistance 1"), "Psychic");
  await user.click(drink);
  expect(dialog.getByRole("region", { name: "Active Monk effects" })).toHaveTextContent("resist Psychic and Cold · 8 hours left");
  expect(recorder.runs.at(-1)).toMatchObject({ kind: "monk", action: "brew", option: "drink", choices: ["Psychic", "Cold"] });
});
