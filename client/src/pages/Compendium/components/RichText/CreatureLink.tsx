import React, { useContext } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { EntityIdentity } from "shared/domain/dnd5e/references.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import { scoreModifier } from "shared/domain/dnd5e/scoreModifier.js";
import DnD5eEntityApi from "src/pages/EncounterManager/api/dnd5e/entities/dnd5eEntityApi.js";
import {
  ABILITY_KEYS, ABILITY_LABELS, formatAc, formatCr, formatCreatureSummary, formatHp, formatPrintedSpeedLine, formatSignedNumber, titleCase,
} from "src/pages/EncounterManager/components/dnd5e/Shared/DnD5eEntityCard/DnD5eEntityCard.utils.js";
import { capitalize } from "src/utils/text.js";
import { entityTemplateQuery } from "src/pages/EncounterManager/services/dnd5e/entityTemplateLoader.js";
import { ENTITY_CATALOG_KEYS } from "../../api/query/entityCatalogKeys.js";
import type { ItemViewer } from "../../api/query/itemKeys.js";
import { ReferenceVisit, type ReferenceVisitKey } from "../../hooks/ReferenceVisit.js";
import { RecordPreview } from "./RecordPreview.js";
import { ReferencePreview } from "./ReferencePreview.js";
import styles from "./RecordPreview.module.css";

type CreatureQuery = {
  queryKey: readonly unknown[];
  queryFn: (context: { signal: AbortSignal }) => Promise<DnD5eEntityDetails | null>;
  staleTime: number;
};

/** A GM reads the template their writes keep current; a player the reference sheet, per visit. */
const creatureQuery = (queryClient: QueryClient, viewer: ItemViewer, visit: ReferenceVisitKey, id: number): CreatureQuery =>
  (viewer.isGm ? entityTemplateQuery(queryClient, id) : {
    queryKey: ENTITY_CATALOG_KEYS.reference(viewer, id, visit),
    queryFn: ({ signal }) => DnD5eEntityApi.getEntityById(id, viewer.campaignId, signal),
    staleTime: Infinity,
  });

type CreatureLinkProps = { viewer: ItemViewer; creature: EntityIdentity; children: React.ReactNode };

/** A creature mention with a preview (see ReferencePreview). */
export const CreatureLink: React.FC<CreatureLinkProps> = ({ viewer, creature, children }) => {
  const queryClient = useQueryClient();
  const visit = useContext(ReferenceVisit);
  return (
    <ReferencePreview
      inText
      label={creature.name}
      closeLabel="Close creature preview"
      prefetch={() => void queryClient.prefetchQuery(creatureQuery(queryClient, viewer, visit, creature.templateId))}
      preview={<CreaturePreview viewer={viewer} creature={creature} />}
    >
      {children}
    </ReferencePreview>
  );
};

/** The stat line only; the whole stat block is on the creature's page. */
export const CreaturePreview: React.FC<{ viewer: ItemViewer; creature: EntityIdentity }> = ({ viewer, creature }) => {
  const queryClient = useQueryClient();
  const visit = useContext(ReferenceVisit);
  const query = useQuery(creatureQuery(queryClient, viewer, visit, creature.templateId));
  const entity = query.data;
  return (
    <RecordPreview
      noun="creature"
      section="entities"
      id={creature.templateId}
      name={entity?.name ?? creature.name}
      subtitle={entity ? formatCreatureSummary(entity) : `${capitalize(creature.size)} ${titleCase(creature.creatureType || creature.role)}`}
      source={entity?.source ?? creature.source}
      hidden={creature.hidden}
      query={query}
    >
      {entity && (
        <>
          <p className={styles.facts}><strong>AC</strong> {formatAc(entity)} · <strong>HP</strong> {formatHp(entity)}{entity.cr && <> · <strong>CR</strong> {formatCr(entity)}</>}</p>
          <p className={styles.facts}><strong>Speed</strong> {formatPrintedSpeedLine(entity)}</p>
          <p className={styles.facts}>
            {entity.printedDetails?.abilities ? <><strong>Abilities</strong> {entity.printedDetails.abilities}</> : ABILITY_KEYS.map(ability => `${ABILITY_LABELS[ability]} ${formatSignedNumber(scoreModifier(entity.abilityScores[ability]))}`).join(" · ")}
          </p>
        </>
      )}
    </RecordPreview>
  );
};
