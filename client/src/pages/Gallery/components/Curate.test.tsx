import { screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { expect, test } from "vitest";
import type { GalleryIndex, GmImage } from "shared/DTO/gallery/types.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { Editor, Sessions } from "./Curate.js";

const scope = { userId: 1, campaignId: 5, gm: true, active: true, name: "Harbor" };
const picture: GmImage = {
  id: 27, revision: 2, title: null, tags: [], albumId: null, width: 40, height: 20, unread: false, latestShareId: 8,
  history: [{ id: 8, sharedAt: 1, day: "2026-12-22", sessionId: 4, audience: "party", mode: "notify", current: true }],
};
const data: GalleryIndex = { images: [picture], albums: [], sessions: [{ id: 4, name: "Market", revision: 3 }] };
const editor = (image: GmImage) =>
  <Editor scope={scope} data={{ ...data, images: [image] }} image={image} select={() => {}} />;
const button = (name: string) => screen.getByRole("button", { name });

test("the GM cannot notify with unsaved details and a refresh with the saved title and tags clears the draft", async () => {
  const edits: unknown[] = [];
  server.use(http.patch("/api/campaigns/5/gallery/images/27", async ({ request }) => {
    edits.push(await request.json());
    return json({ revision: 3 });
  }));
  const user = userEvent.setup();
  const view = renderWithProviders(editor(picture), { user: testUser() });
  await user.type(screen.getByLabelText("Player-facing title"), " Inn ");
  await user.type(screen.getByLabelText("Player-facing tags"), "port,port, coast,");
  expect(button("Notify party")).toBeDisabled();
  await user.click(button("Save details"));
  const saved = { title: "Inn", tags: ["port", "coast"], albumId: null };
  await waitFor(() => expect(edits).toEqual([{ ...saved, expectedRevision: 2 }]));
  view.rerender(editor({ ...picture, ...saved, revision: 3 }));
  await waitFor(() => expect(button("Notify party")).toBeEnabled());
  expect(button("Save details")).toBeDisabled();
  expect(screen.getByLabelText("Player-facing title")).toHaveValue("Inn");
  expect(screen.getByLabelText("Player-facing tags")).toHaveValue("port, coast");
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

test("a new share keeps the draft but conflicting details require review before sending", async () => {
  const user = userEvent.setup();
  const view = renderWithProviders(editor(picture), { user: testUser() });
  await user.type(screen.getByLabelText("Player-facing title"), "Inn");
  const shared = { ...picture, revision: 3, latestShareId: 9, history: [{ ...picture.history[0], id: 9 }, ...picture.history] };
  view.rerender(editor(shared));
  expect(screen.getByLabelText("Player-facing title")).toHaveValue("Inn");
  expect(button("Save details")).toBeEnabled();
  expect(button("Notify party")).toBeDisabled();
  view.rerender(editor({ ...shared, revision: 4, title: "Tavern" }));
  expect(button("Save details")).toBeDisabled();
  expect(button("Notify party")).toBeDisabled();
  await user.click(button("Load latest details"));
  expect(screen.getByLabelText("Player-facing title")).toHaveValue("Tavern");
  expect(button("Notify party")).toBeEnabled();
});

test("a session rename uses the revision the GM started editing, even after another GM renames it", async () => {
  const edits: unknown[] = [];
  server.use(http.patch("/api/campaigns/5/gallery/sessions/4", async ({ request }) => {
    edits.push(await request.json());
    return apiError(409, "Session changed");
  }));
  const user = userEvent.setup();
  const view = renderWithProviders(<Sessions scope={scope} data={data} />, { user: testUser() });
  await user.click(button("Organize sessions"));
  await user.selectOptions(screen.getByRole("combobox"), "4");
  await user.click(screen.getByLabelText("Rename this session"));
  await user.type(screen.getByLabelText("Player-facing session name"), " day");
  view.rerender(<Sessions scope={scope} data={{ ...data, sessions: [{ id: 4, name: "Storm", revision: 4 }] }} />);
  await user.click(button("Rename session"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Session changed");
  expect(edits).toEqual([{ name: "Market day", expectedRevision: 3 }]);
  expect(screen.getByLabelText("Player-facing session name")).toHaveValue("Market day");
});
