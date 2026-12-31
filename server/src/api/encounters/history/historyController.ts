import type { ProposalCommand } from "shared/DTO/actionProposals.js";
import { isPlainObject } from "shared/domain/encounters/settings.js";
import { isSentTurn, isUseAnswers, isUseIntent } from "shared/domain/encounters/dnd5e/useAction/intent.js";
import type { Request, Response, NextFunction } from "express";
import { isSupportedSystem } from "shared/domain/encounters/coreEncounter.js";
import type { AuthRequest } from "src/middleware/userAuth.js";
import { parseId } from "src/api/requestParams.js";
import { ValidationError } from "src/api/HttpErrors.js";
import historyService from "./historyService.js";

function scope(req: Request) {
  const { system, encounterId } = req.params;
  if (!isSupportedSystem(system)) throw new ValidationError("Unsupported system.");
  return { user: (req as AuthRequest).userSession!.userDb, system, encounterId: parseId(encounterId, "encounter ID") };
}

function uuid(value: unknown): string {
  if (typeof value !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value)) {
    throw new ValidationError("Invalid history ID");
  }
  return value;
}

async function getHistory(req: Request, res: Response, next: NextFunction) {
  try {
    const { limit, runId, beforeVersion, undone, mine } = req.query;
    const size = limit === undefined ? 30 : parseId(limit, "page size");
    if (size > 100) throw new ValidationError("Page size exceeds 100");
    const cursor = runId === undefined && beforeVersion === undefined ? undefined : {
      runId: uuid(runId), beforeVersion: parseId(beforeVersion, "history version"),
    };
    if (undone !== undefined && undone !== "hide" && undone !== "show") throw new ValidationError("Invalid undone filter");
    if (mine !== undefined && mine !== "0" && mine !== "1") throw new ValidationError("Invalid submitter filter");
    res.json(await historyService.getHistory(scope(req), size, cursor, undone, mine === undefined ? undefined : mine === "1"));
  } catch (error) { next(error); }
}

async function previewGroup(req: Request, res: Response, next: NextFunction) {
  try {
    const { kind = "rewind" } = req.query;
    if (kind !== "rewind" && kind !== "redo") throw new ValidationError("Invalid correction");
    res.json(await historyService.previewGroup(scope(req), uuid(req.params.operationId), kind));
  } catch (error) { next(error); }
}

async function getAction(req: Request, res: Response, next: NextFunction) {
  try {
    res.json(await historyService.getAction(scope(req), uuid(req.params.operationId)));
  } catch (error) { next(error); }
}

async function getUseReceipt(req: Request, res: Response, next: NextFunction) {
  try {
    res.set("Cache-Control", "no-store");
    res.json(await historyService.getUseReceipt(scope(req), uuid(req.params.runId), uuid(req.params.useId)));
  } catch (error) { next(error); }
}

function proposalCommand(body: unknown): ProposalCommand {
  const invalid = () => new ValidationError("Invalid action request.");
  if (!isPlainObject(body)) throw invalid();
  const { kind, revision, controllerRevision, note, review } = body;
  const useId = uuid(body.useId);
  if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0) throw invalid();
  if (kind === "withdraw") return { kind, useId, revision };
  if (kind === "send") {
    const { intent, turn } = body;
    if (!isUseIntent(intent) || !isSentTurn(turn) || typeof controllerRevision !== "number" || !Number.isSafeInteger(controllerRevision) || controllerRevision < 0) throw invalid();
    return { kind, useId, revision, intent, controllerRevision, turn };
  }
  if (kind === "return" && typeof note === "string" && note.length <= 500 && isUseAnswers(review)) return { kind, useId, revision, note, review };
  throw invalid();
}

async function getProposals(req: Request, res: Response, next: NextFunction) {
  try {
    res.set("Cache-Control", "no-store");
    res.json(await historyService.getProposals(scope(req), uuid(req.params.runId)));
  } catch (error) { next(error); }
}

async function changeProposal(req: Request, res: Response, next: NextFunction) {
  try {
    res.set("Cache-Control", "no-store");
    res.json(await historyService.updateProposals(scope(req), uuid(req.params.runId), proposalCommand(req.body)));
  } catch (error) { next(error); }
}

export default { getProposals, changeProposal, getHistory, previewGroup, getAction, getUseReceipt };
