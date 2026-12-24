import { useState } from "react";
import { screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, expect, test } from "vitest";
import type { PcCatalogOptionSummary } from "shared/DTO/pcCatalog/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import type { ItemViewer } from "../../../api/query/itemKeys.js";
import { ReferenceVisit } from "../../../hooks/ReferenceVisit.js";
import { OptionsSection } from "./OptionsSection.js";

// The Compendium unmounts Options while another section is shown.

const summary = (id: number, name: string, rest: Partial<PcCatalogOptionSummary> = {}): PcCatalogOptionSummary =>
  ({ id, kind: "classFeature", name, source: "XPHB", origin: "imported", ...rest });
const fighter = summary(1, "Fighter", { kind: "class" });
let total = 60;
let fighterHidden = false;

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
  total = 60;
  fighterHidden = false;
  server.use(
    http.get("/api/dnd5e/pc-options", ({ request }) => {
      const query = new URL(request.url).searchParams;
      const offset = Number(query.get("offset") ?? 0);
      if (query.get("kind") === "class") return json({ rows: fighterHidden ? [] : [fighter], total: 1, offset: 0, limit: 25 });
      const rows = Array.from({ length: total }, (_, index) => summary(100 + index, `Feature ${index + 1}`)).slice(offset, offset + 25);
      return json({ rows, total, offset, limit: 25 });
    }),
    http.get("/api/dnd5e/pc-options/1", () => fighterHidden
      ? json({ error: "Option not found" }, 404)
      : json({ ...fighter, metadata: {}, choices: [], references: [], sections: [] })),
  );
});

function Host({ first, second = first }: { first: ItemViewer; second?: ItemViewer }) {
  const [visit, setVisit] = useState(1);
  const viewer = visit === 1 ? first : second;
  return (
    <>
      <button type="button" onClick={() => setVisit(visit + 1)}>{visit % 2 ? "Leave" : "Return"}</button>
      {visit % 2 === 1 && <ReferenceVisit.Provider value={viewer.isGm ? 0 : String(visit)}><OptionsSection viewer={visit === 1 ? first : second} selectedId={null} onSelect={() => {}} /></ReferenceVisit.Provider>}
    </>
  );
}

const render = (first: ItemViewer, second?: ItemViewer) => {
  renderWithProviders(<Host first={first} second={second} />, { route: "/compendium?section=options", user: testUser({ id: first.userId, isGm: first.isGm }), campaigns: [testCampaign()] });
  return userEvent.setup();
};
const away = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole("button", { name: "Leave" }));
  await user.click(screen.getByRole("button", { name: "Return" }));
};
const search = () => screen.getByRole("searchbox", { name: "Search options by name or text" });

test("coming back finds the search, filters and page as they were", async () => {
  const user = render({ userId: 11, isGm: true, campaignId: 1 });
  await screen.findByText("Feature 1");
  await user.type(search(), "feat");
  await user.click(screen.getByRole("button", { name: "Class features" }));
  await user.click(await screen.findByRole("button", { name: "Next page" }));
  await user.click(await screen.findByRole("button", { name: "Next page" }));
  expect(await screen.findByText("51–60 of 60")).toBeInTheDocument();

  await away(user);
  expect(search()).toHaveValue("feat");
  expect(screen.getByRole("button", { name: "Class features" })).toHaveAttribute("aria-pressed", "true");
  expect(await screen.findByText("51–60 of 60")).toBeInTheDocument();
});

test("another account or campaign starts afresh", async () => {
  const user = render({ userId: 12, isGm: true, campaignId: 1 }, { userId: 12, isGm: true, campaignId: 2 });
  await user.type(search(), "feat");
  await away(user);
  expect(search()).toHaveValue("");
});

test("a page that is past the end by now shows the last one", async () => {
  const user = render({ userId: 13, isGm: false, campaignId: 1 });
  await user.click(await screen.findByRole("button", { name: "Next page" }));
  await user.click(await screen.findByRole("button", { name: "Next page" }));
  expect(await screen.findByText("51–60 of 60")).toBeInTheDocument();
  total = 30;
  await away(user);
  expect(await screen.findByText("26–30 of 30")).toBeInTheDocument();
});

test("a player's parent filter comes back only while the parent can still be seen", async () => {
  const user = render({ userId: 14, isGm: false, campaignId: 1 });
  await user.click(screen.getByRole("button", { name: "Class features" }));
  await user.click(screen.getByRole("combobox", { name: "Find parent" }));
  await user.click(await screen.findByRole("option", { name: /Fighter/ }));
  await away(user);
  expect(await screen.findByRole("button", { name: "Clear parent: Fighter" })).toBeInTheDocument();

  fighterHidden = true;
  await away(user);
  await waitFor(() => expect(screen.getByRole("combobox", { name: "Find parent" })).toBeInTheDocument());
  expect(await screen.findByText("1–25 of 60")).toBeInTheDocument();
  expect(screen.queryByText("Fighter")).not.toBeInTheDocument();
});
