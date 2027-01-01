import { createPortal } from "react-dom";
import { useContext, useLayoutEffect, useRef } from "react";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import type { CombatTargets } from "../../../hooks/useCombatTargets.js";
import { NO_ANSWER_NOTICE } from "../../../hooks/useGenericLiveEncounter.js";
import { departedNotice, DraftRecovery, NOT_SENT_NOTICE, RecoveryButton } from "./DraftRecovery.js";
import { HpEditor, preventRepeatedEnter, targetCount, targetName, type HpAction } from "./HpEditor.js";
import { MemberShortcuts, memberSets } from "./MemberShortcuts.js";
import { EffectBoard, pickedName } from "./Effects/useEffectPicker.js";
import { HeldDraft } from "./PlayerActions/PlayerDraftParts.js";
import { UseActionEditor } from "./UseAction/UseActionEditor.js";
import { StatusPicker } from "./Effects/StatusPicker.js";
import { ActionMenu, type ActionMenuItem } from "src/pages/Compendium/components/ActionMenu/ActionMenu.js";
import { KeyHint } from "src/components/KeyboardShortcuts/KeyHint.js";
import styles from "./TargetBar.module.css";

export function TargetToggle({ targets, member, tile }: { targets: CombatTargets; member: DnD5eEntity; tile?: boolean }) {
  const board = useContext(EffectBoard);
  const checked = targets.ids.includes(member.instanceId);
  return (
    <button type="button" className={styles.toggle} role="checkbox" aria-checked={checked}
      data-visible={!!targets.draft || targets.selected.length > 0 || undefined}
      aria-label={`${targets.draft ? "Target" : "Select"}${tile ? " tile" : ""} ${board && !board.viewer.isGm ? member.displayName || member.name : targetName(member)}`}
      disabled={targets.draft?.pending || !targets.allows(member.instanceId)}
      onClick={event => targets.toggle(member.instanceId, event.shiftKey)}>
      {checked ? "✓" : "○"}
    </button>
  );
}

const titles = {
  damage: "Damage", heal: "Heal", setTempHp: "Temp HP", group: "Create group",
  split: "Split out", hide: "Hide", reveal: "Reveal",
};
const draftTitles = { ...titles, correctTempHp: "Temp HP correction", setCurrentHp: "Correction", effect: "Effect", use: "Use" };

/** What a draft is, inside a line of text: "temp HP correction". */
export function draftKind(draft: CombatTargets["draft"]) {
  const title = draft && draftTitles[draft.action];
  return title && title[0].toLowerCase() + title.slice(1);
}

/** "Damage · 3 targets", or the one it is for. Whoever left the board no longer counts. */
function draftName({ action, ids, effect, link }: NonNullable<CombatTargets["draft"]>, members: DnD5eEntity[]) {
  const left = members.filter(member => ids.includes(member.instanceId));
  const name = link?.name ?? pickedName(effect);
  return `${draftTitles[action]}${name ? ` · ${name}` : ""} · ${left.length === 1 ? targetName(left[0]) : targetCount(left.length)}`;
}

const isHpAction = (action: string): action is HpAction =>
  ["damage", "heal", "setTempHp", "correctTempHp", "setCurrentHp"].includes(action);

export function TargetBar({ targets, running }: { targets: CombatTargets; running: boolean }) {
  const { selected, draft } = targets;
  const board = useContext(EffectBoard);
  const gm = board?.viewer.isGm ?? true;
  const panel = targets.gm?.sidePanelElement;
  const editor = useRef<HTMLDivElement>(null);
  const { nomination, held } = targets;
  const effect = draft?.action === "effect" ? board?.editor : undefined;
  /** A hit begun from an effect goes back to it, with the effect's menu open, and one reopened from Activity goes back there. */
  const cancel = () => {
    if (draft?.reopened) return targets.abandon();
    const link = draft?.link;
    targets.cancel();
    if (link?.origin) board?.manage(link.origin.instanceId, link.origin.trigger, link.origin.first, link.applicationId);
  };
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
        !event.target.closest('[data-roster-member], [data-turn-group], [data-encounter-lifecycle], [data-board-hold], [role="dialog"], dialog')) {
        event.preventDefault();
        event.stopPropagation();
        // The second press of a double-click was for the control that opened this draft.
        if (event.detail < 2) dismiss();
      }
    }
    document.addEventListener("click", capture, true);
    return () => document.removeEventListener("click", capture, true);
  });
  const restore = (effect: NonNullable<typeof held>["effect"]) => { if (effect) board?.setEditor(effect); };
  const setAside = !held && draft?.source && <button type="button" className={styles.aside} disabled={draft.pending}
    onClick={() => targets.dismiss(effect, true)}>Set aside</button>;
  const form = board && draft?.action === "effect" ? <StatusPicker key={draft.opening} board={board} targets={targets} aside={setAside} />
    : !draft || !gm || draft.action === "effect" ? null
    : draft.action === "use" ? board && <UseActionEditor key={draft.opening} board={board} targets={targets} />
    : isHpAction(draft.action) ? <HpEditor key={draft.opening} targets={targets} action={draft.action} aside={setAside} cancel={cancel} />
    : <RosterEditor targets={targets} action={draft.action} />;
  const overlay = <div className={styles.overlay} ref={editor} onKeyDown={event => {
    preventRepeatedEnter(event);
    if (event.key === "Escape") {
      event.stopPropagation();
      if (!event.repeat) (draft?.link && !draft.dirty && !draft.failed && !draft.pending ? cancel : dismiss)();
    }
  }}>
    {form}
    {held && draft && <div className={styles.handoff}>
      {draft.blocked && <p role="alert" className={styles.parkNote}>Both drafts have changes. Switch between them, or finish or cancel one to return to the board.</p>}
      <span>Set aside</span><strong>{draftName(held, targets.members)}</strong>
      <button type="button" disabled={draft.pending} onClick={event => {
        if (event.detail > 1) return;
        restore(held.effect);
        targets.swap(effect);
      }}>Switch drafts</button>
    </div>}
  </div>;
  // A player's selection and the action set aside are in the bar at the edge of the board, their HP forms in the side pane.
  if (board && !gm) return draft?.action === "effect" ? <div onKeyDown={preventRepeatedEnter}>{form}<HeldDraft board={board} /></div> : null;
  return (
    <>
      {nomination && <button type="button" onClick={() => targets.nominate(undefined)}>Next source · {nomination.label} ×</button>}
      {held && !draft && <button type="button" ref={targets.resumeButton} className={styles.resume} onKeyDown={preventRepeatedEnter} onClick={event => {
        if (event.detail > 1) return;
        restore(held.effect);
        targets.resume();
      }}>Resume {draftName(held, targets.members)}{held.left?.length ? " · Review targets" : ""}</button>}
      {!selected.length && !draft && gm && running && <div className={styles.hint}>Ctrl / ⌘ or Space to select · Shift for range · Alt-click next source · D Damage · H Heal · U Use · E Effect</div>}
      {draft && gm && running && <div className={styles.reserved} aria-hidden="true" />}
      {selected.length > 0 && <div className={styles.bar} hidden={!!draft} role="group" aria-label="Board selection" onKeyDown={preventRepeatedEnter}>
        <SelectionMenu targets={targets} running={running} />
        {gm && running && (["damage", "heal"] as const).map(action =>
          <button type="button" key={action} onClick={() => targets.begin(action)} aria-keyshortcuts={action === "damage" ? "d" : "h"}>
            <span aria-hidden="true">{action === "damage" ? "− " : "+ "}</span>
            {titles[action]}
            <KeyHint keys={[action === "damage" ? "D" : "H"]} variant="button" />
          </button>)}
        {board && running && <button type="button" aria-keyshortcuts="u" onClick={() => board.start("use")}>
          Use<KeyHint keys={["U"]} variant="button" />
        </button>}
        {board && <button type="button" onClick={() => board.open()} aria-label="Conditions & effects" aria-keyshortcuts="e">
          Effect<KeyHint keys={["E"]} variant="button" />
        </button>}
        <button type="button" title="Clear selection (Esc)" className={styles.clear} onClick={targets.cancel}>Clear<KeyHint keys={["Esc"]} variant="button" /></button>
      </div>}
      {panel && draft?.source ? createPortal(overlay, panel) : form}
    </>
  );
}

/** "3 selected ▾": the count opens everything else the selection can do, so the bar itself stays Damage, Heal, Use, Effect and Clear. */
function SelectionMenu({ targets, running }: { targets: CombatTargets; running: boolean }) {
  const { ids } = targets;
  const pick = (found: DnD5eEntity[]) => () => targets.replace(found.map(member => member.instanceId));
  const sets = memberSets(targets);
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

/** Group, split, hide and reveal: one gesture on the roster, reviewed on the board it was opened on. */
function RosterEditor({ targets, action }: { targets: CombatTargets; action: "group" | "split" | "hide" | "reveal" }) {
  const { ids, missing, draft, members, actions } = targets;
  const field = useRef<HTMLInputElement>(null);
  const apply = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const element = field.current ?? apply.current;
    element?.focus();
    field.current?.select();
  }, []);
  if (!draft || !actions) return null;
  const { input, roller } = draft;
  const stale = targets.outdated;
  const review = stale || draft.failed || missing.length > 0;
  const limit = action === "hide" || action === "reveal" ? 100 : 500;
  const recipients = members.filter(member => ids.includes(member.instanceId));
  const rollerId = roller !== undefined && ids.includes(roller) ? roller : ids[0];
  const invalid = targets.paused || review || !ids.length || ids.length > limit || draft.pending
    || (action === "group" && (!input.trim() || ids.length < 2));

  return (
    <form className={`${styles.bar} ${styles.draft}`} aria-label="Action targets" onKeyDown={preventRepeatedEnter} onSubmit={event => {
      event.preventDefault();
      if (invalid) return;
      void targets.submit((memberIds, expectedVersion, key) => {
        switch (action) {
          case "group": return actions.applyRosterBatch(expectedVersion, [{ type: action, memberIds, name: input.trim(), rollerId }], key);
          case "split": return actions.applyRosterBatch(expectedVersion, [{ type: action, memberIds }], key);
          case "hide":
          case "reveal": return actions.applyRosterBatch(expectedVersion,
            memberIds.map(instanceId => ({ type: "edit", instanceId, hidden: action === "hide" })), key);
        }
      });
    }}>
      <strong aria-live="polite">{titles[action]} <span>· {targetCount(recipients.length)}</span></strong>
      {action === "group" && <>
        <input aria-label="Group name" ref={field} placeholder="Group name" value={input} maxLength={PC_LIMITS.label}
          onChange={event => targets.edit({ input: event.target.value })} disabled={draft.pending} />
        <select aria-label="Initiative roller" value={rollerId ?? ""} disabled={draft.pending}
          onChange={event => targets.edit({ roller: Number(event.target.value) })}>
          {recipients.map(member => <option key={member.instanceId} value={member.instanceId}>{targetName(member)}</option>)}
        </select>
      </>}
      <div className={styles.actions}>
        <MemberShortcuts targets={targets} />
        <select aria-label="Add recipient" value="" disabled={draft.pending}
          onChange={event => targets.toggle(Number(event.target.value))}>
          <option value="" disabled>Add target…</option>
          {members.filter(m => !ids.includes(m.instanceId)).map(member =>
            <option key={member.instanceId} value={member.instanceId}>{targetName(member)}</option>)}
        </select>
        <button type="submit" ref={apply} disabled={invalid} className={styles.apply}>Apply</button>
        <button type="button" disabled={draft.pending} onClick={targets.cancel}>Cancel</button>
      </div>
      {ids.length > limit && <span role="alert">Choose at most {limit} targets.</span>}
      {action === "group" && ids.length < 2 && <span role="alert">Choose at least two members.</span>}
      {review && !draft.pending && <>
        <span role="alert">{draft.unconfirmed ? NO_ANSWER_NOTICE : draft.unsent ? NOT_SENT_NOTICE : missing.length ? departedNotice(targets, targetName)
          : stale ? "Board changed. Review targets before applying."
          : "Action failed. Review before retrying."}</span>
        {draft.unconfirmed ? <DraftRecovery targets={targets} />
          : <RecoveryButton onClick={targets.review}>{missing.length ? "Remove unavailable" : "Use current board"}</RecoveryButton>}
      </>}
      <div className={styles.recipients}>
        {recipients.map(member => <button key={member.instanceId} type="button" disabled={draft.pending}
          aria-label={`Remove ${targetName(member)} from targets`} onClick={() => targets.toggle(member.instanceId)}>
          {targetName(member)} ×
        </button>)}
      </div>
    </form>
  );
}
