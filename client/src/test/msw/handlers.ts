import { http, HttpResponse, type JsonBodyType } from "msw";
import { BUILT_IN_VOCABULARY, type RuleResolveRequest, type VocabularyKind, type VocabularyTerm } from "shared/DTO/dnd5eLibrary/types.js";
import type { BackupStatusDTO } from "shared/DTO/dataBackup/types.js";
import type { NoteBackupsDTO, NoteChangesDTO, NoteOperationsDTO } from "shared/DTO/notes/types.js";
import type { OpeningHpReview } from "shared/domain/encounters/dnd5e/openingHp.js";
import type { EntityResolveRequest } from "shared/domain/dnd5e/references.js";

/** The built-in terms as the server seeds them (code, capitalized label, seeded position). */
export const builtInTermRows = (): VocabularyTerm[] =>
  (Object.keys(BUILT_IN_VOCABULARY) as VocabularyKind[]).flatMap(kind =>
    BUILT_IN_VOCABULARY[kind].map((code, position) => ({
      kind, code, label: code.charAt(0).toUpperCase() + code.slice(1), builtIn: true, position,
    })));

/**
 * Default handlers shared by every client test. Keep this near-empty: tests declare the requests they
 * expect with `server.use(http.get("/api/...", () => json(...)))`. The two library lists,
 * the printed rules, the creature links and a fight's named reactions are the exception: every Compendium editor
 * reads the lists on mount, every text that names a condition or a creature asks for it, and every running board
 * asks for reactions, active armor, pending actions and, for a GM, their own preferences. The Notes page asks for the vault's backups and its last move, a board in
 * preparation for the HP its PCs would open on. A test that cares serves its own.
 */
export const handlers = [
  // The app shell reads this on every player campaign watch, independently of the active page.
  http.get("/api/campaigns/:id/gallery/summary", () => HttpResponse.json({ unread: 0, latestShareId: 0 })),
  http.get("/api/dnd5e/vocabulary", () => HttpResponse.json({ terms: builtInTermRows() })),
  http.get("/api/dnd5e/sources", () => HttpResponse.json({ sources: [] })),
  http.post("/api/dnd5e/rules/resolve", async ({ request }) => {
    const { refs } = await request.json() as RuleResolveRequest;
    return HttpResponse.json({ results: refs.map(ref => ({ ref: { ...ref }, rule: null })) });
  }),
  http.post("/api/dnd5e/entities/resolve", async ({ request }) => {
    const { refs } = await request.json() as EntityResolveRequest;
    return HttpResponse.json({ results: refs.map(ref => ({ ref: { ...ref }, entity: null })) });
  }),
  http.get("/api/users/me/preferences", () => HttpResponse.json({ preferences: {} })),
  http.get("/api/backups/status", () => HttpResponse.json({ completeAgeMs: 0, inspectionWarning: null, sizeWarning: null, copyWarning: null, lastFailure: null } satisfies BackupStatusDTO)),
  http.get("/api/notes/backups", () => HttpResponse.json({
    vaultId: "fixture-vault", vaultAvailable: true, location: "unset", locationProblem: null,
    running: null, dailyFailure: null, storedBytes: 0, backups: [],
  } satisfies NoteBackupsDTO)),
  http.post("/api/notes/changes", () => HttpResponse.json({
    vaultId: "fixture-vault", cursor: "fixture-cursor", changed: [], added: [], removed: [], rescan: false,
  } satisfies NoteChangesDTO)),
  http.get("/api/notes/operations", () =>
    HttpResponse.json({ vaultId: "fixture-vault", mover: "obsidian", setupProblems: [], trashProblems: [], operation: null } satisfies NoteOperationsDTO)),
  http.get("/api/dnd5e/encounters/:id/reactions", () => HttpResponse.json({ characters: [] })),
  http.get("/api/dnd5e/encounters/:id/history/:runId/proposals", () => HttpResponse.json({ proposals: [] })),
  http.get("/api/dnd5e/encounters/:id/numbers", () => HttpResponse.json({ members: [] })),
  http.get("/api/dnd5e/encounters/:id/opening-hp", () =>
    HttpResponse.json({ version: 0, party: [], others: [], unavailable: [] } satisfies OpeningHpReview)),
];

/** A JSON success response. */
export const json = <T extends JsonBodyType>(body: T, status = 200) => HttpResponse.json(body, { status });

/** An error response in the shape the API modules read: `{ message }`. */
export const apiError = (status: number, message: string) => HttpResponse.json({ message }, { status });

/** The item list as the Items page reads it and as the item picker does. */
export const ITEM_LISTS = /\/api\/dnd5e\/items(?:\/rows)?$/;
