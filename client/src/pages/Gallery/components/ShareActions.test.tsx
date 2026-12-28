import { screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { expect, test } from "vitest";
import type { ShareImage } from "shared/DTO/gallery/types.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { ShareActions } from "./ShareActions.js";

const scope = { userId: 1, campaignId: 5, gm: true, active: true, name: "Harbor" };
const base = "/api/campaigns/5/gallery";
const receipt = { imageId: 27, revision: 3, shareId: 42, sharedAt: 1, replayed: false };

function pastedMatch() {
  const uploads: string[] = [];
  const edits: unknown[] = [];
  server.use(
    http.post(base + "/images", ({ request }) => {
      uploads.push(request.url);
      return json({ imageId: 10, revision: 8, reused: true });
    }),
    http.patch(base + "/images/27", async ({ request }) => {
      edits.push(await request.json());
      return json({ revision: 2 });
    }),
  );
  renderWithProviders(<ShareActions scope={scope} source={new Blob(["art"])} title="Inn" albumId={2} />, { user: testUser() });
  const user = userEvent.setup();
  const click = async (name: string) => user.click(await screen.findByRole("button", { name }));
  return { click, uploads, edits, user };
}

test.each(["refused", "dismissed"])("a %s private send keeps the selected copy for a subsequent party reveal", async outcome => {
  const sends: ShareImage[] = [];
  server.use(
    http.get("/api/campaigns/5/members", () => json({ members: [{ userId: 9, username: "Mira" }] })),
    http.post(base + "/images/10/copies", () => json({ imageId: 27, revision: 1, reused: false })),
    http.get(base + "/images/27", () => json({ id: 27, revision: 2, title: "Inn", albumId: 2 })),
    http.post(base + "/shares", async ({ request }) => {
      sends.push(await request.json() as ShareImage);
      if (sends.length > 1) return json(receipt);
      return outcome === "refused" ? apiError(409, "A recipient has left") : HttpResponse.error();
    }),
  );
  const { click, uploads, edits, user } = pastedMatch();
  await click("Send privately");
  await user.click(await screen.findByRole("checkbox", { name: "Mira" }));
  await click("Notify selected (1)");
  await click("Make separate copy");
  await screen.findByRole("alert");
  if (outcome === "dismissed") await click("Dismiss");
  await click("Notify party");
  await screen.findByText("Sent to party · Harbor");
  expect(uploads).toHaveLength(1);
  expect(edits).toEqual([{ expectedRevision: 1, title: "Inn", albumId: 2 }]);
  expect(sends).toEqual([
    { audience: "private", mode: "notify", userIds: [9], imageId: 27, expectedRevision: 2, requestId: expect.any(String) },
    { audience: "party", mode: "notify", imageId: 27, expectedRevision: 2, requestId: expect.any(String) },
  ]);
  expect(sends[0].requestId).not.toBe(sends[1].requestId);
});

test("lost copy and send responses reuse their own requests and apply the copy's details once", async () => {
  const copies: unknown[] = [];
  const sends: unknown[] = [];
  server.use(
    http.post(base + "/images/10/copies", async ({ request }) => {
      copies.push(await request.json());
      return copies.length === 1 ? HttpResponse.error() : json({ imageId: 27, revision: 1, reused: true });
    }),
    http.post(base + "/shares", async ({ request }) => {
      sends.push(await request.json());
      return sends.length === 1 ? HttpResponse.error() : json({ ...receipt, replayed: true });
    }),
  );
  const { click, uploads, edits } = pastedMatch();
  await click("Notify party");
  await click("Make separate copy");
  await screen.findByRole("alert");
  expect(sends).toHaveLength(0);
  await click("Make separate copy");
  await click("Retry same send");
  await screen.findByText("Sent to party · Harbor");
  expect(uploads).toHaveLength(1);
  expect(copies).toEqual([{ expectedRevision: 8, requestId: expect.any(String) }, copies[0]]);
  expect(edits).toEqual([{ expectedRevision: 1, title: "Inn", albumId: 2 }]);
  expect(sends).toEqual([
    { audience: "party", mode: "notify", imageId: 27, expectedRevision: 2, requestId: expect.any(String) }, sends[0],
  ]);
});
