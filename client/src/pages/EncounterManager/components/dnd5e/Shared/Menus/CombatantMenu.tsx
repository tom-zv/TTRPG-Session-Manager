import React from "react";
import { BsPinAngle, BsPinAngleFill } from "react-icons/bs";
import { FiCheckSquare, FiEdit2, FiEye, FiEyeOff, FiPlusCircle, FiSquare } from "react-icons/fi";
import { GiTombstone } from "react-icons/gi";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterActions } from "src/pages/EncounterManager/services/dnd5e/DnD5eEncounterActions.js";
import { EffectBoard } from "../Effects/useEffectPicker.js";
import type { RosterContext } from "../GroupRow.js";
import { RowTray, RowTrayHeader, RowTrayItem, RowTrayRule } from "../RowTray/RowTray.js";
import { EditPage, MembershipPage, settleDraft, withoutReverted, type EditDraft } from "./EditCombatant.js";
import type { IdentityBasis } from "./identityEdit.js";

type CombatantMenuProps = {
  id: string;
  entity: DnD5eEntity;
  roster?: RosterContext;
  actions: DnD5eEncounterActions;
  /** Offer Move to Grave. Off where the row already shows it, and outside combat. */
  showMoveToGrave: boolean;
  anchorRef: React.RefObject<HTMLElement | null>;
  triggerRef: React.RefObject<HTMLElement | null>;
  onClose: (returnFocus: boolean) => void;
  /** Every copy and the copy numbers, when the board holds no basis of its own (Prep). */
  basis?: IdentityBasis;
};

type Page = "menu" | "edit" | "membership";

/**
 * The menu of one combatant: at most six entries, always about that one copy whatever is selected or
 * inspected. Edit combatant opens the identity form in the same tray, with Group membership beside it.
 */
export const CombatantMenu: React.FC<CombatantMenuProps> = ({
  id, entity, roster, actions, showMoveToGrave, anchorRef, triggerRef, onClose, basis,
}) => {
  const board = React.useContext(EffectBoard);
  const [page, setPage] = React.useState<Page>("menu");
  const [openedVersion] = React.useState(roster?.version);
  // The form survives a visit to Group membership and back.
  const [draft, setDraft] = React.useState<EditDraft>({});
  // The copy as the form was opened on it. A field typed back to that is no change, whatever others did since.
  const [opened, setOpened] = React.useState(entity);
  // Settled before a change as well as after: a choice the board has since retired must not act on the new value.
  const change = (next: Partial<EditDraft>) => setDraft(previous => settleDraft({ ...settleDraft(previous, entity), ...next }, entity));
  const name = entity.privateLabel || entity.displayName || entity.name;
  const targets = board?.targets && !board.targets.draft ? board.targets : undefined;
  const selected = targets?.ids.includes(entity.instanceId) ?? false;
  const pinned = board?.pins?.has(entity.instanceId) ?? false;

  const finish = () => {
    onClose(true);
    triggerRef.current?.focus();
  };
  const runAndClose = (action: () => void) => {
    action();
    finish();
  };
  const toggleHidden = () => runAndClose(() => {
    if (openedVersion !== undefined) {
      void actions.roster.apply(openedVersion, { type: "edit", instanceId: entity.instanceId, hidden: !entity.hidden });
    } else actions.combat.setHidden(entity.instanceId, !entity.hidden);
  });
  const common = { entity, actions, openedVersion, done: finish };

  return (
    <RowTray id={id} label={`Actions for ${name}`} anchorRef={anchorRef} triggerRef={triggerRef} onClose={onClose}
      size={page === "menu" ? "default" : "wide"} focusFirstControl={page === "menu"}>
      {page === "menu" && <>
        <RowTrayHeader context="One combatant" title={name} />
        <RowTrayRule />
        {targets && <RowTrayItem icon={<FiPlusCircle />} onClick={() => runAndClose(() => board?.open(entity.instanceId))}>
          Add effect
        </RowTrayItem>}
        {board?.pins && <RowTrayItem icon={pinned ? <BsPinAngleFill /> : <BsPinAngle />}
          onClick={() => runAndClose(() => board.pins?.toggle(entity.instanceId))}>
          {pinned ? "Unpin from inspector" : "Pin in inspector"}
        </RowTrayItem>}
        {targets && <RowTrayItem icon={selected ? <FiSquare /> : <FiCheckSquare />} hint="Ctrl-click"
          onClick={() => runAndClose(() => targets.toggle(entity.instanceId))}>
          {selected ? "Deselect" : "Select"}
        </RowTrayItem>}
        <RowTrayRule />
        <RowTrayItem icon={entity.hidden ? <FiEye /> : <FiEyeOff />} onClick={toggleHidden}
          title={entity.hidden ? "Show this combatant to players" : "Stop showing this combatant to players"}>
          {entity.hidden ? "Reveal to players" : "Hide from players"}
        </RowTrayItem>
        <RowTrayItem icon={<FiEdit2 />} onClick={() => setPage("edit")}>Edit combatant</RowTrayItem>
        {showMoveToGrave && <>
          <RowTrayRule />
          <RowTrayItem icon={<GiTombstone />} tone="danger" onClick={() => runAndClose(() => actions.combat.moveToGrave(entity.instanceId))}>
            Move to Grave
          </RowTrayItem>
        </>}
      </>}
      {page === "edit" && <EditPage {...common} roster={roster} basis={basis ?? board?.basis} draft={draft} setDraft={change} onLatest={() => { setDraft(settleDraft(withoutReverted(draft, opened), entity)); setOpened(entity); }} back={() => setPage("menu")} openMembership={() => setPage("membership")} />}
      {page === "membership" && roster && <MembershipPage {...common} roster={roster} back={() => setPage("edit")} />}
    </RowTray>
  );
};
