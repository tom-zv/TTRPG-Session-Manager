import { useEffect, useId, useRef, useState } from "react";
import type { PcPoolView, PcSheet } from "shared/DTO/pcSheets/types.js";
import type { ReactionPayment, ReactionRequest } from "shared/DTO/pcSheets/reactions.js";
import { acquiredFeatures, actionEntries, entrySpell, isNamedReaction, linkedPools, type ActionEntry } from "shared/domain/encounters/dnd5e/pcPlayEntries.js";
import { sheetReactionIssue } from "shared/domain/encounters/dnd5e/pcConditions.js";
import { Button } from "src/components/Button/Button.js";
import { modalContainer } from "src/components/Popover/modalContainer.js";
import { Popover } from "src/components/Popover/Popover.js";
import { canRun, usePcSheetAdapter } from "../adapter.js";
import { CommandNote } from "../CommandNote.js";
import { useCommand, type CommandState } from "../useCommand.js";
import { usesLeft } from "./counterText.js";
import { describeCounter } from "./ResourceCounter.js";
import { useCatalogCastingTime } from "./SpellActionPreview.js";
import styles from "./CastPopover.module.css";

/** A bound reaction payment uses the live board’s reason. Counter corrections stay separate. */
export function useReactionBlock(spendsReaction = true) {
  const { reactions, sheet } = usePcSheetAdapter();
  if (!spendsReaction || !reactions?.use) return undefined;
  return reactions.blockedReason === undefined ? sheetReactionIssue(sheet) : reactions.blockedReason ?? undefined;
}

/** The named reaction a control stands for, as the server will resolve it. Undefined outside a running fight. */
export function useNamedReaction(find: ((entry: ActionEntry, sheet: PcSheet) => boolean) | undefined): ActionEntry | undefined {
  const { sheet, reactions } = usePcSheetAdapter();
  const castingTime = useCatalogCastingTime();
  if (!reactions || !find) return undefined;
  const entry = actionEntries(sheet, acquiredFeatures(sheet.build.features, sheet.legacyFeatures), castingTime).find(candidate => find(candidate, sheet));
  return entry && isNamedReaction(entry) ? entry : undefined;
}

type SendUse = (request: { entry: ActionEntry; payment?: ReactionPayment; pool?: PcPoolView; override: boolean; artificer?: ReactionRequest["artificer"] }) => Promise<"done" | "kept">;

/** Sends one use with what the sheet and the board show now. `kept`: it was refused, and the control's note says why. */
export function useSendReaction(command: CommandState): SendUse {
  const { sheet, reactions } = usePcSheetAdapter();
  const blocked = useReactionBlock();
  return async ({ entry, payment, pool, override, artificer }) => {
    if (blocked || !reactions?.use) return "kept";
    const { use, seen } = reactions;
    const { build, play, inventory } = sheet.revisions;
    let unanswered = false;
    const outcome = await command.submit(async () => {
      const answer = await use(entry.label, { key: entry.key, payment, override, ...artificer && { artificer },
        expected: { build, play, reaction: seen, ...artificer && { inventory } } });
      if (answer.kind !== "unanswered") return answer;
      unanswered = true;
      // The board says that no answer came. Nothing is known here, so nothing is announced.
      return { kind: "ok", sheet: answer.sheet };
    }, {
      describe: next => {
        if (unanswered) return undefined;
        const now = pool && next.calculated.pools.find(({ id }) => id === pool.id);
        return [`${entrySpell(next, entry) ? "Cast" : "Used"} ${entry.label}. Reaction ${override ? "stays spent" : "spent"}.`, now && describeCounter(now.label, now)]
          .filter(Boolean).join(" ");
      },
    });
    return outcome?.kind === "ok" ? "done" : "kept";
  };
}

/**
 * Whether what this open choice was made on is over: the character's own turn began, or their reaction was spent or
 * given back since, also when it reads as spent before and after.
 * The turn of anyone else changes nothing. `sent`: its own use marks the reaction, which ends nothing.
 */
export function useReactionMoved(sent: boolean): { moved: boolean; review: () => void } {
  const { reactions } = usePcSheetAdapter();
  const now = reactions?.seen;
  const [opened, setOpened] = useState(now);
  return {
    moved: !sent && (opened?.start !== now?.start || opened?.count !== now?.count),
    review: () => setOpened(now),
  };
}

/** Enter held down on the control that opened this must not go on to pay. */
export const ignoreHeldEnter = (event: { repeat: boolean; key: string; preventDefault: () => void }) => {
  if (event.repeat && event.key === "Enter") event.preventDefault();
};

/** The choice was made on a reaction that is not the one of now, so it is made again. */
export function ReviewAgain({ spent, name, onReview }: { spent: boolean; name: string; onReview: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => ref.current?.focus({ preventScroll: true }), []);
  return (
    <>
      <p role="status" className={styles.willSpend}>{spent ? `${name}’s reaction was spent meanwhile.` : `${name}’s reaction is ready again.`} Nothing was sent.</p>
      <div className={styles.overrideActions}><Button ref={ref} size="sm" variant="secondary" onKeyDown={ignoreHeldEnter} onClick={onReview}>Review the use</Button></div>
    </>
  );
}

/** One use although the reaction is spent. It still pays, and the reaction stays spent. */
export function ReactionException({ used, name, costs, spell, locked, onCancel, onConfirm }: {
  used: string | undefined; name: string; costs: { label: string; from: number; to: number }[]; spell: boolean; locked: boolean; onCancel: () => void; onConfirm: () => void;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  const alertId = useId();
  useEffect(() => cancel.current?.focus({ preventScroll: true }), []);
  return (
    <div role="group" aria-labelledby={alertId}>
      <p id={alertId} className={styles.costAlert}><b>{used}</b><br />{name}’s reaction will stay spent.</p>
      {costs.map(({ label, from, to }) => <p key={label} className={styles.exceptionCost}>{label} · {from} → {to}</p>)}
      {!costs.length && <p className={styles.exceptionCost}>No other cost</p>}
      <div className={styles.overrideActions}>
        <Button ref={cancel} size="sm" variant="ghost" onKeyDown={ignoreHeldEnter} onClick={onCancel}>Cancel</Button>
        <button type="button" className={styles.exception} aria-disabled={locked || undefined} onKeyDown={ignoreHeldEnter} onClick={() => { if (!locked) onConfirm(); }}>
          {spell ? "Cast anyway" : "Use anyway"}
        </button>
      </div>
    </div>
  );
}

/** What this use takes besides the reaction, beside its name. */
export function reactionPrice(sheet: PcSheet, entry: ActionEntry): string | undefined {
  const pools = linkedPools(sheet, entry).filter(pool => !pool.unlimited);
  return pools.length === 1 ? `${pools[0].label} × 1` : pools.length ? "One of its counters" : undefined;
}

type ChoiceProps = { entry: ActionEntry; pools: PcPoolView[]; command: CommandState; onDone: () => void; onCancel: () => void };

/** Which counter pays, or the exception. Opened only when one press cannot settle it. */
function UseChoice({ entry, pools, command, onDone, onCancel }: ChoiceProps) {
  const { reactions } = usePcSheetAdapter();
  const send = useSendReaction(command);
  const [sent, setSent] = useState(false);
  const { moved, review } = useReactionMoved(sent);
  const sole = pools.length === 1 ? pools[0].id : undefined;
  // What an exception is reviewed for: the only counter there was, or the chosen one. Never another in its place.
  const [chosen, setChosen] = useState(sole);
  const list = useRef<HTMLDivElement>(null);
  const labelId = useId();
  const usable = pools.filter(pool => pool.current > 0);
  const several = pools.length > 1;
  const pool = usable.find(({ id }) => id === chosen);
  if (chosen && !pool) setChosen(undefined);
  useEffect(() => { if (!chosen) list.current?.querySelector("button")?.focus({ preventScroll: true }); }, [chosen, moved]);
  if (!reactions) return null;
  const { spent, name, locked } = reactions;
  const used = reactions.used("reaction");
  const pay = async (payer: PcPoolView | undefined, override: boolean) => {
    if (command.locked || locked) return;
    setSent(true);
    if (await send({ entry, pool: payer, payment: payer && { kind: "pool", poolId: payer.id }, override }) === "done") onDone();
    else setSent(false);
  };
  if (moved) return <ReviewAgain spent={spent} name={name} onReview={() => { setChosen(sole); if (!spent && !several) onCancel(); else review(); }} />;
  if (spent && (pool || !pools.length)) {
    return <ReactionException used={used} name={name} spell={false} locked={command.locked || locked} onCancel={onCancel} onConfirm={() => void pay(pool, true)}
      costs={pool && !pool.unlimited ? [{ label: pool.label, from: pool.current, to: pool.current - 1 }] : []} />;
  }
  return (
    <>
      <p className={spent ? styles.costAlert : styles.willSpend}>{spent ? `${used}. Choose a cost to review an exception.` : `Also spends ${name}’s reaction.`}</p>
      <div ref={list} role="group" aria-labelledby={labelId} className={styles.choices}>
        <span id={labelId} className={styles.useLabel}>Use</span>
        {usable.map(option => (
          <button key={option.id} type="button" className={styles.choice} aria-disabled={command.locked || locked || undefined} onKeyDown={ignoreHeldEnter}
            onClick={() => { if (spent) setChosen(option.id); else void pay(option, false); }}>
            <span>{option.label} × 1</span>{" "}<span className={styles.remaining}>{usesLeft(option)}</span>
          </button>
        ))}
      </div>
    </>
  );
}

/**
 * Use, for a named reaction that is no spell: its one counter and the reaction, or the reaction alone. One press is the
 * use. A choice of counters or a spent reaction asks first, `inline` below the button where that already is a preview.
 */
export function UseReaction({ entry, inline = false }: { entry: ActionEntry; inline?: boolean }) {
  const { sheet, context, inGrave, reactions } = usePcSheetAdapter();
  const command = useCommand();
  const send = useSendReaction(command);
  /** The pressed Use while its choice is open. */
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const asking = anchor !== null;
  const button = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const offered = !!reactions?.use && !inGrave && !reactions.barred;
  const blocked = useReactionBlock();
  const allowed = offered && !blocked && canRun(context, "spendPool");
  const pools = linkedPools(sheet, entry);
  const empty = pools.length > 0 && pools.every(pool => pool.current < 1);
  // Buried, paused or with nothing left to pay: an open choice goes, it is not left to pay later.
  if (asking && (!allowed || empty)) setAnchor(null);
  if (!offered) return null;
  const price = reactionPrice(sheet, entry);
  const close = () => {
    setAnchor(null);
    button.current?.focus({ preventScroll: true });
  };
  const press = (trigger: HTMLElement) => {
    if (asking) return close();
    if (command.locked || reactions.locked) return;
    if (reactions.spent || pools.length > 1) return setAnchor(trigger);
    const [pool] = pools;
    void send({ entry, pool, payment: pool && { kind: "pool", poolId: pool.id }, override: false }).then(result => {
      if (result === "done" && mounted.current && document.activeElement === document.body) button.current?.focus({ preventScroll: true });
    });
  };
  const choice = asking && allowed && <UseChoice entry={entry} pools={pools} command={command} onDone={close} onCancel={close} />;
  return (
    <span className={inline ? styles.useInline : styles.useHost}>
      <Button ref={button} size="sm" data-use disabled={!allowed || empty || command.blocked} aria-disabled={command.locked || reactions.locked || undefined}
        aria-description={blocked}
        aria-label={`Use ${entry.label}${price ? ` · ${price}` : ""} · Reaction`} aria-expanded={asking} aria-controls={asking ? panelId : undefined}
        // With nothing left the words stand in its place, as on a spell without slots.
        className={empty ? "visually-hidden" : undefined}
        onKeyDown={ignoreHeldEnter}
        // The second press of a double-click must not open the exception behind the first.
        onClick={event => { if (event.detail <= 1) press(event.currentTarget); }}>
        Use
      </Button>
      {empty && <span className={styles.none}>None left</span>}
      {inline && blocked && <span role="status" className={styles.none}>{blocked}</span>}
      {choice && (inline ? <div id={panelId} className={styles.inlineChoice}>{choice}</div> : (
        <Popover id={panelId} label={`Use ${entry.label}`} anchorRef={button} align="end" portalContainer={modalContainer(anchor)}
          className={styles.popover} onClose={() => setAnchor(null)}>
          <div className={styles.content}>
            <header className={styles.header}><div className={styles.title}><strong>{entry.label}</strong></div></header>
            {choice}
            <CommandNote command={command} />
          </div>
        </Popover>
      ))}
      {!(choice && !inline) && <CommandNote command={command} />}
    </span>
  );
}
