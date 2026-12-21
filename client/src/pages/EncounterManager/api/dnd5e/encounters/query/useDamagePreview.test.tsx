import { act, waitFor } from "@testing-library/react";
import { http } from "msw";
import { beforeEach, describe, expect, test } from "vitest";
import type { DamagePreview } from "shared/domain/encounters/dnd5e/combat/damagePreview.js";
import { reviewDamage } from "shared/domain/encounters/dnd5e/combat/damageReview.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderHookWithProviders, testUser } from "src/test/render.js";
import { useDamagePreview, type DamagePreviewInput } from "./useDamagePreview.js";

const player = testUser({ id: 2, isGm: false });
const gm = testUser({ id: 1, isGm: true });
const RUN = "run-1";
const LIN = { instanceId: 0, templateId: 31, controllerRevision: 4 };
const DIM = "from nonmagical attacks while in dim light";

const hit = (overrides: Partial<DamagePreviewInput> = {}): DamagePreviewInput => ({
  campaignId: 7, encounterId: 12, runId: RUN,
  source: { kind: "combatant", instanceId: 0 }, targetIds: [0, 3],
  access: { actors: [LIN], sheetTemplateIds: [LIN.templateId] },
  ...overrides,
});

/** The answer to a request as the server builds it: Lin's rules are known, everyone else's settled. */
function answerTo(url: URL, overrides: Partial<DamagePreview> = {}): DamagePreview {
  const source = url.searchParams.get("sourceId");
  return {
    encounterId: Number(url.pathname.split("/")[4]), runId: RUN, version: 42,
    source: source === "none" ? null : { instanceId: Number(source), templateId: 31 },
    recipients: url.searchParams.get("targetIds")!.split(",").map(Number).map(id => ({
      recipient: { instanceId: id, templateId: id === 0 ? LIN.templateId : 80 + id },
      facts: id === 0
        ? { targetId: id, status: "known" as const, defenses: [{ damageType: "bludgeoning", kind: "resistance" as const, conditionNote: DIM }] }
        : { targetId: id, status: "settled" as const },
    })),
    ...overrides,
  };
}

/**
 * Lets everything already under way finish. It counts turns of the event loop, not milliseconds: on a busy machine
 * a short timer can be due before the answer has been read.
 */
const turns = async (count = 40) => {
  for (let turn = 0; turn < count; turn++) await new Promise(done => setTimeout(done, 0));
};

type Asked = { url: URL; token: string | null; respond: (response?: Response) => Promise<void> };
let asked: Asked[];
/** Answers at once when set. Otherwise each request waits for its own `respond`. */
let respondNow: ((url: URL, attempt: number) => Response) | undefined;

beforeEach(() => {
  asked = [];
  respondNow = undefined;
  server.use(http.get("/api/dnd5e/encounters/:id/damage-preview", ({ request }) => {
    const url = new URL(request.url);
    const { promise, resolve } = Promise.withResolvers<Response>();
    asked.push({
      url, token: request.headers.get("Authorization"),
      respond: (response = json({ ...answerTo(url) })) => act(async () => {
        resolve(response);
        await turns();
      }),
    });
    if (respondNow) resolve(respondNow(url, asked.length));
    return promise;
  }));
});

const settle = () => act(() => turns());
const requests = (count: number) => waitFor(() => expect(asked).toHaveLength(count));

function renderPreview(input: DamagePreviewInput | null = hit(), user = player) {
  /** What every render returned, with the targets that render asked about. */
  const history: { input: DamagePreviewInput | null; state: string }[] = [];
  const rendered = renderHookWithProviders(({ input }: { input: DamagePreviewInput | null }) => {
    const auth = useAuth();
    const preview = useDamagePreview(input);
    history.push({ input, state: preview.status === "ready" ? preview.preview.recipients.map(r => r.recipient.instanceId).join() : preview.status });
    return { ...preview, auth };
  }, { user, sessionToken: "opening", initialProps: { input } });
  const show = (next: DamagePreviewInput | null) => rendered.rerender({ input: next });
  const shown = () => {
    const state = rendered.result.current;
    return state.status === "ready" ? state.preview : state.status === "failed" ? state.reason : state.status;
  };
  const cached = () => JSON.stringify(rendered.queryClient.getQueryCache().getAll().map(q => [q.queryKey, q.state.data]));
  return { ...rendered, show, shown, history, cached };
}

test("zero is a combatant, and a qualifier and a settled target reach the damage review as the server sent them", async () => {
  const view = renderPreview();
  await requests(1);
  expect(Object.fromEntries(asked[0].url.searchParams)).toEqual({ campaignId: "7", sourceId: "0", targetIds: "0,3" });
  expect(asked[0]).toMatchObject({ token: "Bearer opening" });
  expect(view.shown()).toBe("pending");
  await asked[0].respond();
  const { source, recipients: [lin, guard] } = view.shown() as DamagePreview;
  const rolled = { source, ...lin, mode: "rolled" as const, share: "full" as const, portions: [{ amount: 11, damageType: "bludgeoning" }] };
  expect(reviewDamage({ hit: rolled }, rolled)).toMatchObject({
    status: "pending", questions: [{ kind: "ruling", rules: [{ conditionNote: DIM }] }],
  });
  const settled = { source, ...guard, mode: "settled" as const };
  expect(reviewDamage({ hit: settled }, settled)).toEqual({ targetId: 3, status: "settled" });
  expect(view.cached()).not.toContain("opening");
});

test("no source is asked for by name, while an unresolved source, run, target or hit asks nothing", async () => {
  const view = renderPreview(hit({ source: undefined }));
  await waitFor(() => expect(view.result.current.auth.currentUser).not.toBeNull());
  for (const input of [hit({ runId: undefined }), hit({ targetIds: [] }), null]) view.show(input);
  await settle();
  expect(view.shown()).toBe("idle");
  expect(asked).toHaveLength(0);
  view.show(hit({ source: { kind: "environment" } }));
  await requests(1);
  expect(asked[0].url.searchParams.get("sourceId")).toBe("none");
  await asked[0].respond();
  expect(view.shown()).toMatchObject({ source: null });
  view.show(hit({ source: { kind: "unknown" } }));
  expect(view.shown()).toBe("pending");
});

test("returning to a hit reads it again, and answers arriving backwards never show another review", async () => {
  const a = hit(), b = hit({ targetIds: [3] });
  const view = renderPreview(a);
  await requests(1);
  view.show(b);
  await requests(2);
  view.show(a);
  await requests(3);
  const latest = answerTo(asked[2].url, { version: 44 });
  await asked[2].respond(json({ ...latest }));
  expect(view.shown()).toEqual(latest);
  await asked[1].respond(apiError(403, "You have no combatant in play."));
  await asked[0].respond();
  expect(view.shown()).toEqual(latest);
  view.show(b);
  expect(view.shown()).toBe("pending");
  view.show(a);
  expect(view.shown()).toBe("pending");
  // The passing read of B is cancelled before it is sent.
  await requests(4);
  expect(asked[3].url.searchParams.get("targetIds")).toBe("0,3");
  for (const { input, state } of view.history) expect(["idle", "pending", input?.targetIds.join()]).toContain(state);
});

test("reordered targets are a new review, answered in their new order", async () => {
  respondNow = url => json({ ...answerTo(url) });
  const view = renderPreview();
  await waitFor(() => expect(view.shown()).toHaveProperty("version"));
  view.show(hit({ targetIds: [3, 0] }));
  expect(view.shown()).toBe("pending");
  await waitFor(() => expect(view.history.at(-1)?.state).toBe("3,0"));
});

test("the same hit in new objects keeps its preview", async () => {
  respondNow = url => json({ ...answerTo(url) });
  const other = { instanceId: 5, templateId: 40, controllerRevision: 1 };
  const view = renderPreview(hit({ access: { actors: [LIN, other], sheetTemplateIds: [31, 40] } }));
  await waitFor(() => expect(view.shown()).toHaveProperty("version"));
  view.show(hit({ access: { actors: [other, LIN], sheetTemplateIds: [40, 31] } }));
  await settle();
  expect(view.shown()).toHaveProperty("version");
  expect(asked).toHaveLength(1);
});

test.each<{ what: string; from?: Partial<DamagePreviewInput>; to: Partial<DamagePreviewInput> }>([
  { what: "campaign", to: { campaignId: 8 } },
  { what: "encounter", to: { encounterId: 13 } },
  { what: "run", to: { runId: "run-2" } },
  { what: "first recorded run", from: { runId: null }, to: { runId: RUN } },
  { what: "source", to: { source: { kind: "combatant", instanceId: 3 } } },
  { what: "control", to: { access: { actors: [{ ...LIN, controllerRevision: 5 }], sheetTemplateIds: [31] } } },
  { what: "other actor", to: { access: { actors: [{ instanceId: 5, templateId: 40, controllerRevision: 1 }], sheetTemplateIds: [31] } } },
  { what: "sheet access", to: { access: { actors: [LIN], sheetTemplateIds: [] } } },
])(
  "a changed $what drops the preview at once and reads again", async ({ from, to }) => {
    const view = renderPreview(hit(from));
    await requests(1);
    await asked[0].respond(json({ ...answerTo(asked[0].url, { runId: from ? from.runId : RUN }) }));
    expect(view.shown()).toHaveProperty("version");
    view.show(hit(to));
    expect(view.shown()).toBe("pending");
    await requests(2);
    await waitFor(() => expect(view.cached()).not.toContain(DIM));
  });

describe("losing the last actor", () => {
  const observer = hit({ access: { actors: [], sheetTemplateIds: [] } });

  test("drops the answer under way and one already shown, and regaining it reads again", async () => {
    const view = renderPreview();
    await requests(1);
    view.show(observer);
    await asked[0].respond();
    expect(view.shown()).toBe("idle");
    view.show(hit());
    await requests(2);
    expect(view.shown()).toBe("pending");
    await asked[1].respond();
    expect(view.shown()).toHaveProperty("version");
    view.show(observer);
    expect(view.shown()).toBe("idle");
    await waitFor(() => expect(view.cached()).not.toContain(DIM));
    view.show(hit());
    expect(view.shown()).toBe("pending");
  });

  test("does not concern a GM", async () => {
    respondNow = url => json({ ...answerTo(url) });
    const view = renderPreview(observer, gm);
    await waitFor(() => expect(view.shown()).toHaveProperty("version"));
  });
});

describe("session", () => {
  test("the same account signing in again starts a new review, and the older answer never lands", async () => {
    server.use(http.post("/api/auth/login", () => json({
      user: player, session: { token: "second", createdAt: player.createdAt, expiresAt: "2999-01-01T00:00:00.000Z" },
    })));
    const view = renderPreview();
    await requests(1);
    await asked[0].respond();
    expect(view.shown()).toHaveProperty("version", 42);
    act(() => view.result.current.refresh());
    await requests(2);
    await act(() => view.result.current.auth.login({ username: "mira", password: "test" }));
    await requests(3);
    expect(asked[2].token).toBe("Bearer second");
    await asked[1].respond();
    expect(view.shown()).toBe("pending");
    await asked[2].respond(json({ ...answerTo(asked[2].url, { version: 50 }) }));
    expect(view.shown()).toHaveProperty("version", 50);
    expect(view.cached()).not.toMatch(/opening|second/);
  });

  test.each([
    { late: "answer", response: undefined },
    { late: "refusal", response: () => apiError(409, "Combat is not running.") },
  ])("a late $late after another tab replaced the session is dropped, and nothing more is sent", async ({ response }) => {
    const view = renderPreview();
    await requests(1);
    localStorage.setItem("sessionToken", "other");
    await asked[0].respond(response?.());
    await waitFor(() => expect(view.shown()).toBe("session"));
    act(() => view.result.current.refresh());
    await waitFor(() => expect(view.shown()).toBe("session"));
    await settle();
    expect(asked).toHaveLength(1);
    expect(view.cached()).not.toContain(DIM);
  });
});

describe("refusals", () => {
  test("a conflict is read again once and then shows the fresh facts", async () => {
    respondNow = (url, attempt) => attempt === 1 ? apiError(409, "Access to a target changed.") : json({
      ...answerTo(url, { recipients: [0, 3].map(id => ({ recipient: { instanceId: id, templateId: 31 }, facts: { targetId: id, status: "settled" } })) }),
    });
    const view = renderPreview();
    await waitFor(() => expect(view.shown()).toHaveProperty("recipients.0.facts.status", "settled"));
    expect(asked).toHaveLength(2);
  });

  test("a lasting conflict stops after two requests, and refresh asks again", async () => {
    respondNow = () => apiError(409, "A target is no longer available.");
    const view = renderPreview();
    await waitFor(() => expect(view.shown()).toBe("conflict"));
    await settle();
    expect(asked).toHaveLength(2);
    expect(view.result.current).toMatchObject({ error: { message: "A target is no longer available." } });
    respondNow = url => json({ ...answerTo(url) });
    act(() => view.result.current.refresh());
    expect(view.shown()).toBe("pending");
    await waitFor(() => expect(view.shown()).toHaveProperty("version"));
  });

  test.each([401, 403, 404])("a %i after a preview was shown is final and leaves no facts behind", async status => {
    const view = renderPreview();
    await requests(1);
    await asked[0].respond();
    act(() => view.result.current.refresh());
    expect(view.shown()).toBe("pending");
    await requests(2);
    await asked[1].respond(apiError(status, "Encounter not found"));
    await waitFor(() => expect(view.shown()).toBe("access"));
    await settle();
    expect(asked).toHaveLength(2);
    expect(view.cached()).not.toContain(DIM);
  });

  test("a server failure is retried once by itself, then by refresh", async () => {
    respondNow = () => apiError(503, "Unavailable");
    const view = renderPreview();
    await waitFor(() => expect(view.shown()).toBe("error"), { timeout: 3000 });
    expect(asked).toHaveLength(2);
    respondNow = url => json({ ...answerTo(url) });
    act(() => view.result.current.refresh());
    await waitFor(() => expect(view.shown()).toHaveProperty("version"));
  });

  test("a refusal does not follow the viewer to the next hit", async () => {
    respondNow = url => url.searchParams.get("targetIds") === "3" ? json({ ...answerTo(url) }) : apiError(403, "No");
    const view = renderPreview();
    await waitFor(() => expect(view.shown()).toBe("access"));
    view.show(hit({ targetIds: [3] }));
    expect(view.shown()).toBe("pending");
    await waitFor(() => expect(view.shown()).toHaveProperty("version"));
  });
});

test.each([
  { fight: "a legacy fight that got its first run", known: null, answered: "run-1" },
  { fight: "a replaced fight", known: "run-1", answered: "run-2" },
])("$fight is not shown under the old run or asked about in a loop, and the new run gets its own review", async ({ known, answered }) => {
  respondNow = url => json({ ...answerTo(url, { runId: answered }) });
  const view = renderPreview(hit({ runId: known }));
  await waitFor(() => expect(view.shown()).toBe("run"));
  await settle();
  expect(asked).toHaveLength(1);
  expect(view.cached()).not.toContain(DIM);
  view.show(hit({ runId: answered }));
  await waitFor(() => expect(view.shown()).toHaveProperty("runId", answered));
});

test.each([
  ["encounter", { encounterId: 13 }],
  ["source", { source: null }],
  ["target order", { recipients: [3, 0].map(id => ({ recipient: { instanceId: id, templateId: 31 }, facts: { targetId: id, status: "settled" as const } })) }],
  ["targets", { recipients: [] }],
  ["facts", { recipients: [0, 3].map(id => ({ recipient: { instanceId: id, templateId: 31 }, facts: { targetId: 3, status: "settled" as const } })) }],
])("an answer about another %s is refused", async (_name, wrong) => {
  respondNow = url => json({ ...answerTo(url, wrong) });
  const view = renderPreview();
  await waitFor(() => expect(view.shown()).toBe("error"));
  expect(asked).toHaveLength(1);
});
