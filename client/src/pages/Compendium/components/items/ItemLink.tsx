import React, { useCallback, useContext, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ItemRef, ItemSummary } from "shared/domain/dnd5e/item.js";
import { parseInlineTags } from "shared/domain/dnd5e/richText.js";
import type { ItemViewer } from "../../api/query/itemKeys.js";
import { itemPreviewQuery, itemRefKey, useItemReferences } from "../../api/query/useItemQueries.js";
import { useVocabulary } from "../../api/query/useLibrary.js";
import { ReferenceVisit, type ReferenceVisitKey } from "../../hooks/ReferenceVisit.js";
import { useItemViewer } from "../../hooks/useItemViewer.js";
import { RecordPreview } from "../RichText/RecordPreview.js";
import { ReferencePreview } from "../RichText/ReferencePreview.js";
import { RichText, type ItemTokenRenderer } from "../RichText/RichText.js";
import { describeEffectWithRequirement, formatAttunement, formatItemType } from "./itemFormat.js";
import effectStyles from "./editor/Effects.module.css";
import styles from "../RichText/RecordPreview.module.css";

const plainItemText: ItemTokenRenderer = (token, key) => (
  <React.Fragment key={key}>{token.display ?? token.name}</React.Fragment>
);

/**
 * For RichText: renders the {@item} mentions in one document (all the texts of a card or sheet)
 * as item links with a preview. The document's references are resolved together, in bounded
 * batches, for the signed-in viewer. A mention that resolves to nothing this viewer may see
 * (hidden, missing, ambiguous, not yet answered, or signed out) shows its authored text.
 * Disabled (inside a preview, so previews never nest), every mention is plain text.
 */
export function useItemLinks(texts: ReadonlyArray<string | undefined>, options: { enabled?: boolean } = {}): ItemTokenRenderer {
  const enabled = options.enabled ?? true;
  const viewer = useItemViewer();
  const visit = useContext(ReferenceVisit);
  const document = enabled ? texts.filter(Boolean).join("\n\n") : "";
  const refs = useMemo<ItemRef[]>(
    () => parseInlineTags(document).flatMap(token => (token.type === "item" ? [{ name: token.name, source: token.source }] : [])),
    [document]
  );
  const resolved = useItemReferences(viewer, visit, refs);

  return useCallback<ItemTokenRenderer>((token, key) => {
    const summary = resolved.get(itemRefKey(token));
    if (!summary || !viewer) return plainItemText(token, key);
    return <ItemLink key={key} viewer={viewer} visit={visit} summary={summary}>{token.display ?? token.name}</ItemLink>;
  }, [resolved, viewer, visit]);
}

type ItemLinkProps = {
  viewer: ItemViewer;
  visit: ReferenceVisitKey;
  summary: ItemSummary;
  children: React.ReactNode;
};

/** An item mention with a preview (see ReferencePreview). */
const ItemLink: React.FC<ItemLinkProps> = ({ viewer, visit, summary, children }) => {
  const queryClient = useQueryClient();
  return (
    <ReferencePreview
      label={summary.name}
      closeLabel="Close item preview"
      prefetch={() => void queryClient.prefetchQuery(itemPreviewQuery(viewer, visit, summary.id))}
      preview={<ItemPreview viewer={viewer} visit={visit} summary={summary} />}
    >
      {children}
    </ReferencePreview>
  );
};

type ItemPreviewProps = {
  viewer: ItemViewer;
  visit: ReferenceVisitKey;
  summary: ItemSummary;
};

export const ItemPreview: React.FC<ItemPreviewProps> = ({ viewer, visit, summary }) => {
  const query = useQuery(itemPreviewQuery(viewer, visit, summary.id));
  // Registered categories and rarities read as their labels once the terms load.
  useVocabulary();
  const shown = query.data ?? summary;
  const attunement = formatAttunement(shown);

  return (
    <RecordPreview
      noun="item"
      section="items"
      id={summary.id}
      name={shown.name}
      subtitle={`${formatItemType(shown)}${attunement ? ` (${attunement.charAt(0).toLowerCase()}${attunement.slice(1)})` : ""}`}
      source={shown.source}
      hidden={shown.gm && (shown.gm.hidden || shown.gm.hiddenByFamily)}
      query={query}
    >
      {query.data?.details.description && (
        <RichText text={query.data.details.description} renderItem={plainItemText} className={styles.description} />
      )}
      {query.data?.details.effects && query.data.details.effects.length > 0 && (
        <ul className={effectStyles.list} aria-label="Effects">
          {query.data.details.effects.map((effect, index) => (
            <li key={`${index}-${effect.kind}`}>{describeEffectWithRequirement(effect, query.data?.requiresAttunement)}</li>
          ))}
        </ul>
      )}
    </RecordPreview>
  );
};
