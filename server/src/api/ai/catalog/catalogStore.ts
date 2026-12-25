import { isDeepStrictEqual } from "node:util";
import type { AiCommand, AiModel, AiModelOption } from "shared/domain/ai/chat.js";
import type { AgentLearned } from "src/ai/runtime/agentRuntime.js";
import { setLearner } from "src/ai/providers.js";
import { corePool } from "src/db.js";
import { readJsonObjectColumn } from "src/utils/jsonColumn.js";
import catalogModel from "./catalogModel.js";

/** The last known of a provider: what a chat without a session shows. */
export interface Catalog {
  models: AiModel[];
  commands: AiCommand[];
  takesPictures: boolean;
}

const EMPTY: Catalog = { models: [], commands: [], takesPictures: true };
/** One write after another for each provider. */
const writing = new Map<string, Promise<void>>();

export async function readCatalog(providerId: string): Promise<Catalog> {
  const stored = await catalogModel.findCatalog(corePool, providerId);
  return stored === null ? EMPTY : { ...EMPTY, ...(readJsonObjectColumn(stored) as Partial<Catalog>) };
}

/** A model keeps the default it was first told with: later it is what was chosen. */
function keepDefaults(known: readonly AiModelOption[], told: readonly AiModelOption[]): AiModelOption[] {
  return told.map(option => {
    const before = known.find(({ id }) => id === option.id);
    if (option.kind === "switch" || !before || before.kind === "switch") return option;
    return option.choices.some(({ id }) => id === before.defaultId) ? { ...option, defaultId: before.defaultId } : option;
  });
}

function merge(catalog: Catalog, { models, options, commands, takesPictures }: AgentLearned): Catalog {
  let next = catalog;
  if (models) next = { ...next, models: models.map(model => ({ ...model, options: next.models.find(({ id }) => id === model.id)?.options ?? [] })) };
  if (options) {
    next = { ...next, models: next.models.map(model => (model.id === options.modelId ? { ...model, options: keepDefaults(model.options, options.options) } : model)) };
  }
  if (commands) next = { ...next, commands };
  if (takesPictures !== undefined) next = { ...next, takesPictures };
  return next;
}

/** Keeps what a program told. Never rejects. */
export function learn(providerId: string, learned: AgentLearned): Promise<void> {
  const next = (writing.get(providerId) ?? Promise.resolve()).then(async () => {
    const catalog = await readCatalog(providerId);
    const merged = merge(catalog, learned);
    if (!isDeepStrictEqual(catalog, merged)) await catalogModel.putCatalog(corePool, providerId, JSON.stringify(merged));
  }).catch((error: unknown) => {
    console.error("What an AI agent offers could not be stored:", error instanceof Error ? error.name : "unknown error");
  });
  writing.set(providerId, next);
  return next;
}

/** Once all that was told is stored. */
export const settled = (providerId: string): Promise<void> => writing.get(providerId) ?? Promise.resolve();

setLearner((providerId, learned) => { void learn(providerId, learned); });
