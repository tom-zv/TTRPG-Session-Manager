import type { PcEligibilityPage, PcEligibilityRequest } from "shared/DTO/pcCatalog/eligibility.js";
import type {
  PcCatalogCampaigns, PcCatalogCampaignsResult, PcCatalogCreateInput, PcCatalogDeleteConflict, PcCatalogDuplicateInput,
  PcCatalogOptionAuthoring, PcCatalogOptionDetail, PcCatalogReplaceInput, PcCatalogRevisionConflict, PcCatalogPage, PcCatalogQuery,
  PcCatalogVisibilityInput, PcCatalogWriteResult,
} from "shared/DTO/pcCatalog/types.js";
import type { OptionRef, OptionResolveResult, RecordUsage } from "shared/domain/dnd5e/references.js";
import type { CompendiumCampaigns } from "shared/domain/compendiumScope.js";
import { readFailure, send } from "src/api/request.js";
import type { WriteIssue } from "shared/domain/writeValidation.js";
import { WriteValidationError, writeFailure } from "src/api/writeFailure.js";

export class PcCatalogHttpError extends Error {
  constructor(message: string, readonly status: number, readonly issues?: WriteIssue[], readonly conflict?: PcCatalogRevisionConflict) {
    super(message);
    this.name = "PcCatalogHttpError";
  }
}

/** A delete the server refused because live options belong to this one. */
export class PcCatalogDependantsError extends Error {
  constructor(readonly count: number) {
    super(`${count} other options belong to this one.`);
    this.name = "PcCatalogDependantsError";
  }
}

const root = "/api/dnd5e/pc-options";

function url(path: string, query: PcCatalogQuery & { cascade?: 1; expected?: number }): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) params.set(key, String(value));
  }
  const search = params.toString();
  return `${root}${path}${search ? `?${search}` : ""}`;
}

async function request<T>(path: string, query: PcCatalogQuery, options: {
  method?: "GET" | "POST" | "PUT" | "DELETE";
  body?: unknown;
  signal?: AbortSignal;
} = {}): Promise<T | null> {
  const response = await send(url(path, query), {
    method: options.method ?? "GET",
    signal: options.signal,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  if ([401, 403, 404].includes(response.status) && (options.method ?? "GET") === "GET") return null;
  if (response.status === 409 && options.method === "PUT") {
    const { message, body } = await readFailure(response, "Failed to access PC options");
    const { code, revision, authoring } = body;
    const conflict = code === "stale-option" && typeof revision === "number" && Number.isSafeInteger(revision) && revision > 0 && authoring
      ? { code, revision, authoring: authoring as PcCatalogOptionAuthoring } satisfies PcCatalogRevisionConflict : undefined;
    throw new PcCatalogHttpError(message, response.status, undefined, conflict);
  }
  if (!response.ok) {
    const error = await writeFailure(response, "Failed to access PC options");
    throw new PcCatalogHttpError(
      error.message, response.status, error instanceof WriteValidationError ? error.issues : undefined,
    );
  }
  return await response.json() as T;
}

async function write<T>(path: string, campaignId: number | null, method: "POST" | "PUT", body: unknown): Promise<T> {
  const answer = await request<T>(path, campaignId === null ? {} : { campaignId }, { method, body });
  if (answer === null) throw new Error("The PC option response was empty.");
  return answer;
}

export const PcCatalogApi = {
  async eligible({ campaignId, ...body }: PcEligibilityRequest, signal?: AbortSignal): Promise<PcEligibilityPage> {
    const page = await request<PcEligibilityPage>("/eligible", { campaignId }, { method: "POST", body, signal });
    if (page === null) throw new Error("The PC option response was empty.");
    return page;
  },
  list: (query: PcCatalogQuery, signal?: AbortSignal) => request<PcCatalogPage>("", query, { signal }),
  detail: (id: number, campaignId: number | null, signal?: AbortSignal) =>
    request<PcCatalogOptionDetail>(`/${id}`, campaignId === null ? {} : { campaignId }, { signal }),
  create: (campaignId: number | null, input: PcCatalogCreateInput) =>
    write<PcCatalogOptionDetail>("", campaignId, "POST", input),
  update: (campaignId: number | null, id: number, input: PcCatalogReplaceInput) =>
    write<PcCatalogWriteResult>(`/${id}`, campaignId, "PUT", input),
  /** One visible option or null per reference, in order (at most OPTION_RESOLVE_LIMIT per call). */
  async resolve(campaignId: number | null, refs: OptionRef[], signal?: AbortSignal): Promise<OptionResolveResult> {
    const answer = await request<OptionResolveResult>("/resolve", campaignId === null ? {} : { campaignId }, { method: "POST", body: { refs }, signal });
    return answer ?? { results: [] };
  },
  /** GM: the records that use the option. */
  async usage(campaignId: number | null, id: number, signal?: AbortSignal): Promise<RecordUsage> {
    const answer = await request<RecordUsage>(`/${id}/usage`, campaignId === null ? {} : { campaignId }, { signal });
    if (answer === null) throw new Error("This option is no longer available.");
    return answer;
  },
  setVisibility: (campaignId: number | null, id: number, input: PcCatalogVisibilityInput) =>
    write<PcCatalogOptionDetail>(`/${id}/visibility`, campaignId, "PUT", input),
  /** GM: the official version in the write shape; fails (409) for a homebrew option. */
  async official(campaignId: number | null, id: number, signal?: AbortSignal): Promise<PcCatalogOptionAuthoring> {
    const response = await send(url(`/${id}/official`, campaignId === null ? {} : { campaignId }), { signal });
    if (!response.ok) throw new PcCatalogHttpError((await writeFailure(response, "Failed to load the official option")).message, response.status);
    return await response.json() as PcCatalogOptionAuthoring;
  },
  /** GM: restores the official version; answers the option. */
  reset: (campaignId: number | null, id: number) => write<PcCatalogWriteResult>(`/${id}/reset`, campaignId, "POST", {}),
  duplicate: (campaignId: number | null, id: number, input: PcCatalogDuplicateInput) =>
    write<PcCatalogOptionDetail>(`/${id}/duplicate`, campaignId, "POST", input),
  /**
   * GM: soft delete. Without `cascade` the server refuses while other options belong to this one and says how many.
   * With `expected` a cascade runs only when exactly that many belong to it; otherwise it refuses the same way.
   */
  async remove(campaignId: number | null, id: number, cascade: boolean, expected?: number): Promise<void> {
    const query = { ...(campaignId === null ? {} : { campaignId }), ...(cascade ? { cascade: 1 as const } : {}), ...(cascade && expected !== undefined ? { expected } : {}) };
    const response = await send(url(`/${id}`, query), { method: "DELETE" });
    if (response.ok) return;
    const body: unknown = await response.clone().json().catch(() => ({}));
    const details = typeof body === "object" && body !== null ? (body as { details?: Partial<PcCatalogDeleteConflict> }).details : undefined;
    if (response.status === 409 && typeof details?.descendants === "number") throw new PcCatalogDependantsError(details.descendants);
    throw new PcCatalogHttpError((await writeFailure(response, "Failed to delete the option")).message, response.status);
  },
  async campaigns(campaignId: number | null, id: number, signal?: AbortSignal): Promise<PcCatalogCampaigns> {
    const answer = await request<PcCatalogCampaigns>(`/${id}/campaigns`, campaignId === null ? {} : { campaignId }, { signal });
    if (answer === null) throw new Error("This option is no longer available.");
    return answer;
  },
  /** GM: every campaign (null) or only the listed ones; `option` is null once the read's campaign no longer has it. */
  setCampaigns: (campaignId: number | null, id: number, campaignIds: CompendiumCampaigns) =>
    write<PcCatalogCampaignsResult>(`/${id}/campaigns`, campaignId, "PUT", { campaignIds }),
};
