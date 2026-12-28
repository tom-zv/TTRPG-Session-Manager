import {
  BUILT_IN_VOCABULARY,
  type Dnd5eSource, type RuleRef, type RuleResolveResult, type SourceCreateInput, SourceUpdateInput, VocabularyKind, VocabularyTerm, VocabularyTermUpdateInput,
} from "shared/DTO/dnd5eLibrary/types.js";
import { SOURCE_CODE_LIMIT, TERM_CODE_LIMIT, validateLibraryCode } from "shared/DTO/dnd5eLibrary/validation.js";
import { HOMEBREW_SPELL_SOURCE } from "shared/domain/dnd5e/spell.js";
import { ConflictError, NotFoundError, ValidationError } from "src/api/HttpErrors.js";
import { dnd5ePool, isDuplicateEntryError, withTransaction, type SqlExecutor } from "src/db.js";
import * as model from "./dnd5eLibraryModel.js";

const sourceUsage = [
  ["dnd5e.entities", "source"],
  ["dnd5e.spells", "source"],
  ["dnd5e.items", "source"],
  ["dnd5e.pc_catalog_options", "source"],
] as const satisfies readonly model.UsageColumn[];

const termUsage: Partial<Record<VocabularyKind, readonly model.UsageColumn[]>> = {
  damageType: [
    ["dnd5e.entity_resistances", "damage_type"],
    ["dnd5e.entity_immunities", "damage_type"],
    ["dnd5e.entity_vulnerabilities", "damage_type"],
    { table: "dnd5e.items", column: "details", path: "$.damage.type" },
    { table: "dnd5e.items", column: "details", path: "$.effects", list: true, entry: "$.value" },
  ],
  condition: [
    ["dnd5e.entity_condition_immunities", "condition_name"],
    { table: "dnd5e.items", column: "details", path: "$.effects", list: true, entry: "$.value" },
  ],
  creatureSize: [["dnd5e.entities", "size"]],
  itemCategory: [["dnd5e.items", "category"]],
  itemRarity: [["dnd5e.items", "rarity"]],
  itemProperty: [{ table: "dnd5e.items", column: "details", path: "$.properties", list: true }],
  spellSchool: [["dnd5e.spells", "school"]],
};

async function checkUsage(executor: SqlExecutor, code: string, columns: readonly model.UsageColumn[]): Promise<void> {
  const count = await model.countUsage(executor, code, columns);
  if (count > 0) throw new ConflictError("That code is in use.", { count });
}

function checkAvailableCode(code: string, limit: number, existingCode: string | undefined): void {
  if (existingCode !== undefined && !validateLibraryCode(code, limit, [existingCode]).ok) {
    throw new ConflictError("That code already exists.");
  }
}

async function translateDuplicate<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (isDuplicateEntryError(error)) {
      throw new ConflictError("That code already exists.");
    }
    throw error;
  }
}

/** Call inside the record write's transaction so the source exists when the record commits. */
export async function registerSource(executor: SqlExecutor, code: string): Promise<void> {
  const validated = validateLibraryCode(code, SOURCE_CODE_LIMIT);
  if (!validated.ok) throw new ValidationError("Invalid source code.", validated.issues);
  await model.insertSourceIfMissing(executor, validated.value);
}

/**
 * Importers use this so an upstream book is registered as official: a later edit in the app would
 * register it as homebrew. The name and edition a known source has stay. The app's own homebrew
 * source is no book.
 */
export async function registerOfficialSource(
  executor: SqlExecutor, code: string, edition: Dnd5eSource["edition"] = null,
): Promise<void> {
  const validated = validateLibraryCode(code, SOURCE_CODE_LIMIT);
  if (!validated.ok) throw new ValidationError("Invalid source code.", validated.issues);
  if (validated.value.toLowerCase() === HOMEBREW_SPELL_SOURCE) return;
  await model.upsertOfficialSource(executor, validated.value, validated.value, edition);
}

/** Every term's code by kind, for the validators of records that store terms. */
export async function vocabularyCodes(): Promise<Record<VocabularyKind, string[]>> {
  const codes = Object.fromEntries(Object.keys(BUILT_IN_VOCABULARY).map(kind => [kind, [] as string[]])) as Record<VocabularyKind, string[]>;
  for (const term of await model.listTerms()) codes[term.kind].push(term.code);
  return codes;
}

async function lockedSource(executor: SqlExecutor, code: string) {
  const source = await model.findSource(executor, code, true);
  if (source === null) throw new NotFoundError("Source not found.");
  return source;
}

async function lockedTerm(executor: SqlExecutor, kind: VocabularyKind, code: string) {
  const term = await model.findTerm(executor, kind, code, true);
  if (term === null) throw new NotFoundError("Vocabulary term not found.");
  return term;
}

async function createSource(input: SourceCreateInput) {
  return translateDuplicate(() => withTransaction(dnd5ePool, async connection => {
    const existing = await model.findSource(connection, input.code);
    checkAvailableCode(input.code, SOURCE_CODE_LIMIT, existing?.code);
    await model.insertSource(connection, input.code, input.name, input.edition ?? null);
    return lockedSource(connection, input.code);
  }));
}

async function updateSource(code: string, input: SourceUpdateInput) {
  return translateDuplicate(() => withTransaction(dnd5ePool, async connection => {
    const source = await lockedSource(connection, code);
    const newCode = input.code ?? source.code;
    if (newCode !== source.code) {
      if (source.kind === "official") throw new ConflictError("Official sources cannot be re-coded.");
      await checkUsage(connection, source.code, sourceUsage);
    }
    const updated = {
      ...source, code: newCode, name: input.name, edition: input.edition === undefined ? source.edition : input.edition,
    };
    await model.updateSource(connection, source.code, updated);
    return updated;
  }));
}

async function deleteSource(code: string): Promise<void> {
  await withTransaction(dnd5ePool, async connection => {
    const source = await lockedSource(connection, code);
    if (source.kind === "official") throw new ConflictError("Official sources cannot be deleted.");
    await checkUsage(connection, source.code, sourceUsage);
    await model.deleteSource(connection, source.code);
  });
}

async function createTerm(kind: VocabularyKind, code: string, input: VocabularyTermUpdateInput) {
  const term: VocabularyTerm = { kind, code, label: input.label, position: input.position ?? 1000, builtIn: false };
  await translateDuplicate(async () => {
    const existing = await model.findTerm(dnd5ePool, kind, code);
    checkAvailableCode(code, TERM_CODE_LIMIT, existing?.code);
    await model.insertTerm(dnd5ePool, term);
  });
  return term;
}

async function updateTerm(kind: VocabularyKind, code: string, input: VocabularyTermUpdateInput) {
  return translateDuplicate(() => withTransaction(dnd5ePool, async connection => {
    const term = await lockedTerm(connection, kind, code);
    const newCode = input.code ?? term.code;
    if (newCode !== term.code) {
      if (term.builtIn) throw new ConflictError("Built-in terms cannot be re-coded.");
      await checkUsage(connection, term.code, termUsage[kind] ?? []);
    }
    const updated = { ...term, code: newCode, label: input.label, position: input.position ?? term.position };
    await model.updateTerm(connection, term.code, updated);
    return updated;
  }));
}

async function deleteTerm(kind: VocabularyKind, code: string): Promise<void> {
  await withTransaction(dnd5ePool, async connection => {
    const term = await lockedTerm(connection, kind, code);
    if (term.builtIn) throw new ConflictError("Built-in terms cannot be deleted.");
    await checkUsage(connection, term.code, termUsage[kind] ?? []);
    await model.deleteTerm(connection, kind, term.code);
  });
}

const sameText = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * The printing each mention opens: the book it names, else the 2024 one, else the only one stored.
 * The import already pointed a mention of a left-out book at its reprint.
 */
async function resolveRules(refs: RuleRef[]): Promise<RuleResolveResult> {
  const stored = await model.findRules(refs);
  return { results: refs.map(ref => {
    const printings = stored.filter(({ rule }) => rule.kind === ref.kind && sameText(rule.name, ref.name)
      && (ref.source === undefined || sameText(rule.source, ref.source)));
    const revised = printings.filter(({ edition }) => edition === "2024");
    const fits = revised.length > 0 ? revised : printings;
    return { ref, rule: fits.length === 1 ? fits[0]!.rule : null };
  }) };
}

export default {
  resolveRules,
  listSources: model.listSources, createSource, updateSource, deleteSource,
  listTerms: model.listTerms, createTerm, updateTerm, deleteTerm,
};
