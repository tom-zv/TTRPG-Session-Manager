import { StatusBadges, statusEntries } from "../Effects/StatusBadges.js";
import { EffectBoard } from "../Effects/useEffectPicker.js";
import React from "react";
import { FiChevronDown } from "react-icons/fi";
import { CreatureMark } from "../DnD5eEntityRow/CreatureMark.js";
import { playerIconKey } from "shared/domain/encounters/dnd5e/publicIdentity.js";
import { SpellLookupStatus } from "src/pages/Compendium/components/spells/SpellLookupStatus.js";
import type { DnD5eEntity, DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import {
  AbilityGrid,
  EntityEntrySections,
  EntityHeader,
  EntityInfoBlock,
  PublicVitals,
  StatSummary,
} from "./DnD5eEntityCardSections.js";
import { fillsWideCard } from "./DnD5eEntityCard.utils.js";
import styles from "./DnD5eEntityCard.module.css";

type DnD5eEntityCardProps = {
  /** A combatant on a player's board carries its public identity, which can withhold all but its vitals. */
  entity?: DnD5eEntityDetails | DnD5eEntity;
  className?: string;
  /** Show only who this is, for viewers who are not given the stat block. */
  redactedName?: string;
};

export function InspectionConditions() {
  const board = React.useContext(EffectBoard);
  const selected = board?.selected;
  const status = selected && board && statusEntries(selected, board).map(entry => entry.name).join(", ");
  return selected && board && (status || board.targets) && (
    <StatusBadges key={selected.instanceId} member={selected} className={styles.inspection}
      manage={status ? "Manage · " + status : "Manage conditions and effects"} />
  );
}

const DnD5eEntityCardComponent: React.FC<DnD5eEntityCardProps> = ({
  entity,
  className,
  redactedName,
}) => {
  const cardClassName = `${styles.entityCard}${className ? " " + className : ""}`;

  if (redactedName !== undefined) {
    return (
      <div className={cardClassName}>
        <p><strong>{redactedName}</strong></p>
        <InspectionConditions />
        <p>Only the GM sees the details of this entity.</p>
      </div>
    );
  }

  if (!entity) {
    return <div className={cardClassName}>No entity selected.</div>;
  }

  // A disguise holds at every HP setting.
  if ("identity" in entity && entity.identity?.disguised) {
    return (
      <div className={cardClassName}>
        <div className={styles.header}>
          <div className={styles.headerText}><h3>{entity.identity.name}</h3></div>
          <CreatureMark iconKey={playerIconKey(entity)} />
        </div>
        <InspectionConditions />
        <PublicVitals entity={entity} />
        <p>Only the GM sees the details of this entity.</p>
      </div>
    );
  }

  // Given room and enough text to fill it, the body flows into two stat-block columns. The room is
  // measured on the nearest "entity-card" container, which the view declares (the encounter side
  // panel); data-layout marks a card with enough text.
  return (
    <div className={cardClassName} data-layout={fillsWideCard(entity) ? "wide" : undefined}>
      <EntityHeader entity={entity} />
      <InspectionConditions />
      <div className={styles.cardBody}>
        <StatSummary entity={entity} />
        <AbilityGrid entity={entity} />
        <EntityInfoBlock entity={entity} />
        <SpellLookupStatus />
        <EntityEntrySections entity={entity} />
      </div>
    </div>
  );
};

DnD5eEntityCardComponent.displayName = "DnD5eEntityCard";

export const DnD5eEntityCard = React.memo(DnD5eEntityCardComponent);

/** Only the public projection enters this disclosure. Never resolve a template or PC sheet here. */
export function PlayerDetails({ member, exact }: { member: DnD5eEntity; exact: boolean }) {
  const board = React.useContext(EffectBoard);
  const effects = statusEntries(member, board).map(entry => entry.name).join(", ");
  return <div className={styles.playerDetails}>
    {effects && <StatusBadges member={member} manage={effects} add={false} className={styles.effectLine} />}
    {exact && !member.identity?.disguised ? (
      <PlayerStatBlock member={member} />
    ) : <p>Only the GM sees the details of this entity.</p>}
  </div>;
}

/** A closed stat block looks nothing up: its entries are drawn from the first time it opens. */
function PlayerStatBlock({ member }: { member: DnD5eEntity }) {
  const [open, setOpen] = React.useState(false);
  const [readFor, setReadFor] = React.useState<number>();
  return (
    <details onToggle={event => {
      setOpen(event.currentTarget.open);
      if (event.currentTarget.open) setReadFor(member.instanceId);
    }}>
      <summary>Stat block <FiChevronDown aria-hidden="true" /></summary>
      {member.imageUrl && <img className={styles.tokenImage} src={member.imageUrl} alt={member.displayName ?? member.name} />}
      <StatSummary entity={member} />
      <AbilityGrid entity={member} />
      <EntityInfoBlock entity={member} />
      <SpellLookupStatus />
      {(open || readFor === member.instanceId) && <EntityEntrySections entity={member} />}
    </details>
  );
}
