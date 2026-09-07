import type { Request, Response, NextFunction } from "express";
import itemService from "./itemService.js";
import { ValidationError } from "../../HttpErrors.js";
import type { AuthRequest } from "src/middleware/userAuth.js";
import {
  ITEM_ID_MAX,
  ITEM_KINDS,
  ITEM_LIMITS,
  ITEM_LIST_LIMITS,
  validateItemInput,
  validateItemRelationsInput,
  validateItemResolveRequest,
  type ItemCampaignsResult,
  type ItemDuplicateInput,
  type ItemInput,
  type ItemKind,
  type ItemOfficialResult,
  type ItemListResult,
  type ItemMembersResult,
  type ItemOrigin,
  type ItemResolveResult,
  type ItemWriteResult,
} from "shared/domain/dnd5e/item.js";
import {
  itemDbToDomain,
  itemDbToSummary,
} from "src/utils/format-transformers/encounter-transformers/dnd5e/item-transformer.js";
import { isCompendiumId, validateCampaignsInput, validatePlacement, validateVisibilityInput } from "shared/domain/compendiumScope.js";
import type { ItemListFilter, ItemPage } from "./itemModel.js";
import type { ItemViewer } from "./types.js";

async function viewerOf(req: Request): Promise<ItemViewer> {
  const user = (req as AuthRequest).userSession!.userDb;
  const raw = req.query.campaignId;
  if (raw === undefined) return itemService.viewerFor(user, null);
  const id = typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!isCompendiumId(id)) throw new ValidationError("campaignId must be a campaign ID.");
  return itemService.viewerFor(user, id);
}

function readItemId(req: Request): number {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0 || id > ITEM_ID_MAX) throw new ValidationError("Item ID must be a positive integer");
  return id;
}

// ─── Query parsing ────────────────────────────────────────────────────────────
// Enumerated lists support commas. Each sources parameter is one literal source name.

class QueryReader {
  readonly errors: string[] = [];
  constructor(private readonly query: Record<string, unknown>) {}

  private strings(key: string): string[] | undefined {
    const raw = this.query[key];
    if (raw === undefined) return undefined;
    const values = Array.isArray(raw) ? raw : [raw];
    if (values.some(value => typeof value !== "string")) {
      this.errors.push(`${key} must be text.`);
      return undefined;
    }
    return values as string[];
  }

  text(key: string, max: number): string | undefined {
    const raw = this.query[key];
    if (raw === undefined) return undefined;
    if (typeof raw !== "string") {
      this.errors.push(`${key} must be text.`);
      return undefined;
    }
    const value = raw.trim();
    if (value.length > max) this.errors.push(`${key} can be at most ${max} characters.`);
    return value || undefined;
  }

  /** Terms from a vocabulary the GM can extend: any text, so an unknown term just matches nothing. */
  terms(key: string, max: number, count: number): string[] | undefined {
    const values = this.strings(key)?.flatMap(value => value.split(",")).map(value => value.trim()).filter(Boolean);
    if (!values || values.length === 0) return undefined;
    if (values.length > count || values.some(value => value.length > max)) {
      this.errors.push(`${key} can list at most ${count} values of at most ${max} characters.`);
    }
    return [...new Set(values)];
  }

  oneOf<T extends string>(key: string, allowed: readonly T[]): T[] | undefined {
    const values = this.strings(key)?.flatMap(value => value.split(",")).map(value => value.trim()).filter(Boolean);
    if (!values || values.length === 0) return undefined;
    const unknown = values.filter(value => !(allowed as readonly string[]).includes(value));
    if (unknown.length > 0) this.errors.push(`${key} must be among: ${allowed.join(", ")}.`);
    return [...new Set(values)] as T[];
  }

  names(key: string, max: number, count: number): string[] | undefined {
    const values = this.strings(key)?.map(value => value.trim()).filter(Boolean);
    if (!values || values.length === 0) return undefined;
    if (values.length > count || values.some(value => value.length > max)) {
      this.errors.push(`${key} can list at most ${count} values of at most ${max} characters.`);
    }
    return [...new Set(values)];
  }

  flag(key: string): boolean | undefined {
    const raw = this.query[key];
    if (raw === undefined) return undefined;
    if (raw === "true") return true;
    if (raw === "false") return false;
    this.errors.push(`${key} must be true or false.`);
    return undefined;
  }

  whole(key: string, fallback: number, min: number, max: number): number {
    const raw = this.query[key];
    if (raw === undefined) return fallback;
    const value = typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isSafeInteger(value) || value < min || value > max) {
      this.errors.push(`${key} must be a whole number from ${min} to ${max}.`);
      return fallback;
    }
    return value;
  }

  offset(): number {
    return this.whole("offset", 0, 0, ITEM_ID_MAX);
  }

  limit(): number {
    return this.whole("limit", ITEM_LIST_LIMITS.defaultLimit, 1, ITEM_LIST_LIMITS.maxLimit);
  }

  page(): ItemPage {
    return { offset: this.offset(), limit: this.limit() };
  }

  done(): void {
    if (this.errors.length > 0) throw new ValidationError(this.errors.join("\n"));
  }
}

const ORIGINS: readonly ItemOrigin[] = ["imported", "edited", "homebrew"];

function readListFilter(req: Request): ItemListFilter {
  const reader = new QueryReader(req.query as Record<string, unknown>);
  const q = reader.text("q", ITEM_LIST_LIMITS.query);
  const specifics = reader.flag("specifics");
  const filter: ItemListFilter = {
    q,
    includeSpecifics: specifics ?? q !== undefined,
    kinds: reader.oneOf("kinds", ITEM_KINDS),
    categories: reader.terms("categories", ITEM_LIMITS.shortText, ITEM_LIMITS.list),
    origins: reader.oneOf("origins", ORIGINS),
    rarities: reader.terms("rarities", ITEM_LIMITS.shortText, ITEM_LIMITS.list),
    sources: reader.names("sources", ITEM_LIMITS.source, ITEM_LIMITS.list),
    attunement: reader.flag("attunement"),
    offset: reader.offset(),
    limit: req.query.limit === undefined ? undefined : reader.limit(),
  };
  reader.done();
  return filter;
}

// ─── Handlers ─────────────────────────────────────────────────────────────────

async function listItems(req: Request, res: Response, next: NextFunction) {
  try {
    const viewer = await viewerOf(req);
    const { rows, ...page } = await itemService.listItems(readListFilter(req), viewer);
    const result: ItemListResult = { items: rows.map(row => itemDbToSummary(row, viewer)), ...page };
    res.status(200).json(result);
  } catch (err) {
    next(err);
  }
}

async function getItemById(req: Request, res: Response, next: NextFunction) {
  try {
    const viewer = await viewerOf(req);
    const item = await itemService.getItem(readItemId(req), viewer);
    res.status(200).json({ item: itemDbToDomain(item, viewer) });
  } catch (err) {
    next(err);
  }
}

async function getItemUsage(req: Request, res: Response, next: NextFunction) {
  try {
    const viewer = await viewerOf(req);
    res.status(200).json(await itemService.getItemUsage(readItemId(req), viewer));
  } catch (err) {
    next(err);
  }
}

async function getItemMembers(req: Request, res: Response, next: NextFunction) {
  try {
    const viewer = await viewerOf(req);
    const id = readItemId(req);
    const reader = new QueryReader(req.query as Record<string, unknown>);
    const page = reader.page();
    reader.done();
    const { rows, ...rest } = await itemService.getItemMembers(id, viewer, page);
    const result: ItemMembersResult = {
      ...rest,
      members: rows.map(row => ({
        item: itemDbToSummary(row, viewer),
        ...(row.quantity !== null && row.quantity !== undefined ? { quantity: row.quantity } : {}),
      })),
    };
    res.status(200).json(result);
  } catch (err) {
    next(err);
  }
}

async function resolveItems(req: Request, res: Response, next: NextFunction) {
  try {
    const viewer = await viewerOf(req);
    const request = validateItemResolveRequest(req.body);
    if (!request.ok) throw new ValidationError(request.errors.join("\n"));
    const resolved = await itemService.resolveItems(request.value.refs, viewer);
    const result: ItemResolveResult = {
      results: resolved.map(({ ref, row }) => ({ ref, item: row ? itemDbToSummary(row, viewer) : null })),
    };
    res.status(200).json(result);
  } catch (err) {
    next(err);
  }
}

async function readItemInput(req: Request): Promise<ItemInput> {
  const validated = validateItemInput(req.body, await itemService.itemVocabulary());
  if (!validated.ok) throw new ValidationError("Invalid item data.", validated.issues);
  return validated.value;
}

/** An ItemCreateRequest: the input, where the item lives and its kind. */
async function readCreateRequest(req: Request) {
  const body: unknown = req.body;
  const placement = validatePlacement(typeof body === "object" && body !== null && "placement" in body ? body.placement : undefined);
  if (!placement.ok) throw new ValidationError(placement.error);
  const kind: unknown = typeof body === "object" && body !== null && "kind" in body ? body.kind : undefined;
  if (kind !== undefined && !(ITEM_KINDS as readonly unknown[]).includes(kind)) throw new ValidationError("kind must be concrete, family or group.");
  return { input: await readItemInput(req), placement: placement.value, kind: kind as ItemKind | undefined };
}

async function createItem(req: Request, res: Response, next: NextFunction) {
  try {
    const viewer = await viewerOf(req);
    const { input, placement, kind } = await readCreateRequest(req);
    const item = await itemService.createItem(input, placement, viewer, kind);
    res.status(201).json({ item: itemDbToDomain(item, viewer) });
  } catch (err) {
    next(err);
  }
}

async function updateItem(req: Request, res: Response, next: NextFunction) {
  try {
    const viewer = await viewerOf(req);
    const id = readItemId(req);
    const { renamed, ...item } = await itemService.updateItem(id, await readItemInput(req), viewer);
    const result: ItemWriteResult = { item: itemDbToDomain(item, viewer), renamed };
    res.status(200).json(result);
  } catch (err) {
    next(err);
  }
}

/** GET /items/:id/official (GM): the upstream version as the PUT body takes it. 409 for homebrew. */
async function getOfficialItem(req: Request, res: Response, next: NextFunction) {
  try {
    const viewer = await viewerOf(req);
    const official = await itemService.getOfficialItem(readItemId(req), viewer);
    const result: ItemOfficialResult = { official };
    res.status(200).json(result);
  } catch (err) {
    next(err);
  }
}

/** POST /items/:id/reset (GM): restore the official version and clear the edited flag. 409 for homebrew. */
async function resetItem(req: Request, res: Response, next: NextFunction) {
  try {
    const viewer = await viewerOf(req);
    const { renamed, ...item } = await itemService.resetItem(readItemId(req), viewer);
    const result: ItemWriteResult = { item: itemDbToDomain(item, viewer), renamed };
    res.status(200).json(result);
  } catch (err) {
    next(err);
  }
}

function readDuplicateInput(body: unknown): ItemDuplicateInput {
  if (body === undefined || body === null) return {};
  if (typeof body !== "object" || Array.isArray(body)) throw new ValidationError("The duplicate body must be an object.");
  const { name, source } = body as Record<string, unknown>;
  const text = (value: unknown, field: string, max: number): string | undefined => {
    if (value === undefined) return undefined;
    if (typeof value !== "string" || !value.trim() || [...value.trim()].length > max) {
      throw new ValidationError(`${field} must be 1 to ${max} characters.`);
    }
    return value.trim();
  };
  return { name: text(name, "name", ITEM_LIMITS.name), source: text(source, "source", ITEM_LIMITS.source) };
}

/** POST /items/:id/duplicate (GM): 201 with the homebrew copy. The body is an ItemDuplicateRequest. */
async function duplicateItem(req: Request, res: Response, next: NextFunction) {
  try {
    const viewer = await viewerOf(req);
    const id = readItemId(req);
    const body: unknown = req.body;
    let item;
    if (typeof body === "object" && body !== null && "placement" in body) {
      const { input, placement, kind } = await readCreateRequest(req);
      item = await itemService.createItem(input, placement, viewer, kind, id);
    } else {
      item = await itemService.duplicateItem(id, readDuplicateInput(body), viewer);
    }
    res.status(201).json({ item: itemDbToDomain(item, viewer) });
  } catch (err) {
    next(err);
  }
}

/** PUT /items/:id/relations (GM): the members of a family or group (body: ItemRelationsInput). */
async function setItemRelations(req: Request, res: Response, next: NextFunction) {
  try {
    const viewer = await viewerOf(req);
    const id = readItemId(req);
    const input = validateItemRelationsInput(req.body);
    if (!input.ok) throw new ValidationError(input.error);
    const item = await itemService.setItemRelations(id, input.value.memberIds, viewer);
    res.status(200).json({ item: itemDbToDomain(item, viewer) });
  } catch (err) {
    next(err);
  }
}

async function setItemVisibility(req: Request, res: Response, next: NextFunction) {
  try {
    const viewer = await viewerOf(req);
    const id = readItemId(req);
    const change = validateVisibilityInput(req.body);
    if (!change.ok) throw new ValidationError(change.error);
    const item = await itemService.setItemVisibility(id, change.value, viewer);
    res.status(200).json({ item: itemDbToDomain(item, viewer) });
  } catch (err) {
    next(err);
  }
}

async function setItemCampaigns(req: Request, res: Response, next: NextFunction) {
  try {
    const viewer = await viewerOf(req);
    const id = readItemId(req);
    const change = validateCampaignsInput(req.body);
    if (!change.ok) throw new ValidationError(change.error);
    const item = await itemService.setItemCampaigns(id, change.value, viewer);
    const result: ItemCampaignsResult = { item: item ? itemDbToDomain(item, viewer) : null };
    res.status(200).json(result);
  } catch (err) {
    next(err);
  }
}

async function deleteItem(req: Request, res: Response, next: NextFunction) {
  try {
    const viewer = await viewerOf(req);
    await itemService.deleteItem(readItemId(req), viewer);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
}

export default {
  listItems,
  getItemById,
  getItemUsage,
  getItemMembers,
  resolveItems,
  createItem,
  updateItem,
  getOfficialItem,
  resetItem,
  duplicateItem,
  setItemRelations,
  setItemVisibility,
  setItemCampaigns,
  deleteItem,
};
