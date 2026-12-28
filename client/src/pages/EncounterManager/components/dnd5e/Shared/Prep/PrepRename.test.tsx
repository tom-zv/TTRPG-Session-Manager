import { screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { expect, test, vi } from "vitest";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { ENCOUNTER_KEYS } from "src/pages/EncounterManager/api/dnd5e/encounters/query/keys.js";
import { PrepRename } from "./PrepRename.js";

function renderRename() {
  const onRenamed = vi.fn();
  const onUnanswered = vi.fn();
  const { queryClient } = renderWithProviders(<PrepRename campaignId={1} encounterId={9} name="Ford" disabled={false}
    onRenamed={onRenamed} onUnanswered={onUnanswered} />, { user: testUser({ id: 1, isGm: true }) });
  return { user: userEvent.setup(), onRenamed, onUnanswered, queryClient };
}

const rename = () => screen.getByRole("button", { name: "Rename" });
const field = () => screen.getByRole("textbox", { name: "Encounter name" });
const save = () => screen.getByRole("button", { name: "Save name" });

test("a refused rename keeps the typed name, and the next try saves it once", async () => {
  const sent: unknown[] = [];
  server.use(http.put("/api/dnd5e/encounters/9", async ({ request }) => {
    sent.push(await request.json());
    return sent.length === 1 ? apiError(500, "no") : json({});
  }));
  const { user, queryClient, onRenamed } = renderRename();
  const details = ENCOUNTER_KEYS.details(1, 1, 9);
  queryClient.setQueryData(details, { name: "Ford" });
  await user.click(rename());
  await user.clear(field());
  await user.type(field(), "Ford at dawn{Enter}");
  expect(await screen.findByRole("alert")).toHaveTextContent("The old name is kept.");
  expect(onRenamed).not.toHaveBeenCalled();
  expect(queryClient.getQueryState(details)?.isInvalidated).toBe(false);
  await user.click(save());
  await waitFor(() => expect(onRenamed).toHaveBeenCalledWith("Ford at dawn"));
  // Whatever else shows this encounter reads the new name.
  expect(queryClient.getQueryState(details)?.isInvalidated).toBe(true);
  expect(sent).toEqual([{ data: { name: "Ford at dawn" } }, { data: { name: "Ford at dawn" } }]);
});

test("renaming an encounter another GM deleted says so and keeps the typed name", async () => {
  server.use(http.put("/api/dnd5e/encounters/9", () => apiError(404, "Encounter not found")));
  const { user, queryClient, onRenamed, onUnanswered } = renderRename();
  const details = ENCOUNTER_KEYS.details(1, 1, 9);
  queryClient.setQueryData(details, { name: "Ford" });
  await user.click(rename());
  await user.type(field(), " at dawn{Enter}");
  expect(await screen.findByRole("alert")).toHaveTextContent("This encounter was deleted.");
  expect(field()).toHaveValue("Ford at dawn");
  expect(onRenamed).not.toHaveBeenCalled();
  expect(onUnanswered).not.toHaveBeenCalled();
  expect(queryClient.getQueryState(details)?.isInvalidated).toBe(false);
});

test("a rename without an answer is not told as refused, and only the lists are read again", async () => {
  let sent = 0;
  server.use(http.put("/api/dnd5e/encounters/9", () => ++sent === 1 ? HttpResponse.error() : json({})));
  const { user, queryClient, onRenamed } = renderRename();
  const details = ENCOUNTER_KEYS.details(1, 1, 9);
  const list = ENCOUNTER_KEYS.campaignSummaries(1, 1);
  queryClient.setQueryData(details, { name: "Ford" });
  queryClient.setQueryData(list, []);
  await user.click(rename());
  await user.type(field(), " at dawn{Enter}");
  expect(await screen.findByRole("alert")).toHaveTextContent("No answer. The new name may have been saved. Save it again to be sure.");
  expect(queryClient.getQueryState(list)?.isInvalidated).toBe(true);
  // The open board stands on the details. Reading them while the server is away would close it.
  expect(queryClient.getQueryState(details)?.isInvalidated).toBe(false);
  expect(onRenamed).not.toHaveBeenCalled();
  // Saving the same name again is harmless, and its answer settles it.
  await user.click(save());
  await waitFor(() => expect(onRenamed).toHaveBeenCalledWith("Ford at dawn"));
  expect(screen.queryByRole("alert")).toBeNull();
});

test("rename retains invalid pastes for correction and saves all 128 characters after trimming", async () => {
  const sent: unknown[] = [];
  server.use(http.put("/api/dnd5e/encounters/9", async ({ request }) => {
    sent.push(await request.json());
    return json({});
  }));
  const { user, onRenamed } = renderRename();
  await user.click(rename());
  expect(field()).toHaveFocus();
  const name = "🦉".repeat(128);
  for (const [draft, message] of [
    [name + "🦉", /at most 128/],
    ["Ford\uD83E", /incomplete character/],
    ["   ", /Enter an encounter name/],
  ] as const) {
    await user.clear(field());
    await user.paste(draft);
    expect(field()).toHaveValue(draft);
    await user.keyboard("{Enter}");
    expect(screen.getByRole("alert")).toHaveTextContent(message);
    expect(sent).toEqual([]);
  }
  await user.clear(field());
  await user.paste(` ${name} `);
  await user.keyboard("{Enter}");
  await waitFor(() => expect(onRenamed).toHaveBeenCalledWith(name));
  expect(sent).toEqual([{ data: { name } }]);
});

test("a pending rename blocks repeated saves and its success leaves newer typing intact", async () => {
  const reply = Promise.withResolvers<void>();
  const sent: unknown[] = [];
  server.use(http.put("/api/dnd5e/encounters/9", async ({ request }) => {
    sent.push(await request.json());
    await reply.promise;
    return json({});
  }));
  const { user, onRenamed } = renderRename();
  await user.click(rename());
  await user.keyboard(" East{Enter} Gate{Enter}");
  await user.click(save());
  reply.resolve();
  await waitFor(() => expect(onRenamed).toHaveBeenCalledWith("Ford East"));
  expect(field()).toHaveValue("Ford East Gate");
  expect(sent).toEqual([{ data: { name: "Ford East" } }]);
  await user.click(save());
  await waitFor(() => expect(onRenamed).toHaveBeenCalledWith("Ford East Gate"));
});

test("a pending refusal cannot replace a reopened draft or allow another save before it settles", async () => {
  const reply = Promise.withResolvers<void>();
  let sent = 0;
  server.use(http.put("/api/dnd5e/encounters/9", async () => {
    sent++;
    await reply.promise;
    return apiError(500, "no");
  }));
  const { user } = renderRename();
  await user.click(rename());
  await user.keyboard(" East{Enter}{Escape}");
  await user.click(rename());
  await user.keyboard(" West{Enter}");
  reply.resolve();
  expect(save()).toBeDisabled();
  await waitFor(() => expect(save()).toBeEnabled());
  expect(field()).toHaveValue("Ford West");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(sent).toBe(1);
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(rename()).toHaveFocus();
});

test("a lost answer after Cancel still checks the name without reopening the editor", async () => {
  const reply = Promise.withResolvers<void>();
  server.use(http.put("/api/dnd5e/encounters/9", async () => {
    await reply.promise;
    return HttpResponse.error();
  }));
  const { user, onUnanswered } = renderRename();
  await user.click(rename());
  await user.keyboard(" East{Enter}");
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  reply.resolve();
  await waitFor(() => expect(onUnanswered).toHaveBeenCalled());
  expect(rename()).toHaveFocus();
});
