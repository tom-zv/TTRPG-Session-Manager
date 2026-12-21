import { createPortal } from "react-dom";
import { useReviewedHit } from "./useReviewedHit.js";
import type { DamageEdits } from "./damageDraft.js";
import { DamageFields } from "./DamageFields.js";
import { useState, useContext, useLayoutEffect, useRef, type KeyboardEvent } from "react";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import type { CombatTargets } from "../../../hooks/useCombatTargets.js";
import { AmountField } from "./AmountField.js";
import { parseAmount } from "./amount.js";
import { NO_ANSWER_NOTICE } from "../../../hooks/useGenericLiveEncounter.js";
import { DraftRecovery, NOT_SENT_NOTICE } from "./DraftRecovery.js";
import { EffectBoard } from "./Effects/useEffectPicker.js";
import { StatusPicker } from "./Effects/StatusPicker.js";
import { ActionMenu, type ActionMenuItem } from "src/pages/Compendium/components/ActionMenu/ActionMenu.js";
import { KeyHint } from "src/components/KeyboardShortcuts/KeyHint.js";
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
    { name: "Same creature", members: members.filter(m => m === anchor ||
      // For a player a disguised copy matches only itself, from either side.
      (m.templateId === anchor?.templateId && !m.identity?.disguised && !anchor.identity?.disguised)) },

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
  const panel = targets.gm?.sidePanelElement;
  const editor = useRef<HTMLDivElement>(null);
  const { nomination, held } = targets;
  const effect = draft?.action === "effect" ? board?.editor : undefined;
  const dismiss = () => targets.dismiss(effect);
  useLayoutEffect(() => {
    if (!targets.gm || !running) return;
    function capture(event: MouseEvent) {
      if (!(event.target instanceof Element)) return;
      if (!panel?.closest("[data-gm-board]")?.contains(event.target)) return;
      if (event.target.closest("[data-tools]")) return;
      const row = event.target.closest<HTMLElement>("[data-roster-member]");
      if (!draft && event.altKey && row) {
        event.preventDefault();
        event.stopPropagation();
        targets.nominate(Number(row.dataset.rosterMember));
      } else if (draft?.source && !editor.current?.contains(event.target) &&
        !event.target.closest('[data-roster-member], [data-turn-group], [data-encounter-lifecycle], [role="dialog"], dialog')) {
        event.preventDefault();
        event.stopPropagation();
        dismiss();
      }
    }
    document.addEventListener("click", capture, true);
    return () => document.removeEventListener("click", capture, true);
  });
  const form = board && draft?.action === "effect" ? <StatusPicker key={targets.scope} board={board} targets={targets} />
    : draft && draft.action !== "effect" && draft.action !== "setCurrentHp" && gm ? <TargetEditor targets={targets} action={draft.action} /> : null;
  const overlay = <div className={styles.overlay} ref={editor} onKeyDown={event => {
    if (event.key === "Escape") {
      event.stopPropagation();
      if (!event.repeat) dismiss();
    }
  }}>
    {form}
    {draft?.blocked && <p role="alert">Finish or cancel this action before setting another aside.</p>}
    {held ? <span>On hold · {held.action} · {held.ids.length} targets</span>
      : <button type="button" disabled={draft?.pending} onClick={() => targets.dismiss(effect, true)}>Set aside</button>}
  </div>;
  return (
    <>
      {nomination && <button type="button" onClick={() => targets.nominate(undefined)}>Next source · {nomination.label} ×</button>}
      {held && !draft && <button type="button" onClick={() => {
        if (held.effect) board?.setEditor(held.effect);
        targets.resume();
      }}>Resume {held.action} · {held.ids.length} targets</button>}
      {!selected.length && !draft && gm && running && <div className={styles.hint}>Ctrl / ⌘ or Space to select · Shift for range · Alt-click next source · D Damage · H Heal · E Effect</div>}
      {draft && gm && running && <div className={styles.reserved} aria-hidden="true" />}
      {selected.length > 0 && <div className={styles.bar} hidden={!!draft} role="group" aria-label="Board selection" onKeyDown={preventRepeatedEnter}>
        {gm ? <SelectionMenu targets={targets} running={running} />
          : <><strong>{selected.length} selected</strong><Shortcuts targets={targets} /></>}
        {gm && running && (["damage", "heal"] as const).map(action =>
          <button type="button" key={action} onClick={() => targets.begin(action)} aria-keyshortcuts={action === "damage" ? "d" : "h"}>
            <span aria-hidden="true">{action === "damage" ? "− " : "+ "}</span>
            {titles[action]}
            <KeyHint keys={[action === "damage" ? "D" : "H"]} variant="button" />
          </button>)}
        {board && <button type="button" onClick={() => board.open()} aria-label="Conditions & effects" aria-keyshortcuts="e">
          Effect<KeyHint keys={["E"]} variant="button" />
        </button>}
        <button type="button" title="Clear selection (Esc)" className={styles.clear} onClick={targets.cancel}>Clear<KeyHint keys={["Esc"]} variant="button" /></button>
      </div>}
      {panel && draft?.source ? createPortal(overlay, panel) : form}
    </>
  );
}

/** "3 selected ▾": the count opens everything else the selection can do, so the bar itself stays Damage, Heal, Effect and Clear. */
function SelectionMenu({ targets, running }: { targets: CombatTargets; running: boolean }) {
  const { ids, members } = targets;
  const anchor = members.find(member => member.instanceId === ids.at(-1));
  const pick = (found: DnD5eEntity[]) => () => targets.replace(found.map(member => member.instanceId));
  const sets = [
    { name: "Party + allies", members: members.filter(m => m.affiliation === "party" || m.affiliation === "ally") },
    { name: "Enemies", members: members.filter(m => m.affiliation === "enemy") },
    { name: "Same creature", members: members.filter(m => m === anchor ||
      (m.templateId === anchor?.templateId && !m.identity?.disguised && !anchor.identity?.disguised)) },
  ];
  const items: ActionMenuItem[] = [
    ...sets.map((set, index) => ({ label: `Select ${set.name.toLowerCase()}`, sectionLabel: index === 0 ? "Select" : undefined,
      disabled: !set.members.length, onSelect: pick(set.members) })),
    ...(running ? [{ label: titles.setTempHp, sectionLabel: "Selection", onSelect: () => targets.begin("setTempHp") }] : []),
    ...(["group", "split", "hide", "reveal"] as const).map((action, index) => ({
      label: titles[action], sectionLabel: index === 0 ? "Members" : undefined, onSelect: () => targets.begin(action) })),
  ];
  return (
    <ActionMenu floating label={`${ids.length} selected`} items={items} triggerClassName={styles.count}
      icon={<><span>{ids.length} selected</span> <span aria-hidden="true">▾</span></>} />
  );
}

function TargetEditor({ targets, action }: { targets: CombatTargets; action: keyof typeof titles }) {
  const { ids, missing, draft, members, actions, actionSource } = targets;
  const field = useRef<HTMLInputElement>(null);
  const apply = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const element = field.current ?? apply.current;
    element?.focus();
    field.current?.select();
  }, []);

  const { gm, sourceOption } = targets;
  const [search, setSearch] = useState<string>();
  const { preview, hit, changed, facts } = useReviewedHit(targets);
  const [before, setBefore] = useState<DamageEdits>();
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
  const invalid = !!before || changed.length > 0 || (action === "damage" && !hit?.request)
    || (hp && !!gm && (!sourceOption || gm.advancing || search !== undefined))
    || review || invalidAmount || !ids.length || ids.length > limit || draft.pending
    || (action === "group" && (!input.trim() || ids.length < 2));

  return (
    <form className={hp ? styles.hp : `${styles.bar} ${styles.draft}`} aria-label="Action targets" onKeyDown={preventRepeatedEnter} onSubmit={event => {
      event.preventDefault();
      if (invalid) return;
      const amount = parsed ?? 0;
      void targets.submit((memberIds, expectedVersion) => {
        switch (action) {
          case "damage": return hit?.request ? actions.hp.reviewDamage(hit.request, targets.version) : Promise.resolve(false);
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
      <strong aria-live="polite">{titles[action]} <span>· {ids.length} targets</span></strong>
      {hp && gm && !before && <>
        <button type="button" className={styles.source} disabled={draft.pending} onClick={() => setSearch("")}>
          Source <span>· {sourceOption?.label ?? "Unavailable"}</span>
        </button>
        {!sourceOption && <span role="alert">Source unavailable. Choose another source.</span>}
        {actionSource.kind === "unknown" && <span>Choose an attacker or leave unattributed.</span>}
        {draft.turn !== undefined && draft.turn !== targets.turn && <span>Turn changed · {gm.turnName}. Keeping {sourceOption?.label}.</span>}
        {search !== undefined && <div className={styles.lookup} onKeyDown={event => {
          if (event.key === "Escape") {
            event.stopPropagation();
            setSearch(undefined);
            field.current?.focus();
          }
        }}>
          <input aria-label="Search sources" placeholder="Find source…" autoFocus value={search} onChange={event => setSearch(event.target.value)} />
          <div className={styles.options}>
            {gm.options.filter(option => option.label.toLowerCase().includes(search.toLowerCase())).map(option =>
              <button type="button" key={option.key} onClick={() => {
                targets.edit({ source: option.source, guard: undefined, damage: { ...draft.damage, answers: {} } });
                setSearch(undefined);
                field.current?.focus();
              }}>{option.label}</button>)}
          </div>
        </div>}
      </>}
      {hp && !before && <AmountField aria-label="Target amount" ref={field} amount={parsed}
        placeholder="Amount" value={input} onChange={event => targets.edit({ input: event.target.value, damage: { ...draft.damage, answers: {} } })}
        disabled={draft.pending} />}
      {!!changed.length && <div role="alert">
        Defenses changed · {recipients.filter(m => changed.includes(m.instanceId)).map(label).join(", ")}
        <button type="button" onClick={() => targets.rememberFacts(facts)}>Use updated defenses</button>
      </div>}
      {hit && <DamageFields targets={targets} hit={hit} before={before} setBefore={setBefore} />}
      {action === "damage" && sourceOption && !hit && !review && !!ids.length && <span role="status">
        {(gm?.runId === undefined || preview.status === "failed" && preview.reason === "run") &&
          <button type="button" onClick={gm?.retryRun}>Refresh combat</button>}
        {preview.status === "failed" ? preview.error.message : "Checking defenses…"}
        {(preview.status === "ready" || preview.status === "failed" && !["access", "session", "run"].includes(preview.reason)) &&
          <button type="button" onClick={preview.refresh}>Refresh defenses</button>}
      </span>}
      {action === "group" && <>
        <input aria-label="Group name" ref={field} placeholder="Group name" value={input} maxLength={PC_LIMITS.label}
          onChange={event => targets.edit({ input: event.target.value })} disabled={draft.pending} />
        <select aria-label="Initiative roller" value={rollerId ?? ""} disabled={draft.pending}
          onChange={event => targets.edit({ roller: Number(event.target.value) })}>
          {recipients.map(member => <option key={member.instanceId} value={member.instanceId}>{label(member)}</option>)}
        </select>
      </>}
      {(!before || !hit) && <>
        <div className={styles.actions}>
          <Shortcuts targets={targets} />
          <select aria-label="Add recipient" value="" disabled={draft.pending}
            onChange={event => targets.toggle(Number(event.target.value))}>
            <option value="" disabled>Add target…</option>
            {members.filter(m => !ids.includes(m.instanceId)).map(member =>
              <option key={member.instanceId} value={member.instanceId}>{label(member)}</option>)}
          </select>
          <button type="submit" ref={apply} disabled={invalid} className={styles.apply}>
            {draft.turn !== undefined && draft.turn !== targets.turn && sourceOption && hp ? `Apply as ${sourceOption.label}` : "Apply"}
          </button>
          <button type="button" disabled={draft.pending} onClick={targets.cancel}>Cancel</button>
        </div>
        {ids.length > limit && <span role="alert">Choose at most {limit} targets.</span>}
        {action === "group" && ids.length < 2 && <span role="alert">Choose at least two members.</span>}
        {review && !draft.pending && <>
          <span role="alert">{draft.unconfirmed ? NO_ANSWER_NOTICE : draft.unsent ? NOT_SENT_NOTICE : missing.length ? `No longer eligible: ${missing.map(id => "#" + id).join(", ")}.`
            : stale ? "Board changed. Review targets before applying."
            : "Action failed. Review before retrying."}</span>
          {draft.unconfirmed ? <DraftRecovery targets={targets} />
            : <button type="button" onClick={targets.review}>{missing.length ? "Remove unavailable" : "Use current board"}</button>}
        </>}
        <div className={styles.recipients}>
          {recipients.map(member => <button key={member.instanceId} type="button" disabled={draft.pending}
            aria-label={`Remove ${label(member)} from targets`} onClick={() => targets.toggle(member.instanceId)}>
            {label(member)}{action === "setTempHp" && ` (+${member.tempHp})`} ×
          </button>)}
        </div>
      </>}
    </form>
  );
}
