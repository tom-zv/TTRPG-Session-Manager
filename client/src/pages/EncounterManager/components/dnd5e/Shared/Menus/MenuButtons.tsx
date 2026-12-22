import React from "react";
import type { TurnGroup } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterActions } from "src/pages/EncounterManager/services/dnd5e/DnD5eEncounterActions.js";
import type { RosterContext } from "../GroupRow.js";
import { CombatantMenu } from "./CombatantMenu.js";
import { GroupMenu } from "./GroupMenu.js";
import styles from "../GroupRow.module.css";

/** A tile's ⋯ and the menu it opens. The tile owns whether it is open, so a right-click opens it too. */
export function TileMenu({ member, name, open, onOpen, onClose, actions, roster, showMoveToGrave }: {
  member: DnD5eEntity;
  name: string;
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  actions: DnD5eEncounterActions;
  roster?: RosterContext;
  showMoveToGrave: boolean;
}) {
  const button = React.useRef<HTMLButtonElement>(null);
  const tile = React.useRef<HTMLElement | null>(null);
  React.useLayoutEffect(() => {
    tile.current = button.current?.closest<HTMLElement>("[data-tile]") ?? null;
  });
  return <>
    <button ref={button} type="button" className={styles.tileMenuButton} aria-haspopup="dialog" aria-expanded={open}
      aria-controls={open ? `tile-menu-${member.instanceId}` : undefined}
      aria-label={`More actions for copy ${member.copyNumber} · ${name}`} title="More actions"
      onClick={event => { event.stopPropagation(); if (open) onClose(); else onOpen(); }}>⋯</button>
    {open && <CombatantMenu id={`tile-menu-${member.instanceId}`} entity={member} actions={actions} roster={roster}
      showMoveToGrave={showMoveToGrave} anchorRef={tile} triggerRef={button} onClose={onClose} />}
  </>;
}

/** The group header's ⋯ and its settings. Usable while the group is collapsed. */
export function GroupSettingsButton({ group, members, roster, actions, open, onOpen, onClose, anchorRef, disabled, glyph = "⋯" }: {
  group: TurnGroup;
  members: DnD5eEntity[];
  roster: RosterContext;
  actions: DnD5eEncounterActions;
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  anchorRef: React.RefObject<HTMLElement | null>;
  disabled?: boolean;
  /** Setup draws the same dots as its combatant rows. */
  glyph?: string;
}) {
  const button = React.useRef<HTMLButtonElement>(null);
  return <>
    <button ref={button} type="button" className={styles.groupMenuButton} aria-haspopup="dialog" aria-expanded={open}
      aria-controls={open ? `group-menu-${group.id}` : undefined} disabled={disabled}
      aria-label={`Group settings for ${group.name}`} title="Group settings"
      onClick={() => { if (open) onClose(); else onOpen(); }}>{glyph}</button>
    {open && <GroupMenu id={`group-menu-${group.id}`} group={group} members={members} roster={roster} actions={actions}
      anchorRef={anchorRef} triggerRef={button} onClose={onClose} />}
  </>;
}
