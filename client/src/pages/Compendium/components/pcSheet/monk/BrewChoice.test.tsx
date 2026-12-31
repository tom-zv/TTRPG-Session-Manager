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

test.each(["short", "long"])("the %s rest makes one enhanced blend", async kind => {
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
  await user.click(rest.getByLabelText(/I’m holding Brewer/));
  await user.click(rest.getByLabelText(/Spend 1 Focus/));
  expect(rest.getByRole("region", { name: "Changes" })).toHaveTextContent(/focus-points.*0.*16 \/ 17/);
  await user.click(finish);
  expect(recorder.runs).toMatchObject([{ kind: "rest", rest: { kind, brew: {
    flavors: ["Heavenly Spirit", "Refreshing Dip"], supplies: true, enhance: true,
  } } }]);
  expect(screen.getByText(/mystic-brew · Heavenly Spirit \+ Refreshing Dip · 8 h/)).toBeInTheDocument();
});
