import { refreshUsage } from "../../api/query/referenceRefresh.js";
import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, expect, test } from "vitest";
import { toEffectRow, type LibraryEffect } from "shared/DTO/effects/library.js";
import { useCampaignSelection } from "src/app/contexts/CampaignSelectionContext.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { RouterProbe, currentUrl, go } from "src/test/routerProbe.js";
import { Compendium } from "../Compendium.js";

const base = "/api/dnd5e/effects";
const effect: LibraryEffect = {
  kind: "library", id: 7, revision: 1, origin: "homebrew", maker: { id: 1, name: "tester" },
  preset: {
    name: "Frost", concentration: true, reference: "Private source",
    variants: [{ key: "ice", name: "Ice", rules: { conditions: [{ name: "restrained" }], concentration: false } }],
  },
};

beforeEach(() => {
  installLayoutApis();
  installMatchMedia(390);
  server.use(
    http.get("/api/dnd5e/spells", () => json({ spells: [] })),
    http.get("/api/dnd5e/entities/mine", () => json({ entities: [] })),
    http.get("/api/campaigns/:id/party", () => json({ party: [] })),
  );
});

test("a player without a campaign finds a variant by condition and reads its overrides with the keyboard", async () => {
  const user = userEvent.setup();
  server.use(
    http.get(`${base}/rows`, ({ request }) => json(new URL(request.url).search ? [] : [toEffectRow(effect)])),
    http.get(`${base}/7`, ({ request }) => new URL(request.url).search ? json({}, 404) : json(effect)),
  );
  renderWithProviders(<Compendium />, {
    route: "/compendium?section=effects", user: testUser({ isGm: false }), campaigns: [],
  });
  await screen.findByRole("listbox");
  await user.type(screen.getByRole("searchbox"), "Restrained");
  await user.selectOptions(screen.getByLabelText("Tracking"), "Conditions");
  await user.selectOptions(screen.getByLabelText("Origin"), "Official");
  expect(screen.getByText("No effects match.")).toBeVisible();
  await user.selectOptions(screen.getByLabelText("Origin"), "Homebrew");
  screen.getByRole("listbox").focus();
  await user.keyboard("{ArrowDown}{Enter}");
  const dialog = await screen.findByRole("dialog", { name: "Frost" });
  await user.click(within(dialog).getByRole("button", { name: "Ice" }));
  expect(within(dialog).getByText("Restrained")).toBeVisible();
  expect(within(dialog).queryByText("Concentration")).toBeNull();
  await user.click(within(dialog).getByRole("button", { name: "Close" }));
  expect(screen.getByRole("searchbox")).toHaveValue("Restrained");
});

function SwitchCampaign() {
  const { select } = useCampaignSelection();
  return <>{[1, 2].map(id => <button key={id} onClick={() => select(id)}>Campaign {id}</button>)}</>;
}

test.each([true, false])("a returning viewer cannot read a revoked source or a revoked effect (GM %s)", async isGm => {
  installMatchMedia(1280);
  server.use(http.get("/api/dnd5e/spells", () => json({ spells: [] })));
  const user = userEvent.setup();
  let revoked = false;
  const visible = (request: Request) => !revoked && new URL(request.url).searchParams.get("campaignId") === "1";
  const redacted = { ...effect, preset: { name: "Frost", reference: "Public reminder" } };
  server.use(
    http.get(`${base}/rows`, ({ request }) => json(revoked ? [] : [toEffectRow(visible(request) ? effect : redacted)])),
    http.get(`${base}/7`, ({ request }) => revoked ? json({}, 404) : json(visible(request) ? effect : redacted)),
  );
  renderWithProviders(<><SwitchCampaign /><Compendium /><RouterProbe /></>, {
    route: "/compendium?effect=7", user: testUser({ isGm }), campaigns: [testCampaign({ id: 1 }), testCampaign({ id: 2 })],
  });
  await screen.findByRole("searchbox");
  await user.click(screen.getByText("Campaign 1"));
  await screen.findByText("Private source");
  await user.click(screen.getByText("Campaign 2"));
  expect(screen.queryByText("Private source")).toBeNull();
  await screen.findByText("Public reminder");
  revoked = true;
  await user.click(screen.getByText("Campaign 1"));
  expect(screen.queryByText("Private source")).toBeNull();
  await screen.findByText("This effect is unavailable.");
  expect(screen.queryByText("Frost")).toBeNull();
  await user.click(screen.getByText("Back to effects"));
  expect(currentUrl()).toBe("/compendium?section=effects");
});

test("a revoked mobile deep link can be dismissed after returning to a previously cached scope", async () => {
  const user = userEvent.setup();
  let revoked = false;
  server.use(
    http.get(`${base}/rows`, () => json(revoked ? [] : [toEffectRow(effect)])),
    http.get(`${base}/7`, () => revoked ? json({}, 404) : json(effect)),
    http.get("/api/dnd5e/pc-options", () => json({ rows: [], total: 0, offset: 0, limit: 25 })),
  );
  renderWithProviders(<><Compendium /><RouterProbe /></>, {
    route: "/compendium?effect=7", user: testUser({ isGm: false }), campaigns: [testCampaign()],
  });
  await screen.findByText("Private source");
  await go("/compendium?section=options");
  revoked = true;
  await go(-1);
  expect(screen.queryByText("Private source")).toBeNull();
  const dialog = await screen.findByRole("dialog");
  await user.click(await within(dialog).findByText("Back to effects"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(currentUrl()).toBe("/compendium?section=effects");
});

test("a mounted list drops a revoked row on Back to effects and when opening another preset", async () => {
  installMatchMedia(1280);
  const user = userEvent.setup();
  const other = { ...effect, id: 8, preset: { name: "Flame", reference: "Torch" } };
  let revoked = false;
  server.use(
    http.get(`${base}/rows`, () => json((revoked ? [other] : [effect, other]).map(toEffectRow))),
    http.get(`${base}/7`, () => json({}, 404)),
    http.get(`${base}/8`, () => json(other)),
  );
  renderWithProviders(<><Compendium /><RouterProbe /></>, {
    route: "/compendium?section=effects", user: testUser({ isGm: false }), campaigns: [],
  });
  await screen.findByRole("option", { name: /Frost/ });
  revoked = true;
  await go("/compendium?effect=7");
  await user.click(await screen.findByText("Back to effects"));
  await go("/compendium?effect=8");
  await screen.findByText("Torch");
  expect(screen.queryByText("Frost")).toBeNull();
});

test("source writes remove and restore direct links on the same effect revision", async () => {
  server.use(http.get("/api/dnd5e/spells", () => json({ spells: [] })));
  installMatchMedia(1280);
  let visible = true;
  const read = (): LibraryEffect => visible ? {
    ...effect, preset: { ...effect.preset, sources: [{ candidateId: "opaque" }] },
    sourceLinks: [{ kind: "entity", id: 31 }],
  } : { ...effect, preset: { name: "Frost", sources: [] } };
  server.use(http.get(`${base}/rows`, () => json([toEffectRow(read())])), http.get(`${base}/7`, () => json(read())));
  const { queryClient } = renderWithProviders(<Compendium />, {
    route: "/compendium?effect=7", user: testUser({ isGm: true }), campaigns: [],
  });
  const link = () => screen.findByRole("link", { name: "Open entity #31" });
  expect(await link()).toHaveAttribute("href", "/compendium?entity=31&view=browse");
  visible = false;
  refreshUsage(queryClient);
  await screen.findByText("Until ended by hand");
  expect(screen.queryByRole("link", { name: "Open entity #31" })).toBeNull();
  visible = true;
  refreshUsage(queryClient);
  expect(await link()).toBeVisible();
});
