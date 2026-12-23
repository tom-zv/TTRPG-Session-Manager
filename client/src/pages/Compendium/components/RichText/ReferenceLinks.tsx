import React, { useCallback, useMemo } from "react";
import type { RuleRef } from "shared/DTO/dnd5eLibrary/types.js";
import { isImportedRule, parseInlineTags } from "shared/domain/dnd5e/richText.js";
import { builtInTerms, termsOfKind } from "../../api/query/libraryVocabulary.js";
import { useVocabulary } from "../../api/query/useLibrary.js";
import { useCreatureResolver } from "../../hooks/useCreatureResolver.js";
import { useItemViewer } from "../../hooks/useItemViewer.js";
import { useOptionResolver } from "../../hooks/useOptionResolver.js";
import { useRuleResolver } from "../../hooks/useRuleResolver.js";
import { ConditionLink } from "./ConditionLink.js";
import { CreatureLink } from "./CreatureLink.js";
import { OptionLink } from "./OptionLink.js";
import { RuleLink } from "./RuleLink.js";
import type { LinkedRecordToken, ReferenceTokenRenderer } from "./RichText.js";
import styles from "./RecordPreview.module.css";

/**
 * For RichText: renders the {@option}, {@creature}, {@condition} and {@rule} mentions in one document
 * (all the texts of a card or sheet) as links with a preview, as `useItemLinks` does for items. A mention
 * this viewer cannot see, or that fits nothing or several records, shows its authored text; a GM
 * also sees that it links to nothing. Each lookup is read only when the document has such a mention.
 * Disabled (inside a preview or while editing), every mention is plain text.
 * Without `rules`, the mentions an import wrote are plain text and a hand-written condition opens its
 * reminder: creature cards in a fight stay as they are.
 */
export function useReferenceLinks(texts: ReadonlyArray<string | undefined>, options: { enabled?: boolean; rules?: boolean } = {}): ReferenceTokenRenderer {
  const viewer = useItemViewer();
  const document = options.enabled === false ? "" : texts.filter(Boolean).join("\n\n");
  const tokens = useMemo(
    () => parseInlineTags(document).filter((token): token is LinkedRecordToken =>
      token.type === "option" || token.type === "creature" || token.type === "condition" || token.type === "rule"),
    [document],
  );
  const optionRefs = useMemo(() => tokens.flatMap(token => (token.type === "option" ? [token] : [])), [tokens]);
  const resolveOption = useOptionResolver(optionRefs);
  const creatureRefs = useMemo(() => tokens.flatMap(token => (token.type === "creature" ? [token] : [])), [tokens]);
  const resolveCreature = useCreatureResolver(creatureRefs);
  const { data: vocabulary } = useVocabulary(viewer !== null && tokens.some(token => token.type === "condition"));
  const conditions = useMemo(() => (vocabulary ? termsOfKind(vocabulary, "condition") : builtInTerms("condition")), [vocabulary]);
  const enabled = options.enabled !== false;
  const rules = options.rules !== false;
  const ruleRefs = useMemo(() => (rules ? tokens.flatMap(token => ruleRef(token) ?? []) : []), [tokens, rules]);
  const resolveRule = useRuleResolver(ruleRefs);

  return useCallback<ReferenceTokenRenderer>((token, key) => {
    const text = token.display ?? token.name;
    const plain = <React.Fragment key={key}>{text}</React.Fragment>;
    if (!enabled || !viewer || (!rules && isImportedRule(token))) return plain;
    // Undefined while the lookup has not answered: plain text, without the GM's hint.
    let found: object | null | undefined;
    switch (token.type) {
      case "option": {
        const option = resolveOption(token);
        if (option) return <OptionLink key={key} viewer={viewer} option={option}>{text}</OptionLink>;
        found = option;
        break;
      }
      case "creature": {
        const creature = resolveCreature(token);
        if (creature) return <CreatureLink key={key} viewer={viewer} creature={creature}>{text}</CreatureLink>;
        found = creature;
        break;
      }
      case "condition": {
        const code = token.name.trim().toLowerCase();
        const term = conditions.find(entry => entry.code.toLowerCase() === code);
        const printed = rules ? resolveRule(ruleRef(token)!) : {};
        if (term) return <ConditionLink key={key} term={term} {...printed}>{text}</ConditionLink>;
        found = vocabulary ? null : undefined;
        break;
      }
      case "rule": {
        // Without its printing the mention is just words, for a GM too: nothing in the text is wrong.
        const { rule, failure } = resolveRule(ruleRef(token)!);
        return rule || failure ? <RuleLink key={key} kind={token.kind} name={rule?.name ?? token.name} rule={rule} failure={failure}>{text}</RuleLink> : plain;
      }
    }
    if (found === undefined || !viewer.isGm) return plain;
    return <span key={key} className={styles.unresolved} title={`No single ${token.type} here fits "${token.name}". Players see plain text.`}>{text}</span>;
  }, [enabled, viewer, resolveOption, resolveCreature, conditions, vocabulary, rules, resolveRule]);
}

/** The glossary entry a mention names, if it is one of a rule. */
function ruleRef(token: LinkedRecordToken): RuleRef | undefined {
  if (token.type !== "rule" && token.type !== "condition") return undefined;
  return { kind: token.type === "rule" ? token.kind : "condition", name: token.name, source: token.source };
}
