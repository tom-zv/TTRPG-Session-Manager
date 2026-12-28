import type { RequestHandler } from "express";
import { PACK_ROLES, type CreateAudioPack } from "shared/audio/packs.js";
import { ValidationError } from "src/api/HttpErrors.js";
import { parseId } from "src/api/requestParams.js";
import { isId } from "../macros/macroWrite.js";
import packService from "./packService.js";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function collectionId(value: unknown): number {
  if (!isId(value) || value > 2_147_483_647) throw new ValidationError("Invalid collection ID");
  return value;
}

function parsePack(body: unknown): CreateAudioPack {
  if (!isRecord(body) || Object.keys(body).length !== 2) throw new ValidationError("Invalid sound pack");
  const { name, collectionIds } = body;
  if (typeof name !== "string" || !name || [...name].length > 128) {
    throw new ValidationError("Pack name must have 1 to 128 characters");
  }
  if (!isRecord(collectionIds) || Object.keys(collectionIds).length !== PACK_ROLES.length) {
    throw new ValidationError("Choose one playlist, ambience collection and soundboard");
  }
  const ids = {
    playlist: collectionId(collectionIds.playlist),
    ambience: collectionId(collectionIds.ambience),
    sfx: collectionId(collectionIds.sfx),
  };
  if (new Set(Object.values(ids)).size !== PACK_ROLES.length) {
    throw new ValidationError("Choose three different collections");
  }
  return { name, collectionIds: ids };
}

const listPacks: RequestHandler = async (_req, res, next) => {
  try {
    res.json(await packService.listPacks());
  } catch (error) {
    next(error);
  }
};

const getPack: RequestHandler = async (req, res, next) => {
  try {
    res.json(await packService.getPack(parseId(req.params.id, "pack ID")));
  } catch (error) {
    next(error);
  }
};

const createPack: RequestHandler = async (req, res, next) => {
  try {
    res.status(201).json(await packService.createPack(parsePack(req.body)));
  } catch (error) {
    next(error);
  }
};

const deletePack: RequestHandler = async (req, res, next) => {
  try {
    await packService.deletePack(parseId(req.params.id, "pack ID"));
    res.sendStatus(204);
  } catch (error) {
    next(error);
  }
};

export default { listPacks, getPack, createPack, deletePack };
