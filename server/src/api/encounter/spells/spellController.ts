import { Request, Response, NextFunction } from "express";
import spellService from "./spellService.js";
import { ValidationError } from "../../HttpErrors.js";
import type { AuthRequest } from "src/middleware/userAuth.js";
import {
  isCompendiumId, validateCampaignsInput, validatePlacement, validateVisibilityInput, type CompendiumPlacement,
} from "shared/domain/compendiumScope.js";
import {
  SPELL_ORIGINS, validateSpellDuplicate, validateSpellInput, validateSpellLists,
  type SpellCampaignsResult, type SpellInput, type SpellListQuery, type SpellOrigin, type SpellWriteResult,
} from "shared/domain/dnd5e/spell.js";
import {
  spellDbToDomain,
  spellDbToSummary,
} from "src/utils/format-transformers/encounter-transformers/dnd5e/spell-transformer.js";
import type { SpellWithTags } from "./spellModel.js";
import type { SpellViewer } from "./types.js";

async function viewerOf(req: Request): Promise<SpellViewer> {
  const user = (req as AuthRequest).userSession!.userDb;
  const raw = req.query.campaignId;
  if (raw === undefined) return spellService.viewerFor(user, null);
  const id = typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!isCompendiumId(id)) throw new ValidationError("campaignId must be a campaign ID.");
  return spellService.viewerFor(user, id);
}

function readSpellId(req: Request): number {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw new ValidationError("Spell ID must be a positive integer");
  return id;
}

function readListQuery({ origin, source, listOptionId }: Request["query"]): SpellListQuery {
  const query: SpellListQuery = {};
  if (origin !== undefined) {
    if (!(SPELL_ORIGINS as readonly unknown[]).includes(origin)) throw new ValidationError(`origin must be one of: ${SPELL_ORIGINS.join(", ")}.`);
    query.origin = origin as SpellOrigin;
  }
  if (source !== undefined) {
    if (typeof source !== "string" || !source.trim()) throw new ValidationError("source must be a source code.");
    query.source = source.trim();
  }
  if (listOptionId !== undefined) {
    const id = typeof listOptionId === "string" && /^\d+$/.test(listOptionId) ? Number(listOptionId) : NaN;
    if (!isCompendiumId(id)) throw new ValidationError("listOptionId must be a PC option ID.");
    query.listOptionId = id;
  }
  return query;
}

async function getAllSpells(req: Request, res: Response, next: NextFunction) {
  try {
    const viewer = await viewerOf(req);
    const spells = await spellService.getAllSpells(viewer, readListQuery(req.query));
    res.status(200).json({ spells: spells.map(({ spell, tags }) => spellDbToSummary(spell, tags, viewer)) });
  } catch (err) {
    next(err);
  }
}

async function getSpellById(req: Request, res: Response, next: NextFunction) {
  try {
    const viewer = await viewerOf(req);
    const { spell, tags } = await spellService.getSpellById(readSpellId(req), viewer);
    res.status(200).json({ spell: spellDbToDomain(spell, tags, viewer) });
  } catch (err) {
    next(err);
  }
}

async function getSpellUsage(req: Request, res: Response, next: NextFunction) {
  try {
    const scope = req.query.scope ?? "campaign";
    if (scope !== "campaign" && scope !== "affected") {
      throw new ValidationError("Usage scope must be campaign or affected.");
    }
    const viewer = await viewerOf(req);
    res.status(200).json(await spellService.getSpellUsage(readSpellId(req), viewer, scope));
  } catch (err) {
    next(err);
  }
}

async function readSpellInput(req: Request): Promise<SpellInput> {
  const validated = validateSpellInput(req.body, await spellService.getSchools());
  if (!validated.ok) throw new ValidationError("Invalid spell data.", validated.issues);
  return validated.value;
}

/** A SpellCreateRequest: the input and where the spell lives. */
async function readCreateRequest(req: Request): Promise<{ input: SpellInput; placement: CompendiumPlacement }> {
  const body: unknown = req.body;
  const placement = validatePlacement(typeof body === "object" && body !== null && "placement" in body ? body.placement : undefined);
  if (!placement.ok) throw new ValidationError(placement.error);
  return { input: await readSpellInput(req), placement: placement.value };
}

async function createSpell(req: Request, res: Response, next: NextFunction) {
  try {
    const viewer = await viewerOf(req);
    const { input, placement } = await readCreateRequest(req);
    const { spell, tags } = await spellService.createSpell(input, placement, viewer);
    res.status(201).json({ spell: spellDbToDomain(spell, tags, viewer) });
  } catch (err) {
    next(err);
  }
}

const writeResult = ({ spell, tags, renamed }: SpellWithTags & Pick<SpellWriteResult, "renamed">, viewer: SpellViewer): SpellWriteResult =>
  ({ spell: spellDbToDomain(spell, tags, viewer), renamed });

async function updateSpell(req: Request, res: Response, next: NextFunction) {
  try {
    const viewer = await viewerOf(req);
    const id = readSpellId(req);
    res.status(200).json(writeResult(await spellService.updateSpell(id, await readSpellInput(req), viewer), viewer));
  } catch (err) {
    next(err);
  }
}

async function getOfficial(req: Request, res: Response, next: NextFunction) {
  try {
    const viewer = await viewerOf(req);
    res.status(200).json({ spell: await spellService.getOfficial(readSpellId(req), viewer) });
  } catch (err) {
    next(err);
  }
}

async function resetSpell(req: Request, res: Response, next: NextFunction) {
  try {
    const viewer = await viewerOf(req);
    res.status(200).json(writeResult(await spellService.resetSpell(readSpellId(req), viewer), viewer));
  } catch (err) {
    next(err);
  }
}

/** POST /spells/:id/duplicate (GM): 201 with the homebrew copy. The body is a SpellDuplicateRequest. */
async function duplicateSpell(req: Request, res: Response, next: NextFunction) {
  try {
    const viewer = await viewerOf(req);
    const id = readSpellId(req);
    const body: unknown = req.body;
    let saved: SpellWithTags;
    if (typeof body === "object" && body !== null && "placement" in body) {
      const { input, placement } = await readCreateRequest(req);
      saved = await spellService.createSpell(input, placement, viewer, id);
    } else {
      const input = validateSpellDuplicate(body === undefined ? {} : body);
      if (!input.ok) throw new ValidationError("Invalid spell data.", input.issues);
      saved = await spellService.duplicateSpell(id, input.value, viewer);
    }
    const { spell, tags } = saved;
    res.status(201).json({ spell: spellDbToDomain(spell, tags, viewer) });
  } catch (err) {
    next(err);
  }
}

async function getLists(req: Request, res: Response, next: NextFunction) {
  try {
    const viewer = await viewerOf(req);
    res.status(200).json(await spellService.getLists(readSpellId(req), viewer));
  } catch (err) {
    next(err);
  }
}

async function setLists(req: Request, res: Response, next: NextFunction) {
  try {
    const viewer = await viewerOf(req);
    const lists = validateSpellLists(req.body);
    if (!lists.ok) throw new ValidationError("Invalid spell lists.", lists.issues);
    res.status(200).json(await spellService.setLists(readSpellId(req), lists.value, viewer));
  } catch (err) {
    next(err);
  }
}

async function setSpellVisibility(req: Request, res: Response, next: NextFunction) {
  try {
    const viewer = await viewerOf(req);
    const id = readSpellId(req);
    const change = validateVisibilityInput(req.body);
    if (!change.ok) throw new ValidationError(change.error);
    const { spell, tags } = await spellService.setSpellVisibility(id, change.value, viewer);
    res.status(200).json({ spell: spellDbToDomain(spell, tags, viewer) });
  } catch (err) {
    next(err);
  }
}

async function setSpellCampaigns(req: Request, res: Response, next: NextFunction) {
  try {
    const viewer = await viewerOf(req);
    const id = readSpellId(req);
    const change = validateCampaignsInput(req.body);
    if (!change.ok) throw new ValidationError(change.error);
    const saved = await spellService.setSpellCampaigns(id, change.value, viewer);
    const result: SpellCampaignsResult = { spell: saved ? spellDbToDomain(saved.spell, saved.tags, viewer) : null };
    res.status(200).json(result);
  } catch (err) {
    next(err);
  }
}

async function deleteSpell(req: Request, res: Response, next: NextFunction) {
  try {
    const viewer = await viewerOf(req);
    await spellService.deleteSpell(readSpellId(req), viewer);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
}

export default {
  getAllSpells,
  getSpellById,
  getSpellUsage,
  createSpell,
  updateSpell,
  getOfficial,
  resetSpell,
  duplicateSpell,
  getLists,
  setLists,
  setSpellVisibility,
  setSpellCampaigns,
  deleteSpell,
};
