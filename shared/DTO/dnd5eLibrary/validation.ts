import type { WriteValidation } from "shared/domain/writeValidation.js";
import {
  BUILT_IN_VOCABULARY, RULE_KINDS, RULE_LIMITS, RULE_RESOLVE_LIMIT,
  type RuleRef, type RuleResolveRequest, type SourceCreateInput, type SourceUpdateInput, type VocabularyKind, type VocabularyTermUpdateInput,
} from "./types.js";

export const SOURCE_CODE_LIMIT = 32;
export const TERM_CODE_LIMIT = 64;
const LABEL_LIMIT = 255;
const POSITION_LIMIT = 65_535;
const codeCollator = new Intl.Collator("en", { sensitivity: "accent" });

function issue(path: string, message: string): WriteValidation<never> {
  return { ok: false, issues: [{ path, message }] };
}

function text(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= maxLength && !/[\p{Cc}\p{Cs}]/u.test(trimmed) ? trimmed : undefined;
}

export function validateLibraryCode(
  value: unknown, maxLength: number, existingCodes: readonly string[] = [],
): WriteValidation<string> {
  const code = text(value, maxLength);
  if (code === undefined) return issue("code", `Enter a code of 1 to ${maxLength} characters without control characters.`);
  // URL clients resolve these segments before the edit and delete routes receive them.
  if (code === "." || code === "..") return issue("code", "Choose a code that is not a URL dot segment.");
  if (existingCodes.some(existing => codeCollator.compare(code, existing) === 0)) {
    return issue("code", "That code is already in use.");
  }
  return { ok: true, value: code };
}

export function validateVocabularyKind(value: unknown): WriteValidation<VocabularyKind> {
  if (typeof value !== "string" || !Object.hasOwn(BUILT_IN_VOCABULARY, value)) {
    return issue("kind", "Unknown vocabulary kind.");
  }
  return { ok: true, value: value as VocabularyKind };
}

function record(input: unknown): input is Record<string, unknown> {
  return typeof input === "object" && input !== null && !Array.isArray(input);
}

export function validateSourceUpdate(input: unknown): WriteValidation<SourceUpdateInput> {
  if (!record(input)) return issue("", "Enter a source.");
  const name = text(input.name, LABEL_LIMIT);
  if (name === undefined) return issue("name", `Enter a name of 1 to ${LABEL_LIMIT} characters.`);
  const { edition } = input;
  if (edition !== undefined && edition !== null && edition !== "2014" && edition !== "2024") {
    return issue("edition", "Choose the 2014 or 2024 edition.");
  }
  const code = input.code === undefined ? undefined : validateLibraryCode(input.code, SOURCE_CODE_LIMIT);
  if (code && !code.ok) return code;
  return { ok: true, value: { name, edition, code: code?.value } };
}

export function validateSourceCreate(input: unknown): WriteValidation<SourceCreateInput> {
  const result = validateSourceUpdate(input);
  if (!result.ok) return result;
  const { code } = result.value;
  if (code === undefined) return issue("code", "Enter a source code.");
  return { ok: true, value: { ...result.value, code } };
}

export function validateVocabularyTerm(input: unknown): WriteValidation<VocabularyTermUpdateInput> {
  if (!record(input)) return issue("", "Enter a vocabulary term.");
  const label = text(input.label, LABEL_LIMIT);
  if (label === undefined) return issue("label", `Enter a label of 1 to ${LABEL_LIMIT} characters.`);
  const { position } = input;
  if (position !== undefined && (typeof position !== "number" || !Number.isInteger(position)
    || position < 0 || position > POSITION_LIMIT)) {
    return issue("position", `Enter a whole number from 0 to ${POSITION_LIMIT}.`);
  }
  const code = input.code === undefined ? undefined : validateLibraryCode(input.code, TERM_CODE_LIMIT);
  if (code && !code.ok) return code;
  return { ok: true, value: { label, position, code: code?.value } };
}

function ruleRef(input: unknown): RuleRef | undefined {
  if (!record(input)) return undefined;
  const kind = RULE_KINDS.find(known => known === input.kind);
  const name = text(input.name, RULE_LIMITS.name);
  const source = input.source === undefined ? undefined : text(input.source, RULE_LIMITS.source);
  if (!kind || name === undefined || (input.source !== undefined && source === undefined)) return undefined;
  return { kind, name, ...(source === undefined ? {} : { source }) };
}

export function validateRuleResolve(input: unknown): WriteValidation<RuleResolveRequest> {
  if (!record(input) || !Array.isArray(input.refs)) return issue("refs", "List the rules to look up.");
  if (input.refs.length > RULE_RESOLVE_LIMIT) return issue("refs", `Look up at most ${RULE_RESOLVE_LIMIT} rules at once.`);
  const refs = input.refs.map(ruleRef);
  const invalid = refs.findIndex(ref => ref === undefined);
  if (invalid !== -1) return issue(`refs.${invalid}`, "Name a known kind of rule, its name and optionally its book.");
  return { ok: true, value: { refs: refs as RuleRef[] } };
}
