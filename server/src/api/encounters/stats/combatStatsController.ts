import type { Request, Response, NextFunction } from "express";
import type { CombatEventRecord, CombatEventSource, EncounterCombatStats, UpdateCombatEventRequest } from "shared/DTO/combatStats.js";
import { isSupportedSystem, type SystemType } from "shared/domain/encounters/coreEncounter.js";
import type { AuthRequest } from "src/middleware/userAuth.js";
import { parseId } from "src/api/requestParams.js";
import { ValidationError } from "src/api/HttpErrors.js";
import combatStatsService from "./combatStatsService.js";

function readSystem(req: Request): SystemType {
  const { system } = req.params as { system?: string };
  if (!isSupportedSystem(system)) throw new ValidationError("Unsupported system.");
  return system;
}

/** Instance IDs start at 0 within an encounter. */
function readInstanceId(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new ValidationError("Invalid source instance ID");
  }
  return value;
}

function readSource(value: unknown): CombatEventSource {
  if (!value || typeof value !== "object") throw new ValidationError("Invalid source");
  const { kind, instanceId, groupId } = value as Record<string, unknown>;
  switch (kind) {
    case "combatant":
      return { kind, instanceId: readInstanceId(instanceId) };
    case "group":
      if (typeof groupId !== "number" || !Number.isSafeInteger(groupId) || groupId < 0) throw new ValidationError("Invalid source group ID");
      return { kind, groupId };
    case "environment":
    case "unknown":
      return { kind };
    default:
      throw new ValidationError("Source kind must be combatant, group, environment or unknown");
  }
}

/** Body: `{ source?: CombatEventSource; isVoided?: boolean }` with at least one field. */
function readPatch(body: unknown): UpdateCombatEventRequest {
  if (!body || typeof body !== "object") throw new ValidationError("Request body is required");
  const { source, isVoided } = body as Record<string, unknown>;
  if (isVoided !== undefined && typeof isVoided !== "boolean") throw new ValidationError("isVoided must be a boolean");
  if (source !== undefined) {
    return isVoided === undefined ? { source: readSource(source) } : { source: readSource(source), isVoided };
  }
  if (isVoided === undefined) throw new ValidationError("Provide a source or isVoided");
  return { isVoided };
}

async function getEncounterStats(req: Request, res: Response, next: NextFunction) {
  try {
    const user = (req as AuthRequest).userSession!.userDb;
    const body: EncounterCombatStats = await combatStatsService.getEncounterStats(
      user,
      readSystem(req),
      parseId(req.params.encounterId, "encounter ID"),
    );
    res.json(body);
  } catch (error) { next(error); }
}

async function updateCombatEvent(req: Request, res: Response, next: NextFunction) {
  try {
    const user = (req as AuthRequest).userSession!.userDb;
    const system = readSystem(req);
    const encounterId = parseId(req.params.encounterId, "encounter ID");
    const eventId = parseId(req.params.eventId, "combat event ID");
    const body: CombatEventRecord = await combatStatsService.updateCombatEvent(user, system, encounterId, eventId, readPatch(req.body));
    res.json(body);
  } catch (error) { next(error); }
}

export default {
  getEncounterStats,
  updateCombatEvent,
};
