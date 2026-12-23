import { useCallback, useMemo } from "react";
import { useQueries, type UseQueryResult } from "@tanstack/react-query";
import { RULE_LIMITS, RULE_RESOLVE_LIMIT, type RuleDefinition, type RuleRef, type RuleResolveResult } from "shared/DTO/dnd5eLibrary/types.js";
import { LibraryApi } from "../api/libraryApi.js";
import { LIBRARY_KEYS } from "../api/query/libraryKeys.js";
import { useItemViewer } from "./useItemViewer.js";

/** A failed lookup, which a reader can try again for the whole document. */
export interface RuleFailure {
  /** Left out while another try runs. */
  message?: string;
  retry: () => void;
}

/** What a mention opens. `rule` is undefined until the lookup answers, and null when no such printing is stored. */
export interface ResolvedRule {
  rule: RuleDefinition | null | undefined;
  failure?: RuleFailure;
}

/** One key per reference the server answers alike: it ignores their case. */
const ruleRefKey = (ref: RuleRef) => [ref.kind, ref.name, ref.source ?? ""].map(part => part.trim().toLowerCase()).join("|");

const fitsLimits = (ref: RuleRef) => ref.name.trim() !== "" && ref.name.trim().length <= RULE_LIMITS.name
  && (ref.source?.trim().length ?? 0) <= RULE_LIMITS.source;

const answersOf = (results: UseQueryResult<RuleResolveResult>[]) =>
  results.map(({ data, error, isFetching, errorUpdateCount, refetch }) => ({ data, error, isFetching, errorUpdateCount, refetch }));

/**
 * Looks up a document's rule and condition mentions together, in bounded batches. The answer holds the
 * whole text, so a preview asks nothing more. Published rules are the same for every viewer: the answers
 * stay cached, and only an import changes them.
 */
export function useRuleResolver(refs: readonly RuleRef[]): (ref: RuleRef) => ResolvedRule {
  const signedIn = useItemViewer() !== null;
  const batches = useMemo(() => {
    const unique = new Map<string, RuleRef>();
    for (const ref of refs) {
      if (!fitsLimits(ref)) continue;
      const source = ref.source?.trim();
      unique.set(ruleRefKey(ref), { kind: ref.kind, name: ref.name.trim(), ...(source ? { source } : {}) });
    }
    const keys = [...unique.keys()].sort();
    return Array.from({ length: Math.ceil(keys.length / RULE_RESOLVE_LIMIT) }, (_, index) => {
      const batch = keys.slice(index * RULE_RESOLVE_LIMIT, (index + 1) * RULE_RESOLVE_LIMIT);
      return { keys: batch, refs: batch.map(key => unique.get(key)!) };
    });
  }, [refs]);

  const answers = useQueries({
    queries: signedIn
      ? batches.map(batch => ({
        queryKey: LIBRARY_KEYS.rules(batch.keys),
        queryFn: ({ signal }: { signal: AbortSignal }) => LibraryApi.resolveRules(batch.refs, signal),
        staleTime: Infinity,
      }))
      : [],
    combine: answersOf,
  });

  const resolved = useMemo(() => {
    const rules = new Map<string, ResolvedRule>();
    batches.forEach((batch, index) => {
      const answer = answers[index];
      // A retry clears the error while it runs. The failure stays until there is an answer, or the preview
      // holding the Retry button would close.
      const retrying = answer?.isFetching && answer.errorUpdateCount > 0;
      const failure = answer && !answer.data && (answer.error || retrying)
        ? { ...(retrying || !answer.error ? {} : { message: answer.error.message }), retry: () => void answer.refetch() }
        : undefined;
      batch.keys.forEach((key, position) => rules.set(key, { rule: answer?.data?.results[position]?.rule, ...(failure ? { failure } : {}) }));
    });
    return rules;
  }, [answers, batches]);

  return useCallback((ref: RuleRef) => (fitsLimits(ref) ? resolved.get(ruleRefKey(ref)) ?? { rule: undefined } : { rule: null }), [resolved]);
}
