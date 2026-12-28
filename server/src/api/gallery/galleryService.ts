import type {
  AlbumFields, CopyImage, EditImage, ImageReceipt, LiveImage, ReadImage, SessionGroup, ShareImage, ShareReceipt,
} from "shared/DTO/gallery/types.js";
import { albumPath } from "shared/domain/gallery/gallery.js";
import { galleryCalendar } from "src/config/server-config.js";
import { corePool, isDuplicateEntryError, type SqlExecutor, withReadSnapshot, withTransaction } from "src/db.js";
import { ConflictError, NotFoundError, ValidationError } from "../HttpErrors.js";
import { galleryChanged } from "./galleryChanges.js";
import * as model from "./galleryModel.js";
import type { Scope } from "./galleryModel.js";
import { galleryDto, imageDto } from "./galleryTransformer.js";
import { digest, publish, variantBytes, type Variant } from "./imageStore.js";

function required<T>(value: T | undefined): T {
  if (!value) throw new NotFoundError("Gallery item unavailable");
  return value;
}

function checkRevision(item: { revision: number }, expected: number) {
  if (item.revision !== expected) throw new ConflictError("This item has changed. Review it and try again.");
}

async function access(db: SqlExecutor, scope: Scope, lock: boolean) {
  if (!await model.active(db, scope, lock)) throw new NotFoundError("Campaign unavailable");
}
export function read<T>(scope: Scope, task: (db: SqlExecutor) => Promise<T>) {
  return withReadSnapshot(corePool, async db => {
    await access(db, scope, false);
    return task(db);
  });
}

function change<T>(scope: Scope, task: (db: SqlExecutor) => Promise<T>) {
  return withTransaction(corePool, async db => {
    await access(db, scope, true);
    return task(db);
  }, "READ COMMITTED");
}

export function summary(scope: Scope) {
  return read(scope, db => model.summary(db, scope));
}

export function index(scope: Scope) {
  return read(scope, async db => galleryDto(await model.images(db, scope), await model.shares(db, scope),
    await model.albums(db, scope.campaignId), await model.sessions(db, scope.campaignId), scope.gm));
}

async function findImage(db: SqlExecutor, scope: Scope, id: number) {
  return required((await model.images(db, scope, id))[0]);
}

async function detail(db: SqlExecutor, scope: Scope, id: number) {
  return imageDto(await findImage(db, scope, id), await model.shares(db, scope, id), scope.gm);
}

export function image(scope: Scope, id: number) {
  return read(scope, db => detail(db, scope, id));
}

export function event(scope: Scope, shareId: number): Promise<LiveImage> {
  return read(scope, async db => {
    const item = required((await model.shares(db, scope, undefined, shareId))[0]);
    return { image: await detail(db, scope, item.imageId), shareId, mode: item.mode };
  });
}

export async function media(scope: Scope, id: number, variant: Variant) {
  return variantBytes(await read(scope, db => findImage(db, scope, id)), variant);
}

export async function acknowledge(scope: Scope, reads: ReadImage[]) {
  const result = await change(scope, async db => {
    const { affectedRows } = await model.acknowledge(db, scope, reads);
    return { summary: await model.summary(db, scope), affectedRows };
  });
  if (result.affectedRows) galleryChanged({ campaignId: scope.campaignId, players: [scope.userId], playersOnly: true });
  return result.summary;
}

export async function importImage(scope: Scope, bytes: Buffer): Promise<ImageReceipt> {
  const { campaignId } = scope;
  const hash = digest(bytes);
  const existing = await read(scope, db => model.canonical(db, campaignId, hash));
  if (existing) return { ...existing, reused: true };
  const asset = await publish(bytes);
  let result: ImageReceipt;
  try {
    result = await change(scope, async db => {
      const match = await model.canonical(db, campaignId, hash);
      if (match) return { ...match, reused: true };
      return { imageId: await model.insertAsset(db, scope, asset), revision: 1, reused: false };
    });
  } catch (error) {
    // If the commit is still pending or the database is down, retain the files for reconciliation.
    const unused = await withTransaction(corePool, db => model.storageKeyUnused(db, asset.key)).catch(() => false);
    if (unused) await asset.discard();
    throw error;
  }
  if (result.reused) await asset.discard();
  else galleryChanged({ campaignId, players: [] });
  return result;
}

export async function share(scope: Scope, command: ShareImage): Promise<ShareReceipt> {
  const { campaignId } = scope;
  const { requestId, imageId, mode, expectedRevision } = command;
  const requestDigest = digest(JSON.stringify(command));
  function replay(row: NonNullable<Awaited<ReturnType<typeof model.findReceipt>>>) {
    if (row.requestDigest !== requestDigest) throw new ConflictError("Request already used for another share");
    return { shareId: row.shareId, revision: row.revision, sharedAt: row.sharedAt, imageId, replayed: true };
  }
  const prior = await read(scope, db => model.findReceipt(db, scope, requestId));
  if (prior) return replay(prior);
  const asset = await read(scope, db => findImage(db, scope, imageId));
  await Promise.all([variantBytes(asset, "thumb"), variantBytes(asset, "display")]);
  const result = await change(scope, async db => {
    const previous = await model.findReceipt(db, scope, requestId);
    if (previous) return { receipt: replay(previous), players: [] };
    const roster = await model.members(db, campaignId);
    const players = command.audience === "party" ? roster : command.userIds;
    if (players.some(id => !roster.includes(id))) throw new ConflictError("A recipient has left the campaign");
    const current = await findImage(db, scope, imageId);
    checkRevision(current, expectedRevision);
    const sharedAt = Date.now();
    const shareId = await model.deliver(db, scope, current, command, players, requestDigest, sharedAt, galleryCalendar.format(sharedAt));
    return { players, receipt: { imageId, sharedAt, shareId, revision: current.revision + 1, replayed: false } };
  });
  if (!result.receipt.replayed) galleryChanged({
    campaignId, players: result.players, liveShareId: mode === "quiet" ? undefined : result.receipt.shareId,
  });
  return result.receipt;
}

export async function copy(scope: Scope, id: number, command: CopyImage): Promise<ImageReceipt> {
  const receipt = await change(scope, async db => {
    const previous = await model.findCopy(db, scope, command.requestId);
    if (previous) {
      if (previous.source !== id) throw new ConflictError("Request already used for another copy");
      return { imageId: previous.imageId, revision: previous.revision, reused: true };
    }
    const source = await findImage(db, scope, id);
    checkRevision(source, command.expectedRevision);
    const { insertId } = await model.copy(db, scope, source, command.requestId);
    return { imageId: insertId, revision: 1, reused: false };
  });
  if (!receipt.reused) galleryChanged({ campaignId: scope.campaignId, players: [] });
  return receipt;
}

export async function updateImage(scope: Scope, id: number, command: EditImage, hide = false) {
  const { campaignId } = scope;
  const result = await change(scope, async db => {
    const current = await findImage(db, scope, id);
    if (hide && !(await model.shares(db, scope, id)).some(row => row.currentGrant)) {
      return { revision: current.revision, players: [] };
    }
    checkRevision(current, command.expectedRevision);
    const players = await model.affected(db, campaignId, "i.id", [id]);
    if (hide) await model.hide(db, campaignId, id);
    else {
      if (command.albumId) required((await model.albums(db, campaignId)).find(item => item.id === command.albumId));
      await model.edit(db, campaignId, id, { ...current, ...command });
    }
    return { revision: current.revision + 1, players };
  });
  galleryChanged({ campaignId, players: result.players });
  return { revision: result.revision };
}

export async function album(scope: Scope, fields: Partial<AlbumFields> | null, id?: number, revision?: number) {
  const { campaignId } = scope;
  const result = await change(scope, async db => {
    const albums = await model.albums(db, campaignId);
    const previous = id ? required(albums.find(item => item.id === id)) : undefined;
    if (previous) checkRevision(previous, required(revision));
    if (!fields && id) {
      if (albums.some(item => item.parentId === id) || !await model.removeAlbum(db, campaignId, id)) {
        throw new ConflictError("Move the contents before deleting this album");
      }
      return { id, players: [] };
    }
    const parentId = fields?.parentId === undefined ? previous?.parentId ?? null : fields.parentId;
    const name = required(fields?.name ?? previous?.name);
    if (parentId) required(albums.find(item => item.id === parentId));
    if (albumPath(albums, parentId).some(item => item.id === id)) throw new ValidationError("Cannot nest an album inside itself");
    const subtree = id ? albums.filter(item => albumPath(albums, item.id).some(ancestor => ancestor.id === id)) : [];
    const players = await model.affected(db, campaignId, "i.album_id", subtree.map(item => item.id));
    try {
      return { id: await model.saveAlbum(db, campaignId, { name, parentId }, id), players };
    } catch (error) {
      if (isDuplicateEntryError(error)) throw new ConflictError("There is already an album with this name here");
      throw error;
    }
  });
  galleryChanged({ campaignId, players: result.players });
  return { id: result.id };
}

export async function renameSession(scope: Scope, id: number, name: string, revision: number) {
  const { campaignId } = scope;
  const players = await change(scope, async db => {
    checkRevision(required((await model.sessions(db, campaignId)).find(item => item.id === id)), revision);
    await model.saveSession(db, campaignId, name, id);
    return model.affected(db, campaignId, "s.session_id", [id]);
  });
  galleryChanged({ campaignId, players });
  return { id };
}

export async function group(scope: Scope, command: SessionGroup) {
  const { campaignId } = scope;
  const result = await change(scope, async db => {
    const assignments = new Map((await model.shares(db, scope)).map(item => [item.id, item.sessionId]));
    for (const item of command.assignments) {
      if (!assignments.has(item.shareId)) throw new NotFoundError("Unknown share");
      if (assignments.get(item.shareId) !== item.expectedSessionId) throw new ConflictError("Session assignment has changed");
    }
    const sessionId = "sessionId" in command ? command.sessionId : await model.saveSession(db, campaignId, command.name);
    if (sessionId) required((await model.sessions(db, campaignId)).find(item => item.id === sessionId));
    const ids = command.assignments.map(item => item.shareId);
    await model.assign(db, campaignId, sessionId, ids);
    return { sessionId, players: await model.affected(db, campaignId, "s.id", ids) };
  });
  galleryChanged({ campaignId, players: result.players });
  return { sessionId: result.sessionId };
}
