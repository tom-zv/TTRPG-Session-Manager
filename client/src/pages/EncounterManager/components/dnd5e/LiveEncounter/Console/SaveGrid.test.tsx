import { screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import type { PendingEffect } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import { renderWithProviders } from "src/test/render.js";
import { SaveGrid, type SaveRow } from "./SaveGrid.js";

const prompt: PendingEffect = {
  id: 1, occurrenceId: 1, revision: 1, applicationId: 1, recipientId: 1, instanceId: 0, reason: "repeat", status: "due",
  save: { ability: "wis", dc: 12, boundary: "end", anchor: "target", onSuccess: "endRecipient", onFailure: "continue" },
};
const rows: SaveRow[] = [{ prompt, label: "Seren", rule: "WIS DC 12", projected: false, identity: "1" }];

async function submitOnce(result: boolean | "unsent" | "unanswered") {
  const user = userEvent.setup();
  const submit = vi.fn(async () => result);
  const close = vi.fn();
  renderWithProviders(<SaveGrid rows={rows} version={4} isGm busy={false} advance={false} suspended={false}
    submit={submit} close={close} />);
  await user.click(screen.getByRole("button", { name: "Fail" }));
  await user.click(screen.getByRole("button", { name: "Resolve selected" }));
  return { user, submit, close };
}

test("a refusal is called a refusal, and the board is reviewed before another try", async () => {
  const { user, close } = await submitOnce(false);
  expect(await screen.findByRole("alert")).toHaveTextContent("Request refused. Check the refreshed board.");
  expect(screen.getByRole("button", { name: "Resolve selected" })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Review changes" }));
  expect(screen.getByRole("button", { name: "Resolve selected" })).toBeEnabled();
  expect(close).not.toHaveBeenCalled();
});

test("a request with no answer says so instead of claiming a refusal", async () => {
  await submitOnce("unanswered");
  expect(await screen.findByRole("alert")).toHaveTextContent(/^No answer\. It may have applied\. Check the board before repeating it\./);
  expect(document.body).not.toHaveTextContent(/refused/);
});

test("a submit that never went out claims no refusal and keeps the draft", async () => {
  const { close } = await submitOnce("unsent");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("button", { name: "Resolve selected" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "Fail" })).toHaveAttribute("aria-pressed", "true");
  expect(close).not.toHaveBeenCalled();
});
