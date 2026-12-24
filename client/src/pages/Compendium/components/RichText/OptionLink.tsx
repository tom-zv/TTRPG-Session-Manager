import React, { useContext } from "react";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import type { PcCatalogOptionIdentity } from "shared/DTO/pcCatalog/types.js";
import { pcSectionText } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { PcCatalogApi } from "../../api/pcCatalogApi.js";
import type { ItemViewer } from "../../api/query/itemKeys.js";
import { PC_CATALOG_KEYS } from "../../api/query/pcSheetKeys.js";
import { ReferenceVisit, type ReferenceVisitKey } from "../../hooks/ReferenceVisit.js";
import { formatOptionMeta } from "../pcSheet/features/optionKindConfig.js";
import { RecordPreview } from "./RecordPreview.js";
import { ReferencePreview } from "./ReferencePreview.js";
import { RichText } from "./RichText.js";
import styles from "./RecordPreview.module.css";

const optionPreviewQuery = (viewer: ItemViewer, visit: ReferenceVisitKey, id: number) => queryOptions({
  queryKey: PC_CATALOG_KEYS.preview(viewer, visit, id),
  queryFn: ({ signal }) => PcCatalogApi.detail(id, viewer.campaignId, signal),
  staleTime: Infinity,
});

type OptionLinkProps = { viewer: ItemViewer; option: PcCatalogOptionIdentity; children: React.ReactNode };

/** An option mention (a class, feat, feature…) with a preview (see ReferencePreview). */
export const OptionLink: React.FC<OptionLinkProps> = ({ viewer, option, children }) => {
  const queryClient = useQueryClient();
  const visit = useContext(ReferenceVisit);
  return (
    <ReferencePreview
      inText
      label={option.name}
      closeLabel="Close option preview"
      prefetch={() => void queryClient.prefetchQuery(optionPreviewQuery(viewer, visit, option.id))}
      preview={<OptionPreview viewer={viewer} visit={visit} option={option} />}
    >
      {children}
    </ReferencePreview>
  );
};

const OptionPreview: React.FC<{ viewer: ItemViewer; visit: ReferenceVisitKey; option: PcCatalogOptionIdentity }> = ({ viewer, visit, option }) => {
  const query = useQuery(optionPreviewQuery(viewer, visit, option.id));
  const shown = query.data ?? option;
  const { source, edition, ...rest } = shown;
  return (
    <RecordPreview
      noun="option"
      section="options"
      id={option.id}
      name={shown.name}
      // The source has its own line.
      subtitle={formatOptionMeta({ ...rest, source: "" })}
      source={[source, edition].filter(Boolean).join(" · ")}
      hidden={query.data?.placement?.hidden}
      query={query}
    >
      {query.data?.prerequisiteText && <p className={styles.facts}>Prerequisite: <RichText inline text={query.data.prerequisiteText} /></p>}
      {query.data && query.data.sections.length > 0 && (
        <div className={styles.description}>
          {query.data.sections.map((section, index) => (
            <RichText key={index} text={pcSectionText(section, true)} />
          ))}
        </div>
      )}
    </RecordPreview>
  );
};
