import type { ResultSetHeader, RowDataPacket } from "mysql2";
import type { SqlExecutor } from "src/db.js";
import type {
  AlbumFields, DeliveryMode, GalleryAlbum, GallerySession, ImageFields, Occurrence, ReadImage, ShareImage,
} from "shared/DTO/gallery/types.js";
import { coverAsset, type StoredAsset, type publish } from "./imageStore.js";

export interface Scope { campaignId: number; userId: number; gm: boolean }
type Params = (string | number | null)[];
async function rows<T>(db: SqlExecutor, sql: string, params: Params) {
  const [result] = await db.execute<(T & RowDataPacket)[]>(sql, params);
  return result as T[];
}
async function write(db: SqlExecutor, sql: string, params: Params) {
  const [result] = await db.execute<ResultSetHeader>(sql, params);
  return result;
}

export async function active(db: SqlExecutor, scope: Scope, lock: boolean) {
  const { campaignId, gm, userId } = scope;
  const result = await rows(db, `SELECT id FROM core.campaigns WHERE id=? AND archived_at IS NULL
    ${gm ? "" : "AND EXISTS (SELECT 1 FROM core.campaign_members WHERE campaign_id=? AND user_id=?)"}
    ${lock ? "FOR UPDATE" : ""}`, gm ? [campaignId] : [campaignId, campaignId, userId]);
  return result.length > 0;
}

export async function members(db: SqlExecutor, campaignId: number) {
  const result = await rows<{ id: number }>(db,
    "SELECT user_id AS id FROM core.campaign_members WHERE campaign_id=? ORDER BY user_id FOR UPDATE", [campaignId]);
  return result.map(row => row.id);
}

// All player reads, including event detail and bytes, use this predicate on the *share*.
function visible(user: "?" | "m.user_id") {
  return `s.generation=i.generation AND (s.audience='party' OR EXISTS (
    SELECT 1 FROM core.gallery_share_recipients r
    WHERE r.campaign_id=s.campaign_id AND r.share_id=s.id AND r.user_id=${user}))`;
}
const joinImage = "JOIN core.gallery_images i ON i.campaign_id=s.campaign_id AND i.id=s.image_id";

export async function summary(db: SqlExecutor, scope: Scope) {
  const { campaignId, userId, gm } = scope;
  const [result] = await rows<{ unread: number; latestShareId: number }>(db, `SELECT
    (SELECT COUNT(*) FROM core.gallery_unread WHERE campaign_id=? AND user_id=?) AS unread,
    IFNULL(MAX(s.id),0) AS latestShareId FROM core.gallery_shares s ${joinImage}
    WHERE s.campaign_id=? ${gm ? "" : "AND " + visible("?")}`,
  [campaignId, userId, campaignId, ...gm ? [] : [userId]]);
  return result;
}

export interface ImageRow extends StoredAsset, ImageFields {
  id: number; revision: number; generation: number; assetId: number; width: number; height: number; unread: number;
}
export async function images(db: SqlExecutor, scope: Scope, id?: number) {
  const { campaignId, gm, userId } = scope;
  return rows<ImageRow>(db, `SELECT i.id, i.revision, i.generation, i.asset_id AS assetId,
    i.album_id AS albumId, i.title, i.tags, a.width, a.height, a.storage_key AS \`key\`, a.digest,
    u.share_id IS NOT NULL AS unread FROM core.gallery_images i
    JOIN core.gallery_assets a ON a.id=i.asset_id AND a.campaign_id=i.campaign_id
    LEFT JOIN core.gallery_unread u ON u.campaign_id=i.campaign_id AND u.user_id=? AND u.image_id=i.id
    WHERE i.campaign_id=? ${id ? "AND i.id=?" : ""}
    ${gm ? "" : `AND EXISTS (SELECT 1 FROM core.gallery_shares s
      WHERE s.image_id=i.id AND s.campaign_id=i.campaign_id AND ${visible("?")})`}
    ORDER BY i.id DESC`, [userId, campaignId, ...id ? [id] : [], ...gm ? [] : [userId]]);
}

export interface ShareRow extends Occurrence {
  imageId: number; currentGrant: number; audience: "private" | "party"; mode: DeliveryMode; recipients: number[] | null;
}
export function shares(db: SqlExecutor, scope: Scope, imageId?: number, shareId?: number) {
  const { campaignId, gm, userId } = scope;
  return rows<ShareRow>(db, `SELECT s.id, s.image_id AS imageId, s.shared_at AS sharedAt,
    DATE_FORMAT(s.local_day, '%Y-%m-%d') AS day, s.session_id AS sessionId, s.mode, s.audience,
    s.generation=i.generation AS currentGrant,
    ${gm ? "(SELECT JSON_ARRAYAGG(user_id) FROM core.gallery_share_recipients WHERE share_id=s.id)" : "NULL"} AS recipients
    FROM core.gallery_shares s ${joinImage} WHERE s.campaign_id=?
    ${gm ? "" : "AND " + visible("?")} ${imageId ? "AND s.image_id=?" : ""} ${shareId ? "AND s.id=?" : ""}
    ORDER BY s.id DESC`, [campaignId, ...gm ? [] : [userId], ...imageId ? [imageId] : [], ...shareId ? [shareId] : []]);
}

export async function affected(db: SqlExecutor, campaignId: number, column: "s.id" | "i.id" | "i.album_id" | "s.session_id", ids: number[]) {
  if (!ids.length) return [];
  const result = await rows<{ id: number }>(db, `SELECT DISTINCT m.user_id AS id FROM core.gallery_shares s
    ${joinImage} JOIN core.campaign_members m ON m.campaign_id=i.campaign_id
    WHERE s.campaign_id=? AND ${visible("m.user_id")} AND ${column} IN (${ids.map(() => "?")})`, [campaignId, ...ids]);
  return result.map(row => row.id);
}

export function albums(db: SqlExecutor, campaignId: number) {
  return rows<Required<GalleryAlbum>>(db, "SELECT id, parent_id AS parentId, name, revision FROM core.gallery_albums WHERE campaign_id=? ORDER BY name", [campaignId]);
}
export function sessions(db: SqlExecutor, campaignId: number) {
  return rows<Required<GallerySession>>(db, "SELECT id, name, revision FROM core.gallery_sessions WHERE campaign_id=? ORDER BY name", [campaignId]);
}

export async function canonical(db: SqlExecutor, campaignId: number, digest: string) {
  return (await rows<{ imageId: number; revision: number }>(db, `SELECT i.id AS imageId, i.revision
    FROM core.gallery_assets a JOIN core.gallery_images i ON a.campaign_id=i.campaign_id AND a.id=i.asset_id
    WHERE a.campaign_id=? AND a.digest=? AND i.canonical_slot=1`, [campaignId, digest]))[0];
}

export async function insertAsset(db: SqlExecutor, scope: Scope, asset: Awaited<ReturnType<typeof publish>>) {
  const { campaignId, userId } = scope;
  const { insertId } = await write(db, `INSERT INTO core.gallery_assets
    (campaign_id, storage_key, digest, mime, byte_count, width, height) VALUES (?,?,?,?,?,?,?)`,
  [campaignId, asset.key, asset.digest, asset.mime, asset.byteCount, asset.width, asset.height]);
  return (await write(db, `INSERT INTO core.gallery_images (campaign_id, asset_id, gm_id, tags)
    VALUES (?,?,?,JSON_ARRAY())`, [campaignId, insertId, userId])).insertId;
}

export async function findCopy(db: SqlExecutor, scope: Scope, requestId: string) {
  return (await rows<{ imageId: number; source: number; revision: number }>(db,
    "SELECT id AS imageId, copy_source AS source, revision FROM core.gallery_images WHERE campaign_id=? AND gm_id=? AND request_id=?",
    [scope.campaignId, scope.userId, requestId]))[0];
}

export function copy(db: SqlExecutor, scope: Scope, image: ImageRow, requestId: string) {
  return write(db, `INSERT INTO core.gallery_images (campaign_id,asset_id,gm_id,tags,copy_source,request_id,canonical_slot)
    VALUES (?,?,?,JSON_ARRAY(),?,?,NULL)`, [scope.campaignId, image.assetId, scope.userId, image.id, requestId]);
}

export function edit(db: SqlExecutor, campaignId: number, id: number, fields: ImageFields) {
  return write(db, `UPDATE core.gallery_images SET title=?, album_id=?, tags=?, revision=revision+1 WHERE campaign_id=? AND id=?`,
    [fields.title, fields.albumId, JSON.stringify(fields.tags), campaignId, id]);
}

export async function hide(db: SqlExecutor, campaignId: number, id: number) {
  await write(db, "DELETE FROM core.gallery_unread WHERE campaign_id=? AND image_id=?", [campaignId, id]);
  await write(db, "UPDATE core.gallery_images SET generation=generation+1,revision=revision+1 WHERE campaign_id=? AND id=?", [campaignId, id]);
}

export async function findReceipt(db: SqlExecutor, scope: Scope, requestId: string) {
  return (await rows<{ requestDigest: string; imageId: number; shareId: number; sharedAt: number; revision: number }>(db,
    `SELECT request_digest AS requestDigest, image_id AS imageId, id AS shareId, shared_at AS sharedAt,
    image_revision AS revision FROM core.gallery_shares WHERE campaign_id=? AND gm_id=? AND request_id=?`,
  [scope.campaignId, scope.userId, requestId]))[0];
}

export async function deliver(db: SqlExecutor, scope: Scope, image: ImageRow, command: ShareImage,
  recipients: number[], requestDigest: string, sharedAt: number, day: string) {
  const { campaignId, userId } = scope;
  const { insertId: shareId } = await write(db, `INSERT INTO core.gallery_shares
    (campaign_id,image_id,generation,gm_id,request_id,request_digest,image_revision,audience,mode,shared_at,local_day)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`, [campaignId, image.id, image.generation, userId, command.requestId, requestDigest,
    image.revision + 1, command.audience, command.mode, sharedAt, day]);
  await write(db, "UPDATE core.gallery_images SET revision=revision+1 WHERE campaign_id=? AND id=?", [campaignId, image.id]);
  if (recipients.length && command.audience === "private") {
    await write(db, `INSERT INTO core.gallery_share_recipients (campaign_id,share_id,user_id)
      VALUES ${recipients.map(() => "(?,?,?)")}`, recipients.flatMap(id => [campaignId, shareId, id]));
  }
  if (recipients.length) {
    await write(db, `INSERT INTO core.gallery_unread (campaign_id,user_id,image_id,share_id)
      VALUES ${recipients.map(() => "(?,?,?,?)")} ON DUPLICATE KEY UPDATE share_id=?`,
    [...recipients.flatMap(id => [campaignId, id, image.id, shareId]), shareId]);
  }
  return shareId;
}

export function acknowledge(db: SqlExecutor, scope: Scope, reads: ReadImage[]) {
  return write(db, `DELETE FROM core.gallery_unread WHERE campaign_id=? AND user_id=?
    AND (image_id,share_id) IN (${reads.map(() => "(?,?)")})`,
  [scope.campaignId, scope.userId, ...reads.flatMap(read => [read.imageId, read.throughShareId])]);
}

export async function saveAlbum(db: SqlExecutor, campaignId: number, fields: AlbumFields, id?: number) {
  if (id) {
    await write(db, "UPDATE core.gallery_albums SET name=?,parent_id=?,revision=revision+1 WHERE campaign_id=? AND id=?",
      [fields.name, fields.parentId, campaignId, id]);
    return id;
  }
  return (await write(db, "INSERT INTO core.gallery_albums (campaign_id,name,parent_id) VALUES (?,?,?)",
    [campaignId, fields.name, fields.parentId])).insertId;
}

export async function removeAlbum(db: SqlExecutor, campaignId: number, id: number) {
  const result = await write(db, `DELETE FROM core.gallery_albums WHERE campaign_id=? AND id=?
    AND NOT EXISTS (SELECT 1 FROM core.gallery_images WHERE campaign_id=? AND album_id=?)`, [campaignId, id, campaignId, id]);
  return !!result.affectedRows;
}

export async function saveSession(db: SqlExecutor, campaignId: number, name: string, id?: number) {
  if (id) {
    await write(db, "UPDATE core.gallery_sessions SET name=?,revision=revision+1 WHERE campaign_id=? AND id=?", [name, campaignId, id]);
    return id;
  }
  return (await write(db, "INSERT INTO core.gallery_sessions (campaign_id,name) VALUES (?,?)", [campaignId, name])).insertId;
}

export function assign(db: SqlExecutor, campaignId: number, session: number | null, ids: number[]) {
  return write(db, `UPDATE core.gallery_shares SET session_id=? WHERE campaign_id=? AND id IN (${ids.map(() => "?")})`,
    [session, campaignId, ...ids]);
}

export async function assets(db: SqlExecutor) {
  const gallery = await rows<StoredAsset>(db, "SELECT storage_key AS `key`, digest FROM core.gallery_assets", []);
  const covers = await rows<{ url: string }>(db,
    "SELECT DISTINCT image_url AS url FROM audio.collections WHERE image_url LIKE '/audio/covers/%'", []);
  for (const { url } of covers) {
    const match = /^\/audio\/covers\/([0-9a-f]{64})\.webp$/.exec(url);
    if (match) gallery.push(coverAsset(match[1]));
  }
  return gallery;
}

/** A snapshot could miss an insert whose COMMIT is still in flight. A busy key is inconclusive. */
export async function storageKeyUnused(db: SqlExecutor, key: string) {
  return (await rows(db, "SELECT 1 FROM core.gallery_assets WHERE storage_key=? FOR SHARE NOWAIT", [key])).length === 0;
}
