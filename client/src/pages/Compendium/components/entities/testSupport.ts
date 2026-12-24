import type { DnD5eEntityDetails, DnD5eEntitySummary } from "shared/domain/encounters/dnd5e/entity.js";
import { testUser } from "src/test/render.js";

// The creatures and GM of the Compendium screen tests. Each call returns a new object.

export const template = (templateId: number, name: string, patch: Partial<DnD5eEntityDetails> = {}): DnD5eEntityDetails => ({
  templateId,
  name,
  createdAt: "2026-01-01T00:00:00.000Z",
  role: "creature",
  ac: 12,
  hp: 20,
  speeds: { walk: 30 },
  size: "medium",
  alignment: "neutral",
  abilityScores: { str: 10, dex: 14, con: 12, int: 10, wis: 10, cha: 10 },
  source: "homebrew",
  imported: false,
  locallyEdited: false,
  ...patch,
});

export const toSummary = (entity: DnD5eEntityDetails): DnD5eEntitySummary => ({
  templateId: entity.templateId,
  name: entity.name,
  role: entity.role,
  hp: entity.hp,
  cr: entity.cr,
  creatureType: entity.creatureType,
  size: entity.size,
  featuredNpc: entity.role === "npc" && entity.settings?.compendium?.featured === true,
  source: entity.source,
  imported: entity.imported,
  locallyEdited: entity.locallyEdited,
});

/** The summary for suites whose catalog features no NPC. */
export const toUnfeaturedSummary = (entity: DnD5eEntityDetails): DnD5eEntitySummary => ({
  templateId: entity.templateId,
  name: entity.name,
  role: entity.role,
  hp: entity.hp,
  cr: entity.cr,
  creatureType: entity.creatureType,
  size: entity.size,
  featuredNpc: false,
  source: entity.source,
  imported: entity.imported,
  locallyEdited: entity.locallyEdited,
});

export const gmUser = () => testUser({ id: 1, username: "gm", isGm: true });
