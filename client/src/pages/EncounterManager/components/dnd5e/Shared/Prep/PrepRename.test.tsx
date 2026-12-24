import { screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { expect, test, vi } from "vitest";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { ENCOUNTER_KEYS } from "src/pages/EncounterManager/api/dnd5e/encounters/query/keys.js";
import { PrepRename } from "./PrepRename.js";

test("a refused rename keeps the typed name, and the next try saves it once", async () => {
  const user = userEvent.setup();
  const sent: unknown[] = [];
  server.use(http.put("/api/dnd5e/encounters/9", async ({ request }) => {
    sent.push(await request.json());
    return sent.length === 1 ? apiError(500, "no") : json({});
  }));
  const onRenamed = vi.fn();
  const { queryClient } = renderWithProviders(<PrepRename campaignId={1} encounterId={9} name="Ford" disabled={false} onRenamed={onRenamed} onUnanswered={vi.fn()} />,
    { user: testUser({ id: 1, isGm: true }) });
  const details = ENCOUNTER_KEYS.details(1, 1, 9);
  queryClient.setQueryData(details, { name: "Ford" });
  await user.click(screen.getByRole("button", { name: "Rename" }));
  await user.clear(screen.getByRole("textbox", { name: "Encounter name" }));
  await user.type(screen.getByRole("textbox", { name: "Encounter name" }), "Ford at dawn{Enter}");
  expect(await screen.findByRole("alert")).toHaveTextContent("The old name is kept.");
  expect(onRenamed).not.toHaveBeenCalled();
  expect(queryClient.getQueryState(details)?.isInvalidated).toBe(false);
  await user.click(screen.getByRole("button", { name: "Save name" }));
  await waitFor(() => expect(onRenamed).toHaveBeenCalledWith("Ford at dawn"));
  // Whatever else shows this encounter reads the new name.
  expect(queryClient.getQueryState(details)?.isInvalidated).toBe(true);
  expect(sent).toEqual([{ data: { name: "Ford at dawn" } }, { data: { name: "Ford at dawn" } }]);
});

test("a rename without an answer is not told as refused, and only the lists are read again", async () => {
  const user = userEvent.setup();
  let sent = 0;
  server.use(http.put("/api/dnd5e/encounters/9", () => ++sent === 1 ? HttpResponse.error() : json({})));
  const onRenamed = vi.fn();
  const { queryClient } = renderWithProviders(<PrepRename campaignId={1} encounterId={9} name="Ford" disabled={false} onRenamed={onRenamed} onUnanswered={vi.fn()} />,
    { user: testUser({ id: 1, isGm: true }) });
  const details = ENCOUNTER_KEYS.details(1, 1, 9);
  const list = ENCOUNTER_KEYS.campaignSummaries(1, 1);
  queryClient.setQueryData(details, { name: "Ford" });
  queryClient.setQueryData(list, []);
  await user.click(screen.getByRole("button", { name: "Rename" }));
  await user.type(screen.getByRole("textbox", { name: "Encounter name" }), " at dawn{Enter}");
  expect(await screen.findByRole("alert")).toHaveTextContent("No answer. The new name may have been saved. Save it again to be sure.");
  expect(queryClient.getQueryState(list)?.isInvalidated).toBe(true);
  // The open board stands on the details. Reading them while the server is away would close it.
  expect(queryClient.getQueryState(details)?.isInvalidated).toBe(false);
  expect(onRenamed).not.toHaveBeenCalled();
  // Saving the same name again is harmless, and its answer settles it.
  await user.click(screen.getByRole("button", { name: "Save name" }));
  await waitFor(() => expect(onRenamed).toHaveBeenCalledWith("Ford at dawn"));
  expect(screen.queryByRole("alert")).toBeNull();
});
