import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import type { EffectChoice, EffectSourceKind } from "shared/DTO/effects/library.js";
import type { EffectPreset } from "shared/DTO/effects/types.js";
import type { CompendiumViewer } from "../compendiumScope.js";

export interface EffectViewer extends CompendiumViewer {
  userId: number;
}

/** Verified by the installer. Nested candidates bind to their owning catalog record. */
export interface SourceBinding {
  candidateId: string;
  disambiguator?: string;
  kind: EffectSourceKind;
  id: number;
}

const sourceTables = { spell: "spells", entity: "entities", item: "items", option: "pc_catalog_options" } as const;

/** Import keys survive local renames. A homebrew namesake or deleted row cannot take over a link. */
export async function findCatalogSource(db: PoolConnection, kind: EffectSourceKind, importKey: string) {
  const [rows] = await db.execute<RowDataPacket[]>(
    `SELECT id, import_key${kind === "option" ? ", edition" : ""} FROM dnd5e.${sourceTables[kind]}
     WHERE import_key = ? AND deleted_at IS NULL FOR SHARE`,
    [importKey],
  );
  if (!rows.length) return null;
  const [row] = rows;
  if (rows.length !== 1 || row.import_key !== importKey || (kind === "option" && row.edition !== "2024")) {
    throw new Error(`Ambiguous or incompatible ${kind} source: ${importKey}`);
  }
  return row.id as number;
}

type EffectMetadata = Record<string, unknown> & { sourceBindings?: SourceBinding[] };

export interface EffectRow extends RowDataPacket {
  id: number;
  revision: number;
  owner_id: number | null;
  owner_name: string | null;
  owner_is_gm: number | null;
  derived_from_id: number | null;
  preset: EffectPreset;
  official: EffectPreset | null;
  import_revision: string | null;
  metadata: EffectMetadata;
  locally_edited: number;
  availability: "all" | "listed";
  is_hidden: number;
  campaign_hidden: number | null;
  campaign_ids: number[] | null;
  /** Characters of the campaign's party that a GM gave the effect. */
  character_ids: number[] | null;
}

/** Homebrew a GM shared with the campaign it was read for. */
export const isShared = (row: EffectRow) => row.owner_id !== null && row.campaign_hidden === 0;

export async function hasCampaignAccess(db: PoolConnection, viewer: EffectViewer, lock: boolean) {
  const [rows] = await db.execute<RowDataPacket[]>(
    `SELECT c.id FROM core.campaigns c
     LEFT JOIN core.campaign_members m ON m.campaign_id = c.id AND m.user_id = ?
     WHERE c.id = ? AND c.archived_at IS NULL AND (? OR m.user_id IS NOT NULL)
     ${lock ? "FOR SHARE" : ""}`,
    [viewer.userId, viewer.campaignId, viewer.isGm],
  );
  return rows.length > 0;
}

/**
 * What the viewer may read. A GM reads all homebrew. A player reads their own, also without a campaign,
 * what a GM shared with the campaign, and what a GM gave a character they run in its party.
 */
export async function fetchEffects(db: PoolConnection, viewer: EffectViewer, ids?: number | readonly number[]) {
  const only = ids === undefined ? undefined : typeof ids === "number" ? [ids] : ids;
  if (only?.length === 0) return [];
  const [rows] = await db.execute<EffectRow[]>(
    `SELECT e.*, u.username AS owner_name, u.is_gm AS owner_is_gm, ec.is_hidden AS campaign_hidden,
       (SELECT JSON_ARRAYAGG(g.entity_id) FROM dnd5e.effect_characters g
         JOIN core.campaign_party cp ON cp.entity_id = g.entity_id AND cp.campaign_id = ?
         WHERE g.effect_id = e.id) AS character_ids,
       IF(e.availability = 'listed' AND e.owner_id IS NULL,
         (SELECT JSON_ARRAYAGG(c.campaign_id) FROM dnd5e.effect_campaigns c WHERE c.effect_id = e.id),
         NULL) AS campaign_ids
     FROM dnd5e.effects e
     LEFT JOIN dnd5e.effect_campaigns ec ON ec.effect_id = e.id AND ec.campaign_id = ?
     LEFT JOIN core.users u ON u.id = e.owner_id
     WHERE e.deleted_at IS NULL AND (
       e.owner_id = ?
       OR (e.owner_id IS NOT NULL AND (? OR ec.is_hidden = 0))
       OR (e.owner_id IS NULL AND ? AND (e.availability = 'all' OR ec.effect_id IS NOT NULL)
         AND (? OR COALESCE(ec.is_hidden, e.is_hidden) = 0))
       OR EXISTS (SELECT 1 FROM dnd5e.effect_characters g
         JOIN core.campaign_party cp ON cp.entity_id = g.entity_id AND cp.campaign_id = ?
         JOIN core.user_entities ue ON ue.entity_id = g.entity_id AND ue.user_id = ?
         WHERE g.effect_id = e.id)
     ) ${only ? `AND e.id IN (${only.map(() => "?").join(", ")})` : ""} ORDER BY e.id`,
    [viewer.campaignId, viewer.campaignId, viewer.userId, viewer.isGm, viewer.isGm || viewer.campaignId !== null, viewer.isGm,
      viewer.campaignId, viewer.userId, ...only ?? []],
  );
  return rows;
}

export async function lockEffect(db: PoolConnection, id: number) {
  await db.execute("SELECT id FROM dnd5e.effects WHERE id = ? FOR UPDATE", [id]);
}

/** The accounts that run a character. */
export async function readControllers(db: PoolConnection, entityId: number) {
  const [rows] = await db.execute<(RowDataPacket & { user_id: number })[]>(
    "SELECT user_id FROM core.user_entities WHERE entity_id = ?", [entityId]);
  return new Set(rows.map(row => row.user_id));
}

/** The player characters in a campaign's party. */
export async function readPartyCharacters(db: PoolConnection, campaignId: number) {
  const [rows] = await db.execute<(RowDataPacket & { entity_id: number })[]>(
    `SELECT cp.entity_id FROM core.campaign_party cp
     JOIN dnd5e.entities e ON e.id = cp.entity_id AND e.role = 'pc'
     WHERE cp.campaign_id = ?`, [campaignId]);
  return rows.map(row => row.entity_id);
}

/** Give the effect to `chosen` of these characters and take it from the rest. Others keep it. The caller moves the revision. */
export async function replaceCharacters(db: PoolConnection, id: number, among: number[], chosen: number[]) {
  const list = (ids: number[]) => ids.map(() => "?").join(", ");
  const dropped = among.filter(entityId => !chosen.includes(entityId));
  if (dropped.length) {
    await db.execute(`DELETE FROM dnd5e.effect_characters WHERE effect_id = ? AND entity_id IN (${list(dropped)})`, [id, ...dropped]);
  }
  if (chosen.length) {
    await db.execute(
      `INSERT INTO dnd5e.effect_characters (effect_id, entity_id) VALUES ${chosen.map(() => "(?, ?)").join(", ")}
       ON DUPLICATE KEY UPDATE entity_id = entity_id`,
      chosen.flatMap(entityId => [id, entityId]));
  }
}

export async function insertHomebrew(
  db: PoolConnection, ownerId: number, preset: EffectPreset,
  fork?: { id: number; sourceBindings: SourceBinding[] },
) {
  const [result] = await db.execute<ResultSetHeader>(
    `INSERT INTO dnd5e.effects (owner_id, preset, availability, derived_from_id, metadata)
     VALUES (?, ?, 'listed', ?, ?)`,
    [ownerId, JSON.stringify(preset), fork?.id ?? null,
      JSON.stringify(fork ? { sourceBindings: fork.sourceBindings } : {})],
  );
  return result.insertId;
}

export async function softDeleteEffect(db: PoolConnection, id: number) {
  await db.execute("UPDATE dnd5e.effects SET deleted_at = NOW(), revision = revision + 1 WHERE id = ?", [id]);
}

export async function savePreset(db: PoolConnection, id: number, preset: EffectPreset, edited: boolean) {
  await db.execute(
    "UPDATE dnd5e.effects SET preset = ?, locally_edited = ?, revision = revision + 1 WHERE id = ?",
    [JSON.stringify(preset), edited, id],
  );
}

export interface CatalogEffect {
  importKey: string;
  importRevision: string;
  preset: EffectPreset;
  metadata?: EffectMetadata;
}

/** Claim the key even on concurrent first installs. Re-import does not resurrect a deletion. */
export async function claimCatalogEffect(db: PoolConnection, entry: CatalogEffect) {
  const json = JSON.stringify(entry.preset);
  const [result] = await db.execute<ResultSetHeader>(
    `INSERT INTO dnd5e.effects (import_key, import_revision, preset, official, metadata)
     VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id)`,
    [entry.importKey, entry.importRevision, json, json, JSON.stringify(entry.metadata ?? {})],
  );
  const [rows] = await db.execute<EffectRow[]>(
    "SELECT * FROM dnd5e.effects WHERE id = ? FOR UPDATE", [result.insertId],
  );
  return rows[0];
}

/** Removes installed effects for good: those the caller did not keep, unless their key starts with one of `except`. Homemade copies stay, without a parent. */
export async function removeCatalogEffects(db: PoolConnection, kept: readonly number[], except: readonly string[]) {
  const [result] = await db.query<ResultSetHeader>(
    `DELETE FROM dnd5e.effects WHERE import_key LIKE 'core/%'
       ${kept.length ? "AND id NOT IN (?)" : ""} ${except.map(() => "AND import_key NOT LIKE CONCAT(?, '%')").join(" ")}`,
    [...(kept.length ? [kept] : []), ...except],
  );
  return result.affectedRows;
}

export async function refreshCatalogEffect(db: PoolConnection, id: number, entry: CatalogEffect) {
  const json = JSON.stringify(entry.preset);
  await db.execute(
    `UPDATE dnd5e.effects SET official = ?, import_revision = ?, metadata = ?,
       preset = IF(locally_edited, preset, CAST(? AS JSON)), revision = revision + 1
     WHERE id = ?`,
    [json, entry.importRevision, JSON.stringify(entry.metadata), json, id],
  );
}

/** The caller moves the revision. */
export async function setCampaignFlag(db: PoolConnection, id: number, campaignId: number, hidden: boolean | null) {
  if (hidden === null) {
    await db.execute("DELETE FROM dnd5e.effect_campaigns WHERE effect_id = ? AND campaign_id = ?", [id, campaignId]);
  } else {
    await db.execute(
      `INSERT INTO dnd5e.effect_campaigns (effect_id, campaign_id, is_hidden)
       VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE is_hidden = ?`,
      [id, campaignId, hidden, hidden],
    );
  }
}

export async function advanceRevision(db: PoolConnection, id: number) {
  await db.execute("UPDATE dnd5e.effects SET revision = revision + 1 WHERE id = ?", [id]);
}

export async function setLibraryHidden(db: PoolConnection, id: number, hidden: boolean) {
  await db.execute("UPDATE dnd5e.effects SET is_hidden = ?, revision = revision + 1 WHERE id = ?", [hidden, id]);
}

export async function replaceCampaigns(db: PoolConnection, row: EffectRow, campaignIds: number[] | null) {
  if (campaignIds !== null) {
    const params = campaignIds.map(() => "?").join(", ");
    await db.execute(
      `DELETE FROM dnd5e.effect_campaigns WHERE effect_id = ? AND campaign_id NOT IN (${params})`,
      [row.id, ...campaignIds],
    );
    // Keep existing flags when switching from every campaign to a list.
    await db.execute(
      `INSERT INTO dnd5e.effect_campaigns (effect_id, campaign_id, is_hidden)
       SELECT ?, id, ? FROM core.campaigns WHERE id IN (${params})
       ON DUPLICATE KEY UPDATE is_hidden = is_hidden`,
      [row.id, row.is_hidden, ...campaignIds],
    );
  }
  await db.execute("UPDATE dnd5e.effects SET availability = ?, revision = revision + 1 WHERE id = ?",
    [campaignIds === null ? "all" : "listed", row.id]);
}

export interface ChoiceKey {
  userId: number;
  campaignId: number;
  entityId: number;
  effectId: number;
}

const choiceWhere = "user_id = ? AND campaign_id = ? AND entity_id = ? AND effect_id = ?";
const choiceValues = (key: ChoiceKey) => [key.userId, key.campaignId, key.entityId, key.effectId];

export async function readActorChoices(db: PoolConnection, { userId, campaignId, entityId }: Omit<ChoiceKey, "effectId">) {
  const [rows] = await db.execute<(RowDataPacket & { effect_id: number; settings: EffectChoice })[]>(
    "SELECT effect_id, settings FROM dnd5e.effect_choices WHERE user_id = ? AND campaign_id = ? AND entity_id = ?",
    [userId, campaignId, entityId],
  );
  return new Map(rows.map(row => [row.effect_id, row.settings]));
}

export async function readChoice(db: PoolConnection, key: ChoiceKey): Promise<EffectChoice | null> {
  const [rows] = await db.execute<RowDataPacket[]>(
    `SELECT settings FROM dnd5e.effect_choices WHERE ${choiceWhere}`, choiceValues(key),
  );
  return rows[0]?.settings as EffectChoice | undefined ?? null;
}

export async function writeChoice(db: PoolConnection, key: ChoiceKey, settings: EffectChoice | null) {
  if (settings === null) {
    await db.execute(`DELETE FROM dnd5e.effect_choices WHERE ${choiceWhere}`, choiceValues(key));
  } else {
    const json = JSON.stringify(settings);
    await db.execute(
      `INSERT INTO dnd5e.effect_choices (user_id, campaign_id, entity_id, effect_id, settings)
       VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE settings = ?`,
      [...choiceValues(key), json, json],
    );
  }
}
