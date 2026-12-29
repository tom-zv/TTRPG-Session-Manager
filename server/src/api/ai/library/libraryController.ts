import type { NextFunction, Request, Response } from "express";
import type { AiContextDTO, AiExpandResultDTO, AiLibraryDTO, AiStartersDTO } from "shared/DTO/ai/library.js";
import { matchProfile } from "shared/domain/ai/library.js";
import { validateNotePath } from "shared/domain/notes/vaultPath.js";
import { MAX_AI_PROMPT_LENGTH } from "shared/domain/ai/chat.js";
import { getArea } from "src/ai/areas/areas.js";
import { isProviderId } from "src/ai/providers.js";
import { ValidationError } from "src/api/HttpErrors.js";
import { read, readActiveNote, readWishes } from "../chats/aiChatController.js";
import { fillPrompt, findTypedPrompt, previewContext } from "../chats/messageSetup.js";
import { readLibrary, readNoteProfile } from "./libraryService.js";
import { addStarterNotes } from "./starterService.js";

async function getLibrary(req: Request, res: Response<AiLibraryDTO>, next: NextFunction) {
  try {
    const { note } = req.query;
    if (note !== undefined && (typeof note !== "string" || validateNotePath(note))) throw new ValidationError("note must be the path of a note");
    const { prompts, profiles } = await readLibrary();
    const matched = note === undefined ? null : matchProfile(profiles, { notePath: note, noteProfile: await readNoteProfile(note) });
    res.json({
      prompts: prompts.map(({ template: _template, ...prompt }) => prompt),
      profiles: profiles.map(({ name, path, model, agent, readOnly, problems }) => ({ name, path, model, agent, readOnly, problems })),
      matched: matched?.path ?? null,
    });
  } catch (err) { next(err); }
}

async function getContext(req: Request, res: Response<AiContextDTO>, next: NextFunction) {
  try {
    const providerId = read(req.body, "providerId");
    const fixed = read(req.body, "fixed");
    const command = read(req.body, "command");
    if (typeof providerId !== "string" || !isProviderId(providerId)) throw new ValidationError("Unknown agent");
    if (typeof fixed !== "boolean") throw new ValidationError("fixed must be true or false");
    if (command !== undefined && (typeof command !== "string" || command.length > MAX_AI_PROMPT_LENGTH || /\s/.test(command))) {
      throw new ValidationError("Invalid command");
    }
    const wishes = readWishes(req.body);
    if (wishes.beside !== undefined) getArea("notes").describeContext({ path: wishes.beside }, []);
    res.json(await previewContext({ providerId, fixed, command, ...wishes }));
  } catch (err) { next(err); }
}

async function expandPrompt(req: Request, res: Response<AiExpandResultDTO>, next: NextFunction) {
  try {
    const text = read(req.body, "text");
    const providerId = read(req.body, "providerId");
    if (typeof text !== "string" || text.length > MAX_AI_PROMPT_LENGTH) throw new ValidationError("text must be a message");
    if (typeof providerId !== "string" || !isProviderId(providerId)) throw new ValidationError("Unknown agent");
    const activeNote = readActiveNote(read(req.body, "activeNote"));
    // Checks the path, as sending would.
    getArea("notes").describeContext(activeNote, []);
    const typed = await findTypedPrompt((await readLibrary()).prompts, providerId, text);
    if (!typed) return void res.json({ prompt: null });
    const { prompt, input } = typed;
    const filled = fillPrompt(prompt, input, activeNote);
    res.json({ prompt: { name: prompt.name, path: prompt.path, readOnly: prompt.readOnly === true, ...(prompt.autoSend === false && { text: filled }) } });
  } catch (err) { next(err); }
}

async function addStarters(_req: Request, res: Response<AiStartersDTO>, next: NextFunction) {
  try {
    res.status(201).json(await addStarterNotes());
  } catch (err) { next(err); }
}

export default { getLibrary, getContext, expandPrompt, addStarters };
