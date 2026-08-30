import React, { useCallback, useMemo } from "react";
import { parseInlineTags } from "shared/domain/dnd5e/richText.js";
import { builtInTerms, termsOfKind } from "../../api/query/libraryVocabulary.js";
import { useVocabulary } from "../../api/query/useLibrary.js";
import { useCreatureResolver } from "../../hooks/useCreatureResolver.js";
import { useItemViewer } from "../../hooks/useItemViewer.js";
import { useOptionResolver } from "../../hooks/useOptionResolver.js";
import { ConditionLink } from "./ConditionLink.js";
import { CreatureLink } from "./CreatureLink.js";
import { OptionLink } from "./OptionLink.js";
import type { LinkedRecordToken, ReferenceTokenRenderer } from "./RichText.js";
import styles from "./RecordPreview.module.css";

/**
 * For RichText: renders the {@option}, {@creature} and {@condition} mentions in one document (all
 * the texts of a card or sheet) as links with a preview, as `useItemLinks` does for items. A mention
 * this viewer cannot see, or that fits nothing or several records, shows its authored text; a GM
 * also sees that it links to nothing. Each lookup is read only when the document has such a mention.
 * Disabled (inside a preview or while editing), every mention is plain text.
 */
export function useReferenceLinks(texts: ReadonlyArray<string | undefined>, options: { enabled?: boolean } = {}): ReferenceTokenRenderer {
  const viewer = useItemViewer();
  const document = options.enabled === false ? "" : texts.filter(Boolean).join("\n\n");
  const tokens = useMemo(
    () => parseInlineTags(document).filter((token): token is LinkedRecordToken =>
      token.type === "option" || token.type === "creature" || token.type === "condition"),
    [document],
  );
  const optionRefs = useMemo(() => tokens.flatMap(token => (token.type === "option" ? [token] : [])), [tokens]);
  const resolveOption = useOptionResolver(optionRefs);
  const resolveCreature = useCreatureResolver(tokens.some(token => token.type === "creature"));
  const { data: vocabulary } = useVocabulary(viewer !== null && tokens.some(token => token.type === "condition"));
  const conditions = useMemo(() => (vocabulary ? termsOfKind(vocabulary, "condition") : builtInTerms("condition")), [vocabulary]);
  const enabled = options.enabled !== false;

  return useCallback<ReferenceTokenRenderer>((token, key) => {
    const text = token.display ?? token.name;
    const plain = <React.Fragment key={key}>{text}</React.Fragment>;
    if (!enabled || !viewer) return plain;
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
        if (term) return <ConditionLink key={key} term={term}>{text}</ConditionLink>;
        found = vocabulary ? null : undefined;
      }
    }
    if (found === undefined || !viewer.isGm) return plain;
    return <span key={key} className={styles.unresolved} title={`No single ${token.type} here fits "${token.name}". Players see plain text.`}>{text}</span>;
  }, [enabled, viewer, resolveOption, resolveCreature, conditions, vocabulary]);
}
