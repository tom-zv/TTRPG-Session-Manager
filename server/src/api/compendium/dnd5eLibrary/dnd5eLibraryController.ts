import type { NextFunction, Request, Response } from "express";
import {
  SOURCE_CODE_LIMIT, TERM_CODE_LIMIT, validateLibraryCode, validateRuleResolve, validateSourceCreate, validateSourceUpdate,
  validateVocabularyKind, validateVocabularyTerm,
} from "shared/DTO/dnd5eLibrary/validation.js";
import type { WriteValidation } from "shared/domain/writeValidation.js";
import { ValidationError } from "src/api/HttpErrors.js";
import service from "./dnd5eLibraryService.js";

function checked<T>(result: WriteValidation<T>): T {
  if (!result.ok) throw new ValidationError("Invalid library input.", result.issues);
  return result.value;
}

function termKey(req: Request) {
  return {
    kind: checked(validateVocabularyKind(req.params.kind)),
    code: checked(validateLibraryCode(req.params.code, TERM_CODE_LIMIT)),
  };
}

async function listSources(_req: Request, res: Response, next: NextFunction) {
  try {
    res.json({ sources: await service.listSources() });
  } catch (error) { next(error); }
}

async function createSource(req: Request, res: Response, next: NextFunction) {
  try {
    const source = await service.createSource(checked(validateSourceCreate(req.body)));
    res.status(201).json({ source });
  } catch (error) { next(error); }
}

async function updateSource(req: Request, res: Response, next: NextFunction) {
  try {
    const code = checked(validateLibraryCode(req.params.code, SOURCE_CODE_LIMIT));
    const source = await service.updateSource(code, checked(validateSourceUpdate(req.body)));
    res.json({ source });
  } catch (error) { next(error); }
}

async function deleteSource(req: Request, res: Response, next: NextFunction) {
  try {
    const code = checked(validateLibraryCode(req.params.code, SOURCE_CODE_LIMIT));
    await service.deleteSource(code);
    res.status(204).end();
  } catch (error) { next(error); }
}

async function listTerms(_req: Request, res: Response, next: NextFunction) {
  try {
    res.json({ terms: await service.listTerms() });
  } catch (error) { next(error); }
}

async function createTerm(req: Request, res: Response, next: NextFunction) {
  try {
    const { kind, code } = termKey(req);
    const input = checked(validateVocabularyTerm(req.body));
    if (input.code !== undefined && input.code !== code) {
      throw new ValidationError("The term code must match the URL on creation.");
    }
    const term = await service.createTerm(kind, code, input);
    res.status(201).json({ term });
  } catch (error) { next(error); }
}

async function updateTerm(req: Request, res: Response, next: NextFunction) {
  try {
    const { kind, code } = termKey(req);
    const term = await service.updateTerm(kind, code, checked(validateVocabularyTerm(req.body)));
    res.json({ term });
  } catch (error) { next(error); }
}

async function deleteTerm(req: Request, res: Response, next: NextFunction) {
  try {
    const { kind, code } = termKey(req);
    await service.deleteTerm(kind, code);
    res.status(204).end();
  } catch (error) { next(error); }
}

async function resolveRules(req: Request, res: Response, next: NextFunction) {
  try {
    res.json(await service.resolveRules(checked(validateRuleResolve(req.body)).refs));
  } catch (error) { next(error); }
}

export default { resolveRules, listSources, createSource, updateSource, deleteSource, listTerms, createTerm, updateTerm, deleteTerm };
