import { screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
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
  const { queryClient } = renderWithProviders(<PrepRename campaignId={1} encounterId={9} name="Ford" disabled={false} onRenamed={onRenamed} />,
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
