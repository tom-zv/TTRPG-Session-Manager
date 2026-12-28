import { screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { expect, test } from "vitest";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { useSpell } from "../../api/query/useSpellQueries.js";
import { catalogSpell, spellSummary } from "../pcSheet/testSupport/catalogFixtures.js";
import { ReferencePreview } from "../RichText/ReferencePreview.js";
import { RichText } from "../RichText/RichText.js";
import { renderSpellLink } from "./SpellLink.js";

const summary = spellSummary(7, "Fireball", 3, ["Wizard"]);
const spell = catalogSpell(summary);
const mention = <RichText text="Cast {@spell Fireball}." renderSpell={renderSpellLink} />;
const detail = "/api/dnd5e/spells/7";

function serveFailure() {
  installLayoutApis();
  server.use(
    http.get("/api/dnd5e/spells", () => json({ spells: [summary] })),
    http.get(detail, () => apiError(503, "First failure")),
  );
}

test("a nested spell retry keeps keyboard focus through another failure and hands it to its own Close on success", async () => {
  serveFailure();
  const user = userEvent.setup();
  renderWithProviders(
    <ReferencePreview label="Feature" closeLabel="Close feature" preview={mention}>Feature</ReferencePreview>,
    { user: testUser() },
  );
  const feature = screen.getByRole("button", { name: "Feature" });
  await user.tab();
  await user.keyboard("{Enter}");
  const trigger = await screen.findByRole("button", { name: "Fireball" });
  await user.tab();
  expect(trigger).toHaveFocus();
  await user.keyboard("{Enter}");
  const retry = await screen.findByRole("button", { name: "Retry spell" });
  await user.tab();
  expect(retry).toHaveFocus();

  const pending = Promise.withResolvers<void>();
  let attempts = 0;
  server.use(http.get(detail, async () => {
    attempts++;
    await pending.promise;
    return apiError(503, "Second failure");
  }));
  try {
    await user.keyboard("{Enter}");
    await waitFor(() => expect(attempts).toBe(1));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(retry).toHaveFocus();
    expect(retry).toHaveAttribute("aria-disabled", "true");
    await user.keyboard("{Enter}");
    await user.click(retry);
  } finally {
    pending.resolve();
  }
  await screen.findByText("Second failure");
  expect(attempts).toBe(1);
  expect(retry).toHaveFocus();

  server.use(http.get(detail, () => json({ spell })));
  await user.keyboard("{Enter}");
  await screen.findByText(spell.description);
  expect(screen.getByRole("button", { name: "Close spell preview" })).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(trigger).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(feature).toHaveFocus();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

// Keep the shared read alive after dismissal and show when its answer has landed.
function OtherReader() {
  return <p>{useSpell(summary.id).data?.description}</p>;
}

test("dismissing a pointer retry leaves focus on the mention when another reader receives the spell", async () => {
  serveFailure();
  const user = userEvent.setup();
  const { rerender } = renderWithProviders(<>{mention}</>, { user: testUser() });
  const trigger = await screen.findByRole("button", { name: "Fireball" });
  await user.click(trigger);
  const retry = await screen.findByRole("button", { name: "Retry spell" });
  const pending = Promise.withResolvers<void>();
  server.use(http.get(detail, async () => {
    await pending.promise;
    return json({ spell });
  }));
  try {
    await user.click(retry);
    await waitFor(() => expect(retry).toHaveAttribute("aria-disabled", "true"));
    rerender(<>{mention}<OtherReader /></>);
    await user.keyboard("{Escape}");
    expect(trigger).toHaveFocus();
  } finally {
    pending.resolve();
  }
  await screen.findByText(spell.description);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(trigger).toHaveFocus();
});
