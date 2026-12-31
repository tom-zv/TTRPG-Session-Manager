import { useLayoutEffect, useRef } from "react";
import { activeConditions } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { resolveEffectSnapshot } from "shared/domain/dnd5e/effects/spec.js";
import { playerIconKey } from "shared/domain/encounters/dnd5e/publicIdentity.js";
import type { CombatTargets } from "../../../../hooks/useCombatTargets.js";
import { CreatureMark } from "../DnD5eEntityRow/CreatureMark.js";
import { once } from "../PlayerActions/PlayerDraftParts.js";
import { concerns, memberLabel, type Board, type EffectPick } from "./useEffectPicker.js";
import styles from "./StatusPicker.module.css";

/** The conditions a choice puts on somebody, as far as it is complete enough to say. */
export function pickedConditions({ installed, custom, variantKey, overrides }: EffectPick, implied: boolean) {
  const resolved = resolveEffectSnapshot(installed?.preset ?? custom, { variantKey: variantKey ?? undefined, overrides });
  return resolved.ok ? [...activeConditions(resolved.value, implied)] : [];
}

/** Who is affected this time. Everybody offered stays in the list, so whoever is skipped can still be applied to. */
export function EffectRecipients({ board, targets }: { board: Board; targets: CombatTargets }) {
  const { viewer: { isGm }, editor: { pick } } = board;
  const { draft, ids, members } = targets;
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { list.current?.focus({ preventScroll: true }); }, []);
  const listed = (draft?.listed ?? ids).flatMap(id => members.find(member => member.instanceId === id) ?? []);
  const conditions = pick ? pickedConditions(pick, board.impliedConditions) : [];
  return <div ref={list} tabIndex={-1} className={styles.recipients} role="group" aria-label="Recipients">
    <p className={styles.muted}>Choose who is affected this time. The board selection stays as it is.</p>
    {listed.map(member => {
      const { instanceId } = member;
      const name = memberLabel(member, isGm);
      const applied = ids.includes(instanceId);
      const notes = concerns(board, member, conditions);
      return <div key={instanceId} className={styles.entry} role="group" aria-label={name}>
        <CreatureMark iconKey={isGm ? member.iconKey : playerIconKey(member)} />
        <div><b>{name}</b>{notes.map(note => <small key={note}>{note}</small>)}</div>
        <div className={styles.seg}>
          <button type="button" aria-pressed={applied} onClick={() => { if (!applied) targets.toggle(instanceId); }}>Apply</button>
          <button type="button" data-skip aria-pressed={!applied} onClick={() => { if (applied) targets.toggle(instanceId); }}>Skip</button>
        </div>
      </div>;
    })}
    <select aria-label="Add recipient" value="" onChange={event => targets.toggle(Number(event.target.value))}>
      <option value="" disabled>Add target…</option>
      {members.filter(member => !listed.includes(member)).map(member =>
        <option key={member.instanceId} value={member.instanceId}>{memberLabel(member, isGm)}</option>)}
    </select>
    <div className={styles.actions}>
      <button type="button" className={styles.link} onClick={once(targets.dropRecipients)}>Cancel</button>
      <span className={styles.muted} role="status">{ids.length} of {listed.length} affected</span>
      <button type="button" className={styles.primary} disabled={!ids.length} onClick={once(targets.keepRecipients)}>Done</button>
    </div>
  </div>;
}
