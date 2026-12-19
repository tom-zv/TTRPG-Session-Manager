import { useContext, useLayoutEffect, useRef, type KeyboardEvent } from "react";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import type { CombatTargets } from "../../../hooks/useCombatTargets.js";
import { AmountField } from "./AmountField.js";
import { parseAmount } from "./amount.js";
import { NO_ANSWER_NOTICE } from "../../../hooks/useGenericLiveEncounter.js";
import { EffectBoard } from "./Effects/useEffectPicker.js";
import { StatusPicker } from "./Effects/StatusPicker.js";
import styles from "./TargetBar.module.css";

const label = (member: DnD5eEntity) => member.privateLabel || member.displayName || member.name;

export function TargetToggle({ targets, member, tile }: { targets: CombatTargets; member: DnD5eEntity; tile?: boolean }) {
  const board = useContext(EffectBoard);
  const checked = targets.ids.includes(member.instanceId);
  return (
    <button type="button" className={styles.toggle} role="checkbox" aria-checked={checked}
      data-visible={!!targets.draft || targets.selected.length > 0 || undefined}
      aria-label={`${targets.draft ? "Target" : "Select"}${tile ? " tile" : ""} ${board && !board.viewer.isGm ? member.displayName || member.name : label(member)}`}
      disabled={targets.draft?.pending}
      onClick={event => targets.toggle(member.instanceId, event.shiftKey)}>
      {checked ? "✓" : "○"}
    </button>
  );
}

function Shortcuts({ targets }: { targets: CombatTargets }) {
  const { ids, members } = targets;
  const anchor = members.find(member => member.instanceId === ids.at(-1));
  const sets = [
    { name: "Party + allies", members: members.filter(m => m.affiliation === "party" || m.affiliation === "ally") },
    { name: "Enemies", members: members.filter(m => m.affiliation === "enemy") },
    { name: "Same creature", members: members.filter(m => m.templateId === anchor?.templateId) },
    { name: "All eligible", members },
  ];
  return (
    <select aria-label="Selection shortcuts" value="" disabled={targets.draft?.pending}
      onChange={event => targets.replace(sets[Number(event.target.value)].members.map(m => m.instanceId))}>
      <option value="" disabled>Select…</option>
      {sets.map((set, i) => <option key={set.name} value={i} disabled={!set.members.length}>{set.name}</option>)}
    </select>
  );
}

const titles = {
  damage: "Damage", heal: "Heal", setTempHp: "Temp HP", group: "Create group",
  split: "Split out", hide: "Hide", reveal: "Reveal",
};

function preventRepeatedEnter(event: KeyboardEvent) {
  if (event.key === "Enter" && event.repeat) event.preventDefault();
}

export function TargetBar({ targets, running }: { targets: CombatTargets; running: boolean }) {
  const { selected, draft } = targets;
  const board = useContext(EffectBoard);
  const gm = board?.viewer.isGm ?? true;
  if (!selected.length && !draft) return null;
  return (
    <>
      <div className={styles.bar} hidden={!!draft} role="group" aria-label="Board selection" onKeyDown={preventRepeatedEnter}>
        <strong>{selected.length} selected</strong>
        <Shortcuts targets={targets} />
        {gm && running && (["damage", "heal", "setTempHp"] as const).map(action =>
          <button type="button" key={action} onClick={() => targets.begin(action)}>{titles[action]}</button>)}
        {board && <button type="button" onClick={() => board.open()}>Conditions &amp; effects</button>}
        {gm && <select value="" aria-label="Member actions" onChange={event => {
          const action = event.target.value;
          if (action === "group" || action === "split" || action === "hide" || action === "reveal") targets.begin(action);
        }}>
          <option value="" disabled>Members…</option>
          {(["group", "split", "hide", "reveal"] as const).map(action =>
            <option value={action} key={action}>{titles[action]}</option>)}
        </select>}
        <button type="button" onClick={targets.cancel}>Clear</button>
      </div>
      {board && draft?.action === "effect" && <StatusPicker key={targets.scope} board={board} targets={targets} />}
      {draft && draft.action !== "effect" && <TargetEditor targets={targets} action={draft.action} />}
    </>
  );
}

function TargetEditor({ targets, action }: { targets: CombatTargets; action: keyof typeof titles }) {
  const { ids, missing, draft, members, actions, actionSource, guardedDamageTargetId } = targets;
  const field = useRef<HTMLInputElement>(null);
  const apply = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const element = field.current ?? apply.current;
    element?.focus();
    field.current?.select();
  }, []);

  if (!draft || !actions) return null;
  const { input, roller } = draft;
  const hp = action === "damage" || action === "heal" || action === "setTempHp";
  const parsed = hp ? parseAmount(input, action === "setTempHp") : null;
  const invalidAmount = hp && parsed === null;
  const stale = action !== "damage" && action !== "heal" && draft.version !== targets.version;
  const review = stale || draft.failed || missing.length > 0;
  const limit = action === "hide" || action === "reveal" ? 100 : 500;
  const recipients = members.filter(member => ids.includes(member.instanceId));
  const rollerId = roller !== undefined && ids.includes(roller) ? roller : ids[0];
  const invalid = review || invalidAmount || !ids.length || ids.length > limit || draft.pending
    || (action === "group" && (!input.trim() || ids.length < 2));

  return (
    <form className={`${styles.bar} ${styles.draft}`} aria-label="Action targets" onKeyDown={preventRepeatedEnter} onSubmit={event => {
      event.preventDefault();
      if (invalid) return;
      const amount = parsed ?? 0;
      void targets.submit((memberIds, expectedVersion) => {
        switch (action) {
          case "damage": return actions.hp.applyBatch(memberIds, { type: action, actionSource, amount, guardedDamageTargetId });
          case "heal": return actions.hp.applyBatch(memberIds, { type: action, actionSource, amount });
          case "setTempHp": return actions.hp.applyBatch(memberIds, { type: action, actionSource, tempHp: amount, expectedVersion });
          case "group": return actions.applyRosterBatch(expectedVersion, [{ type: action, memberIds, name: input.trim(), rollerId }]);
          case "split": return actions.applyRosterBatch(expectedVersion, [{ type: action, memberIds }]);
          case "hide":
          case "reveal": return actions.applyRosterBatch(expectedVersion,
            memberIds.map(instanceId => ({ type: "edit", instanceId, hidden: action === "hide" })));
        }
      });
    }}>
      <strong aria-live="polite">{titles[action]} · {ids.length} targets</strong>
      {hp && <AmountField aria-label="Target amount" ref={field} amount={parsed}
        placeholder="Amount" value={input} onChange={event => targets.edit({ input: event.target.value })}
        disabled={draft.pending} />}
      {action === "group" && <>
        <input aria-label="Group name" ref={field} placeholder="Group name" value={input} maxLength={PC_LIMITS.label}
          onChange={event => targets.edit({ input: event.target.value })} disabled={draft.pending} />
        <select aria-label="Initiative roller" value={rollerId ?? ""} disabled={draft.pending}
          onChange={event => targets.edit({ roller: Number(event.target.value) })}>
          {recipients.map(member => <option key={member.instanceId} value={member.instanceId}>{label(member)}</option>)}
        </select>
      </>}
      <Shortcuts targets={targets} />
      <select aria-label="Add recipient" value="" disabled={draft.pending}
        onChange={event => targets.toggle(Number(event.target.value))}>
        <option value="" disabled>Add target…</option>
        {members.filter(m => !ids.includes(m.instanceId)).map(member =>
          <option key={member.instanceId} value={member.instanceId}>{label(member)}</option>)}
      </select>
      <button type="submit" ref={apply} disabled={invalid} className={styles.apply}>Apply</button>
      <button type="button" disabled={draft.pending} onClick={targets.cancel}>Cancel</button>
      {ids.length > limit && <span role="alert">Choose at most {limit} targets.</span>}
      {action === "group" && ids.length < 2 && <span role="alert">Choose at least two members.</span>}
      {review && !draft.pending && <>
        <span role="alert">{missing.length ? `No longer eligible: ${missing.map(id => "#" + id).join(", ")}.`
          : stale ? "Board changed. Review targets before applying."
          : draft.unconfirmed ? NO_ANSWER_NOTICE : "Action failed. Review before retrying."}</span>
        <button type="button" onClick={targets.review}>{missing.length ? "Remove unavailable" : "Use current board"}</button>
      </>}
      <div className={styles.recipients}>
        {recipients.map(member => <button key={member.instanceId} type="button" disabled={draft.pending}
          aria-label={`Remove ${label(member)} from targets`} onClick={() => targets.toggle(member.instanceId)}>
          {label(member)}{action === "setTempHp" && ` (+${member.tempHp})`} ×
        </button>)}
      </div>
    </form>
  );
}
