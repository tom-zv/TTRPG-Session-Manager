import type { AiModelChoice, AiModelInfo, AiModelOption, AiModelRef, AiOptionValue } from "shared/domain/ai/chat.js";
import { resolveAiChoice, resolveAiFavorites, resolveAiProvider, type UserPreferences } from "shared/domain/users/preferences.js";
import { AgentError, type AgentRuntime, type AgentSettings } from "src/ai/runtime/agentRuntime.js";
import userModel from "src/api/users/userModel.js";

const read = async (userId: number): Promise<UserPreferences> => userModel.getPreferences(userId);

export const readFavorites = async (userId: number): Promise<AiModelRef[]> => resolveAiFavorites(await read(userId));

export const readLastChoice = async (userId: number, providerId: string): Promise<AiModelChoice | null> =>
  resolveAiChoice(await read(userId), providerId);

export const readLastProvider = async (userId: number): Promise<string | null> => resolveAiProvider(await read(userId));

export async function writeLastProvider(userId: number, providerId: string): Promise<void> {
  await userModel.patchPreferences(userId, { ai: { provider: providerId } });
}

export async function writeFavorites(userId: number, favorites: AiModelRef[]): Promise<void> {
  await userModel.patchPreferences(userId, { ai: { favorites } });
}

export async function writeLastChoice(userId: number, providerId: string, choice: AiModelChoice): Promise<void> {
  const { ai } = await read(userId);
  await userModel.patchPreferences(userId, { ai: { choices: { ...ai?.choices, [providerId]: choice } } });
}

const offers = (option: AiModelOption, value: AiOptionValue): boolean =>
  (option.kind === "switch" ? typeof value === "boolean" : option.choices.some(({ id }) => id === value));

export interface AppliedChoice {
  /** What answers now; null when nothing was chosen. */
  choice: AiModelChoice | null;
  model: AiModelInfo | null;
  /** The names of what the agent did not take. */
  refused: string[];
}

/** The last setting of each session. After a stop it can still be under way. */
const setting = new Map<string, Promise<unknown>>();

/**
 * Sets the session to the choice and to the mode of this message, after what an earlier turn still sets in
 * it: before that its settings are not known. Fails when a read-only message cannot be made one.
 */
export async function applyChoice(
  runtime: AgentRuntime, sessionId: string, choice: AiModelChoice | null, isStopped: () => boolean, isReadOnly = false,
): Promise<AppliedChoice> {
  const mine = (setting.get(sessionId) ?? Promise.resolve()).then(async () => {
    const applied = await setChoice(runtime, sessionId, choice, isStopped);
    // Last, as another model can bring its own.
    if (!isStopped()) await runtime.setMode(sessionId, isReadOnly);
    return applied;
  });
  const settled = mine.catch(() => {});
  setting.set(sessionId, settled);
  void settled.then(() => { if (setting.get(sessionId) === settled) setting.delete(sessionId); });
  return mine;
}

/**
 * Sets the session to the choice, only where it differs: a resumed session can have lost it. The model
 * goes first, as the other options are those of the model. What the model does not offer is left out.
 * After a stop nothing more is set, so that it cannot come between the next choice.
 */
async function setChoice(runtime: AgentRuntime, sessionId: string, choice: AiModelChoice | null, isStopped: () => boolean): Promise<AppliedChoice> {
  let settings = runtime.settings(sessionId);
  if (!choice || !settings) return { choice, model: null, refused: [] };
  const refused: string[] = [];
  let model: AiModelInfo | null = null;
  const set = async (id: string, value: AiOptionValue, name: string) => {
    if (isStopped()) return;
    try {
      model = await runtime.setOption(sessionId, id, value) ?? model;
    } catch (error) {
      if (!(error instanceof AgentError && error.failure === "refused")) throw error;
      refused.push(name);
    }
    settings = runtime.settings(sessionId) as AgentSettings;
  };

  if (settings.modelOptionId && settings.modelId !== choice.modelId) {
    const wanted = settings.models.find(({ id }) => id === choice.modelId);
    if (wanted) await set(settings.modelOptionId, wanted.id, wanted.name);
    else refused.push(choice.modelId);
  }
  for (const [id, value] of Object.entries(choice.options)) {
    const option = settings.options.find(candidate => candidate.id === id);
    if (option && offers(option, value) && settings.values[id] !== value) await set(id, value, option.label);
  }

  const { modelId, options, values } = settings;
  return {
    choice: modelId === null ? choice : {
      modelId,
      options: Object.fromEntries(Object.keys(choice.options).filter(id => options.some(option => option.id === id)).map(id => [id, values[id]!])),
    },
    model: settings.info ?? model,
    refused,
  };
}
