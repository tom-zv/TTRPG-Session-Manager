import { screen, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";

/** The button that says who an effect is for. */
export const recipientsButton = () => screen.getByLabelText("Effect targets").querySelector<HTMLElement>("[data-recipients]")!;

/** Sends the effect under review: "Apply to 3". */
export const applyButton = () => screen.getByRole("button", { name: /^Apply to \d/ });

/** Changes who an open effect is for, by the names shown, and closes the choice again. */
export async function chooseRecipients(user: UserEvent, { skip = [], add = [] }: { skip?: string[]; add?: string[] }, close = "Done") {
  await user.click(recipientsButton());
  const step = within(screen.getByRole("group", { name: "Recipients" }));
  for (const name of add) await user.selectOptions(step.getByLabelText("Add recipient"), name);
  for (const name of skip) await user.click(within(step.getByRole("group", { name })).getByRole("button", { name: "Skip" }));
  if (close) await user.click(step.getByRole("button", { name: close }));
}
