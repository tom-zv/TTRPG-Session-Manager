import type { NextFunction, Request, Response } from "express";
import aiLockService from "./lock/aiLockService.js";
import { aiCaller } from "./requireAi.js";

/** Files a CLI reads by itself as standing orders, in any folder. Lower case, as some disks ignore it. */
const INSTRUCTION_FILES = new Set(["agents.md", "agents.override.md", "claude.md", "claude.local.md", "gemini.md"]);

/** Where the Obsidian plugin keeps its prompts and profiles. */
const INSTRUCTION_FOLDER = "agent client/";

function isInstruction(path: string): boolean {
  const lower = path.toLowerCase();
  return INSTRUCTION_FILES.has(lower.slice(lower.lastIndexOf("/") + 1)) || lower.startsWith(INSTRUCTION_FOLDER);
}

/**
 * Notes that tell agents what to do change only with the AI unlocked. Otherwise somebody with a stolen
 * sign-in could leave an order there for the GM's next chat. `paths` are all files the request writes,
 * moves or removes, by their old and their new path.
 */
export async function assertMayChangeNotes(req: Request, paths: readonly string[]): Promise<void> {
  if (paths.some(isInstruction)) await aiLockService.assertMayInstruct(aiCaller(req));
}

/** Stands before a request that writes the one note it names as `path`. A malformed one is left to its own checks. */
export async function guardInstructionNote(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const body: unknown = req.body;
    const inBody: unknown = typeof body === "object" && body !== null && "path" in body ? body.path : undefined;
    await assertMayChangeNotes(req, [req.query.path, inBody].filter(path => typeof path === "string"));
    next();
  } catch (err) {
    next(err);
  }
}
