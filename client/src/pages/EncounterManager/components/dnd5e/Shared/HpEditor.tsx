import { isSpent } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { applyDamage, fullHpOf, type DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { KeyHint } from "src/components/KeyboardShortcuts/KeyHint.js";
import type { CombatTargets } from "../../../hooks/useCombatTargets.js";
import { NO_ANSWER_NOTICE } from "../../../hooks/useGenericLiveEncounter.js";
import { AmountField } from "./AmountField.js";
import { parseAmount } from "./amount.js";
import { DamageFields } from "./DamageFields.js";
import { PrintedFields } from "./PrintedFields.js";
import { printedEdits } from "./printedDamage.js";
import { DraftRecovery, lostNotice, NOT_SENT_NOTICE } from "./DraftRecovery.js";
import { effectSkips, HitOrigin, linkEnded, recordedHit } from "./LinkedHit.js";
import { reopenedNoun, ReopenedNotes } from "./ReopenedNotes.js";
import { MemberShortcuts } from "./MemberShortcuts.js";
import { useReviewedHit } from "./useReviewedHit.js";
import { isExactAction, isTempAction, planVitals, vitalsKey, type Vitals, type VitalsAction, type VitalsRow } from "./vitalsDraft.js";
import styles from "./TargetBar.module.css";

export type HpAction = "damage" | VitalsAction;
export const targetName = (member: DnD5eEntity) => member.privateLabel || member.displayName || member.name;
export const targetCount = (count: number) => `${count} ${count === 1 ? "target" : "targets"}`;

export function preventRepeatedEnter(event: KeyboardEvent) {
  if (event.key === "Enter" && event.repeat) event.preventDefault();
}
/** The second press of a double-click was meant for what stood there before the first. */
export function preventSecondPress(event: MouseEvent) {
  if (event.detail > 1) event.preventDefault();
}

const titles: Record<HpAction, string> = {
  damage: "Damage", heal: "Heal", setTempHp: "Temporary HP", correctTempHp: "Correct temporary HP", setCurrentHp: "Correct HP",
};
const amountLabels: Record<Exclude<HpAction, "damage">, string> = {
  heal: "Healing amount", setTempHp: "Set temporary HP to", correctTempHp: "Set temporary HP to", setCurrentHp: "Set current HP to",
};
const help: Partial<Record<HpAction, string>> = {
  setTempHp: "Replaces the current amount. Enter 0 to clear.",
  correctTempHp: "Exact correction · No grant is recorded in statistics.",
  setCurrentHp: "Exact value · No damage or healing credit.",
};

const vitalsText = (vitals: Vitals) => `${vitals.currentHp}/${fullHpOf(vitals)} HP${vitals.tempHp ? ` + ${vitals.tempHp} temp` : ""}`;

/** The GM's one editor for Damage, Heal, Temporary HP and the exact corrections. Only its submit button sends. */
export function HpEditor({ targets, action, aside, cancel = targets.cancel }: {
  targets: CombatTargets; action: HpAction; aside?: ReactNode;
  /** Where Cancel leads when that is not the board. */
  cancel?: () => void;
}) {
  const { ids, missing, draft, members, actions, actionSource, gm, sourceOption } = targets;
  const field = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const [options, setOptions] = useState(false);
  const searching = draft?.search !== undefined;
  const { preview, hit, checking, changed, facts } = useReviewedHit(targets);
  // Only the GM enters or leaves a view. What happens on the board changes what it shows, never where the keyboard is.
  const before = action === "damage" ? draft?.before : undefined;
  const view = searching ? "source" : before ? "adjust" : "form";
  // A printed action keeps a field for each damage type until one amount is typed instead of them.
  const printed = draft?.printed?.fields.length && !draft.damage?.resolved ? draft.printed : undefined;
  const byType = !!printed;
  useLayoutEffect(() => {
    if (view === "form") {
      field.current?.focus({ preventScroll: true });
      field.current?.select();
    } else if (view === "adjust") form.current?.querySelector<HTMLElement>("[data-done]")?.focus({ preventScroll: true });
  }, [view, action, byType]);
  // The effect view this hit was begun in gives the keyboard back to its opener after it is gone. This comes right after that.
  const linked = !!draft?.link;
  useEffect(() => {
    if (!linked) return;
    const arrive = setTimeout(() => (field.current ?? form.current?.querySelector<HTMLElement>("[data-done]"))?.focus({ preventScroll: true }), 0);
    return () => clearTimeout(arrive);
  }, [linked]);
  // A recovery button leaves with the problem it solved, and the choice for a last target with the answer it asked for.
  // The keyboard goes on from the amount.
  const again = draft?.action === "damage" ? members.filter(({ instanceId: id }) =>
    ids.includes(id) && draft.again?.includes(id) && draft.damage?.shares?.[id] !== "zero") : [];
  const blocked = again.length > 0 || !!draft?.failed || changed.length > 0 || missing.length > 0 || targets.outdated;
  const recovering = useRef(false);
  useEffect(() => {
    if (blocked || !recovering.current) return;
    recovering.current = false;
    if (document.activeElement !== document.body) return;
    (view === "form" ? field.current : form.current?.querySelector<HTMLElement>("[data-done]"))?.focus({ preventScroll: true });
  });
  const recover = () => { recovering.current = true; };
  if (!draft || !actions) return null;

  const damage = action === "damage";
  const temp = isTempAction(action), exact = isExactAction(action);
  const recipients = members.filter(member => ids.includes(member.instanceId));
  const plan = damage ? undefined : planVitals(action, draft.input, recipients, draft);
  const amount = damage ? parseAmount(draft.input) : plan!.amount;
  const credited = !exact && !(action === "setTempHp" && amount === 0);
  const turned = draft.turn !== undefined && draft.turn !== targets.turn;
  const creditElsewhere = turned && credited && !draft.link && !!sourceOption && sourceOption.key !== targets.defaultSource?.key;
  const stale = exact && targets.outdated;
  const review = stale || !!draft.failed || missing.length > 0;
  const reviewing = !!plan && !!plan.risky.length && !plan.confirmed;
  const invalid = targets.paused || searching || !!before || changed.length > 0 || again.length > 0 || (damage ? !hit?.request : !plan!.sent.length)
    || (credited && !sourceOption) || !!gm?.advancing || review || amount === null || !ids.length || ids.length > 500 || !!draft.pending;
  const { enter, restart, decide } = targets;
  const name = recipients.length === 1 ? targetName(recipients[0]) : targetCount(recipients.length);
  const closeSearch = () => targets.show({ search: undefined });

  const submitLabel = () => {
    if (plan?.risky.length) return plan.confirmed ? "Confirm change" : "Review change";
    const verb = damage ? "Apply damage" : action === "heal" ? "Heal" : action === "correctTempHp" ? "Correct temp HP"
      : action === "setCurrentHp" ? "Set HP" : amount === 0 ? "Clear temp HP" : "Set temp HP";
    const as = creditElsewhere ? ` as ${sourceOption.label}` : "";
    return `${verb}${as}${plan && plan.rows.length > 1 ? ` · ${plan.sent.length} of ${plan.rows.length}` : ""}`;
  };

  // What happened to the recipients since this draft was opened, with the outcome on the HP they have now.
  const moved = recipients.flatMap(member => {
    const id = member.instanceId;
    const was = draft.hp?.get(id);
    const row = plan?.rows.find(entry => entry.id === id);
    const again = !!draft.lapsed?.includes(id) && !!row && (row.protect || row.risky);
    if (!(was && vitalsKey(was) !== vitalsKey(member)) && !again) return [];
    const result = hit?.rows.find(entry => entry.id === id)?.result;
    // Whoever the board has a record for takes nothing more from this hit.
    const told = targets.linked?.settled.some(row => row.instanceId === id);
    const dealt = !told && result?.status === "damage" ? result.amount : undefined;
    const after = dealt === undefined ? undefined : applyDamage(member, dealt).currentHp;
    return [`${targetName(member)} · ${was ? `${vitalsText(was)} → ` : ""}${vitalsText(member)}${after !== undefined && hit?.valid ? ` · After hit ${after} HP` : ""}${again ? " · Your choice was cleared, choose again" : ""}`];
  });

  const hint = !plan ? "" : amount === null ? draft.input ? "Enter a valid whole amount." : ""
    : !plan.sent.length ? plan.rows.some(row => row.protect) ? `Choose ${amount === 0 ? "Clear" : "Replace"} to lower temporary HP.`
      : plan.rows.length ? "No HP values would change." : ""
    : [
      plan.risky.some(row => row.crosses) && (amount === 0 ? "Setting HP to zero may cause a down, kill or burial." : "Restoring positive HP records a revival."),
      temp && plan.risky.length > 0 && "This clears temporary HP for the indicated targets.",
    ].filter(Boolean).join(" ");

  const lostSource = credited && !sourceOption && <p role="alert">Source unavailable. Choose another source.</p>;
  const defensesChanged = !!changed.length && <div role="alert" className={styles.alert} onClick={recover}>
    Defenses changed · {recipients.filter(m => changed.includes(m.instanceId)).map(targetName).join(", ")}{" "}
    <button type="button" className={styles.secondary} onClick={() => targets.rememberFacts(facts)}>Use updated defenses</button>
  </div>;
  const unkept = again.length > 0 && !review && <div role="alert" className={styles.alert} onClick={recover}>
    Your final amount for {again.map(targetName).join(", ")} could not be kept. {draft.damage?.resolved ? "Choose a share" : "Set it again"} in Adjust damage.{" "}
    <button type="button" className={styles.secondary} onClick={targets.settleAgain}>Use the calculated damage</button>
  </div>;
  const checkingDefenses = damage && sourceOption && checking && !review && !!ids.length && <div role="status" className={styles.alert}>
    {preview.status === "failed" ? preview.error.message : "Checking defenses…"}{" "}
    {(gm?.runId === undefined || preview.status === "failed" && preview.reason === "run") &&
      <button type="button" className={styles.secondary} onClick={gm?.retryRun}>Refresh combat</button>}
    {(preview.status === "ready" || preview.status === "failed" && !["access", "session", "run"].includes(preview.reason)) &&
      <button type="button" className={styles.secondary} onClick={preview.refresh}>Refresh defenses</button>}
  </div>;
  const recorded = recordedHit(targets);
  const over = !draft.failed && linkEnded(targets);
  // Nothing is left to enter or to send, so only what was recorded is shown.
  if (recorded?.whole) return <div role="region" aria-label="Recorded hit" className={`${styles.hp} ${styles.result}`}>
    <header className={styles.head}><h2>{titles[action]}</h2></header>
    <HitOrigin targets={targets} />
    <div role="status" className={styles.recorded}><b>Already recorded</b> {recorded.text}</div>
    <div><button type="button" className={styles.secondary} autoFocus onClick={targets.cancel}>Close</button></div>
  </div>;
  const leave = draft.reopened ? targets.abandon : targets.cancel;
  const reviewLabel = !missing.length ? "Use current board" : draft.link ? `Review ${name}` : "Remove unavailable";
  const recovery = over ? <div role="alert" className={styles.alert}>
    {over}{" "}<button type="button" className={styles.secondary} onClick={leave}>Close</button>
  </div> : review && !draft.pending && <div role="alert" className={styles.alert} onClick={recover}>
    {draft.unconfirmed ? NO_ANSWER_NOTICE : draft.unsent ? NOT_SENT_NOTICE : missing.length ? lostNotice(targets, targetName)
      : stale ? "Board changed. Review targets before applying."
      : "Action failed. Review before retrying."}{" "}
    {draft.unconfirmed ? <DraftRecovery targets={targets} />
      : draft.link && !ids.length ? <button type="button" className={styles.secondary} onClick={leave}>Close</button>
      : <button type="button" className={styles.secondary} onClick={targets.review}>{reviewLabel}</button>}
  </div>;

  const skipped = damage && !review ? effectSkips(targets, hit, draft.input) : undefined;
  /** Nobody takes anything, so the turn is settled without a hit. */
  const settleNothing = () => void targets.submit((_, __, key) => actions.effects.apply(targets.version, { type: "noDamage",
    dueId: draft.link!.dueId!, recipientIds: skipped!.nobody!.map(({ id }) => id) }, key));

  function send() {
    void targets.submit((memberIds, expectedVersion, key) => {
      if (damage) return hit?.request ? actions!.hp.reviewDamage(hit.request, targets.version, key) : Promise.resolve(false);
      const chosen = memberIds.filter(id => plan!.sent.some(row => row.id === id));
      const value = plan!.amount!;
      switch (action) {
        case "heal": return actions!.hp.applyBatch(chosen, { type: "heal", actionSource, amount: value }, key);
        // Worked out on this board, balance by balance, so it is sent for this board.
        case "setTempHp": return actions!.hp.applyBatch(chosen, { type: "setTempHp", actionSource, tempHp: value, expectedVersion: targets.version }, key);
        case "correctTempHp": return actions!.hp.applyBatch(chosen, { type: "correctTempHp", actionSource, tempHp: value, expectedVersion }, key);
        case "setCurrentHp": return actions!.hp.correctHp(plan!.sent.filter(({ id }) => chosen.includes(id)).map(({ id, after, raisedTo }) => ({ id, hp: after, maxHp: raisedTo })), expectedVersion, key);
      }
    });
  }

  return (
    <form ref={form} className={styles.hp} aria-label="Action targets" onClickCapture={event => {
      // A printed number is often double-clicked, and the second press lands on whatever this form put there.
      if (!draft.printed || event.detail < 2 || !(event.target as Element).closest("button, summary")) return;
      event.preventDefault();
      event.stopPropagation();
    }} onKeyDown={event => {
      preventRepeatedEnter(event);
      if (event.key !== "Escape" || event.defaultPrevented) return;
      // Escape leaves the innermost view first.
      if (searching) {
        event.stopPropagation();
        closeSearch();
      } else if (options) {
        event.stopPropagation();
        setOptions(false);
        field.current?.focus();
      }
    }} onSubmit={event => {
      event.preventDefault();
      if (invalid) return;
      if (reviewing) decide(plan!.risky.map(row => row.id), { reviewed: true });
      else send();
    }}>
      <header className={styles.head}>
        <h2 aria-live="polite">{searching ? "Source for this action" : before ? recipients.length > 1 ? "Damage by target" : "Adjust damage" : titles[action]}{" "}
          {view === "form" && <span title={name}>{name}</span>}</h2>
        {view === "form" && draft.reopened && <small className={styles.reopened}>Original {reopenedNoun(action)} undone</small>}
        {view === "form" && (damage || temp) && <button type="button" className={styles.more} disabled={draft.pending}
          aria-label={damage ? "Damage options" : "Temporary HP options"} aria-expanded={options} onClick={() => setOptions(open => !open)}>•••</button>}
      </header>
      {options && view === "form" && <div className={styles.morePanel}>
        {damage ? <button type="button" className={styles.option} onClick={() => {
          setOptions(false);
          restart({ damage: { resolved: !draft.damage?.resolved } });
          field.current?.focus();
        }}>{draft.damage?.resolved ? "Use rolled damage" : "Use already-resolved damage"}</button>
          : temp && <button type="button" className={styles.option} onClick={() => {
            setOptions(false);
            targets.switchTo(action === "correctTempHp" ? "setTempHp" : "correctTempHp");
          }}>{action === "correctTempHp" ? "Return to temporary HP grant" : "Correct temporary HP without credit…"}</button>}
      </div>}

      {searching && gm && <SourcePicker targets={targets} close={closeSearch} />}

      {view === "form" && <>
        {(turned || moved.length > 0 || draft.link?.moved) && <div className={styles.changeNote} role="status">
          {draft.link?.moved && <div>{draft.link.name} comes from somebody else now. Check the source.</div>}
          {turned && <div>{draft.turnName === gm?.turnName ? "Turn changed." : `Turn moved${draft.turnName ? ` from ${draft.turnName}` : ""} to ${gm?.turnName || "the next turn"}.`}{credited && sourceOption ? ` Keeping ${sourceOption.label}.` : ""}</div>}
          {moved.length > 2 ? <details><summary>{moved.length} targets changed HP · Details</summary>{moved.map(line => <div key={line}>{line}</div>)}</details>
            : moved.map(line => <div key={line}>{line}</div>)}
        </div>}
        {(action === "heal" || action === "setTempHp") && <div className={`${styles.seg} ${styles.mode}`} role="group" aria-label="Kind of HP">
          {(["heal", "setTempHp"] as const).map(kind => <button key={kind} type="button" aria-pressed={action === kind} disabled={draft.pending}
            onClick={() => { if (action !== kind) targets.switchTo(kind); }}>{titles[kind]}</button>)}
        </div>}
        {help[action] && <p className={styles.help}>{help[action]}</p>}
        {(credited || !exact && !sourceOption) && gm && <div className={`${styles.source} ${draft.printed ? styles.from : ""}`}>
          <span>Source{draft.printed && " ·"}</span>
          <button type="button" aria-label={`Source · ${sourceOption?.label ?? "Unavailable"}`} disabled={draft.pending} onClick={() => targets.show({ search: "" })}>
            {sourceOption?.label ?? "Unavailable"}<span aria-hidden="true">⌄</span>
          </button>
          {draft.printed && <span>· {[draft.printed.name, draft.printed.condition,
            draft.printed.save && `DC ${draft.printed.save.dc} ${draft.printed.save.ability.toUpperCase()}`].filter(Boolean).join(" · ")}</span>}
        </div>}
        {draft.reopened && <ReopenedNotes targets={targets} noun={reopenedNoun(action)} credited={credited} />}
        {draft.link && <HitOrigin targets={targets} />}
        {lostSource}
        {credited && !draft.link && actionSource.kind === "unknown" && <p className={styles.note}>Choose an attacker or leave unattributed.</p>}
        {printed ? <>
          <PrintedFields ref={field} printed={printed} disabled={!!draft.pending} change={next => {
            const { input, parts, remainder } = printedEdits(next);
            restart({ printed: next, input, damage: { parts, remainder } });
          }} />
          {amount === null && <p className={styles.warning}>Enter a valid whole amount.</p>}
        </> : <label className={styles.amount}>
          <span>{damage ? draft.damage?.resolved ? "Already-resolved damage" : "Rolled damage" : amountLabels[action]}</span>
          <AmountField brief aria-label="Target amount" ref={field} amount={amount} placeholder="Amount or expression" value={draft.input}
            disabled={draft.pending}
            // A shortcut key still held from opening the editor is no amount.
            onKeyDown={event => { if (event.repeat && /^[a-z]$/i.test(event.key)) event.preventDefault(); }}
            onChange={event => damage ? restart({ input: event.target.value, ...(draft.printed && { printed: { ...draft.printed, fields: [] } }) })
              : enter(event.target.value)} />
        </label>}
        {defensesChanged}
        {unkept}
      </>}
      {(hit || before) && !searching && <DamageFields targets={targets} hit={hit} before={before} setBefore={edits => targets.show({ before: edits })}
        byType={byType} save={draft.printed?.save}
        notes={<>{lostSource}{defensesChanged}{unkept}{checkingDefenses}{recovery}</>} />}
      {view === "form" && <>
        {checkingDefenses}
        {plan && !!plan.rows.length && <div className={styles.preview} role="group" aria-label="Outcome by target" onClick={recover}>
          {plan.rows.map(row => <PreviewRow key={row.id} row={row} action={action as VitalsAction} amount={plan.amount} pending={!!draft.pending}
            decide={use => decide([row.id], { use, reviewed: undefined })} raise={raise => decide([row.id], { raise, reviewed: undefined })} />)}
        </div>}
        {ids.length > 500 && <p role="alert">Choose at most 500 targets.</p>}
        {recovery}
        <details className={styles.targets} open={!ids.length || undefined}>
          <summary>Change targets</summary>
          <div>
            <MemberShortcuts targets={targets} />
            <select aria-label="Add recipient" value="" disabled={draft.pending} onChange={event => targets.toggle(Number(event.target.value))}>
              <option value="" disabled>Add target…</option>
              {members.filter(m => !ids.includes(m.instanceId) && targets.allows(m.instanceId)).map(member =>
                <option key={member.instanceId} value={member.instanceId}>{targetName(member)}</option>)}
            </select>
          </div>
          <div className={styles.recipients}>
            {recipients.map(member => <button key={member.instanceId} type="button" disabled={draft.pending}
              aria-label={`Remove ${targetName(member)} from targets`} onClick={() => targets.toggle(member.instanceId)}>{targetName(member)} ×</button>)}
          </div>
        </details>
        {skipped?.text && <p className={styles.warning} aria-live="polite">{skipped.text}</p>}
        {skipped?.nobody && <div className={styles.alert}>Nobody takes damage from this hit.{" "}
          <button type="button" className={styles.secondary} disabled={targets.paused || !!draft.pending || missing.length > 0} onClick={event => { if (event.detail < 2) settleNothing(); }}>
            Record no damage · {skipped.nobody.map(({ instanceId }) => gm!.nameOf(instanceId)).join(", ")}</button></div>}
        <div className={styles.bottom}>
          {hint && <p className={styles.warning} aria-live="polite">{hint}{!reviewing && !!plan?.risky.length && " Check the consequences above. Confirm to apply."}</p>}
          <button type="submit" className={styles.primary} disabled={invalid} onClick={preventSecondPress}>
            {submitLabel()}{damage && !creditElsewhere && <KeyHint keys={["↵"]} variant="button" />}
          </button>
          <button type="button" className={styles.secondary} disabled={draft.pending} onClick={event => { if (event.detail < 2) cancel(); }}>Cancel</button>
          {aside}
        </div>
      </>}
    </form>
  );
}

function PreviewRow({ row, action, amount, pending, decide, raise }: {
  row: VitalsRow; action: VitalsAction; amount: number | null; pending: boolean; decide: (use: boolean) => void; raise: (raise: boolean) => void;
}) {
  const { member, old, after, use, protect } = row;
  const temp = isTempAction(action);
  const name = targetName(member);
  const status = amount === null ? "" : protect && !use ? amount === 0 ? "Changed since, kept" : "Higher amount kept" : !use ? "Skipped"
    : action === "heal" ? [old === after && "No change", row.over > 0 && `${row.over} overhealing`].filter(Boolean).join(" · ")
    : old === after ? "No change" : !temp ? "Current HP"
    : amount === 0 ? "Clear" : after < old ? "Replace higher amount" : `Set to ${amount}`;
  const verb = action === "heal" ? "Heal" : amount === 0 ? "Clear" : protect ? "Replace" : "Set";
  return <div className={styles.previewRow}>
    <div>
      <b>{name}</b>
      <small data-warn={protect || row.risky || undefined}>
        {old}{amount !== null && ` → ${after}`}{temp ? " temp" : ` / ${row.raisedTo === undefined ? fullHpOf(member) : after} HP`}{status && ` · ${status}`}
      </small>
    </div>
    {row.excess > 0 && <div className={styles.raise} role="group" aria-label={`Maximum for ${name}`}>
      <span>Raise the own maximum to {member.maxHp + row.excess} too?</span>
      <div className={styles.seg}>
        <button type="button" aria-pressed={row.raisedTo === undefined} disabled={pending} onClick={() => raise(false)}>No, stop at {fullHpOf(member)}</button>
        <button type="button" aria-pressed={row.raisedTo !== undefined} disabled={pending} onClick={() => raise(true)}>Yes</button>
      </div>
    </div>}
    {row.canSkip && <div className={styles.seg} role="group" aria-label={`Change for ${name}`}>
      <button type="button" aria-pressed={!use} disabled={pending} onClick={() => decide(false)}>Keep</button>
      <button type="button" aria-pressed={use} disabled={pending} onClick={() => decide(true)}>{verb}</button>
    </div>}
  </div>;
}

function SourcePicker({ targets, close }: { targets: CombatTargets; close: () => void }) {
  const { gm, draft, members, defaultSource } = targets;
  const search = (draft?.search ?? "").trim().toLowerCase();
  const list = (gm?.options ?? []).map(option => {
    const { source } = option;
    const member = source.kind === "combatant" ? members.find(m => m.instanceId === source.instanceId) : undefined;
    return { option, note: option.key === defaultSource?.key ? "Turn default" : source.kind === "group" ? "Group credit"
      : member && isSpent({ spends: gm?.spends }, member, "reaction") ? "Reaction spent" : "" };
  }).filter(({ option, note }) => `${option.label} ${note}`.toLowerCase().includes(search));
  // The same person can appear twice by name, so the choice is by source and never by label.
  const choose = (source: NonNullable<typeof draft>["source"]) => {
    targets.restart({ source, guard: undefined });
    close();
  };
  return <div className={styles.lookup}>
    <input aria-label="Search sources" placeholder="Find an actor…" autoFocus value={draft?.search ?? ""} onChange={event => targets.show({ search: event.target.value })}
      onKeyDown={event => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        if (!event.repeat && list.length) choose(list[0].option.source);
      }} />
    <div className={styles.options}>
      {list.map(({ option, note }) => <button type="button" key={option.key} className={styles.option} aria-label={option.label} onClick={() => choose(option.source)}>
        {option.label}{note && <small>{note}</small>}
      </button>)}
      {!list.length && <small>No matches</small>}
    </div>
    <button type="button" className={styles.secondary} onClick={close}>Back</button>
  </div>;
}
