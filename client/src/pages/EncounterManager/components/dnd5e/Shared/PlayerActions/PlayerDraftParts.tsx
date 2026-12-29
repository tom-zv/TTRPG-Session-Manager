import { useEffect, useLayoutEffect, useRef, type MouseEvent, type RefObject } from "react";
import type { CombatEventSource } from "shared/DTO/combatStats.js";
import { playerIconKey } from "shared/domain/encounters/dnd5e/publicIdentity.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import type { CombatTargets } from "../../../../hooks/useCombatTargets.js";
import { RecoveryButton } from "../DraftRecovery.js";
import { CreatureMark } from "../DnD5eEntityRow/CreatureMark.js";
import { memberLabel, pickedName, type Board } from "../Effects/useEffectPicker.js";
import { targetCount } from "../HpEditor.js";
import { usableSource } from "./playerSource.js";
import styles from "./PlayerActions.module.css";

const label = (member: DnD5eEntity) => memberLabel(member, false);
const titles: Partial<Record<string, string>> = {
  damage: "Damage", heal: "Heal", setTempHp: "Temporary HP", setCurrentHp: "Set current HP", effect: "Effect", use: "Use",
};
type Draft = NonNullable<CombatTargets["draft"]>;

/** What an open draft is called, without anyone's name: the title of the drawer it is in. */
export function draftTitle({ action, before }: Draft) {
  return before ? action === "heal" ? "Healing targets" : "Adjust damage" : titles[action] ?? "";
}

/** "Damage · Goblin" or "Heal · 3 targets". Whoever left still counts, and is never named. */
function heldName({ action, ids, left = [], effect }: Draft, members: DnD5eEntity[]) {
  const count = ids.length + left.length;
  const only = members.find(member => member.instanceId === ids[0]);
  const name = pickedName(effect);
  return `${titles[action] ?? ""}${name ? ` · ${name}` : ""} · ${count !== 1 ? targetCount(count) : left.length ? "Unavailable target" : only ? label(only) : "1 target"}`;
}

/** One press, one change: the second press of a double-click is not another. */
export const once = (action: () => void) => (event: MouseEvent) => { if (event.detail < 2) action(); };

/** The action waiting beside the open one. */
export function HeldDraft({ board }: { board: Board }) {
  const { targets } = board;
  const { held, draft } = targets ?? {};
  if (!targets || !held || !draft) return null;
  return <>
    {draft.blocked && <p role="alert" className={styles.note}>One action is already set aside. Switch drafts, apply or cancel this one.</p>}
    <button type="button" className={styles.heldLink} disabled={draft.pending} onClick={once(board.swap)}>
      <span>{heldName(held, targets.members)}</span><strong>Switch drafts</strong>
    </button>
  </>;
}

/** What the player selected on the board, and the action they set aside. Both stay at the edge of the board. */
export function PlayerBar({ board, onResume, onClear }: { board: Board; onResume?: (ids: number[]) => void; onClear?: () => void }) {
  const { targets } = board;
  if (!targets) return null;
  const { held, draft, selected, selecting } = targets;
  return <>
    {held && !draft && <div className={styles.resume}>
      <span>{heldName(held, targets.members)}</span>
      <button type="button" ref={targets.resumeButton} aria-label={`Resume ${heldName(held, targets.members)}`} onClick={once(() => {
        onResume?.(held.ids);
        board.resume();
      })}>Resume</button>
    </div>}
    {selected.length > 0 && <div className={styles.bar} role="group" aria-label="Board selection" inert={!!draft}
      onKeyDown={event => { if (event.key === "Enter" && event.repeat) event.preventDefault(); }}>
      <button type="button" aria-pressed={selecting} aria-label={`${selecting ? "Done selecting" : "Edit selection"}, ${selected.length} selected`}
        onClick={once(() => targets.select(!selecting))}>{selected.length} selected<small>{selecting ? "Done" : "Edit"}</small></button>
      {(["damage", "heal", "effect"] as const).map(action => <button key={action} type="button" data-action aria-keyshortcuts={action[0]}
        onClick={once(() => board.start(action))}>{titles[action]}</button>)}
      <button type="button" data-action onClick={once(() => board.start("use"))}>Use</button>
      <button type="button" className={styles.clear} onClick={once(() => {
        targets.cancel();
        onClear?.();
      })}>Clear</button>
    </div>}
  </>;
}

/** The places of recipients who are gone. A place says nothing about who had it, also not to a screen reader. */
export function LostTargets({ targets }: { targets: CombatTargets }) {
  return targets.missing.map((_, index) => <div key={index} className={styles.missing}>
    Unavailable target
    <RecoveryButton aria-label="Remove unavailable target" disabled={targets.draft?.pending}
      onClick={once(() => targets.removeLost(index))}>Remove</RecoveryButton>
  </div>);
}

/** Who acts for a source this player may use, or undefined once it is not theirs to use. */
export function useDraftSource(targets: CombatTargets, actors: DnD5eEntity[]) {
  const chosen = targets.draft?.source;
  const source = usableSource(chosen, actors);
  const actor = source?.kind === "combatant" ? actors.find(member => member.instanceId === source.instanceId) : undefined;
  return { source, actor, name: actor && label(actor), lost: !source };
}

/** The optional source of one action. The list says who can be named, and closes before anything else does. */
export function SourceControl({ targets, actors, fixed, selfInflicted }: {
  targets: CombatTargets; actors: DnD5eEntity[];
  /** The one character this can come from. There is nothing to choose. */
  fixed?: boolean; selfInflicted?: boolean;
}) {
  const { name, lost } = useDraftSource(targets, actors);
  if (fixed && name) return <span className={styles.sourceNote}>From {name}</span>;
  const text = lost ? "Choose source" : !name ? "Add source" : selfInflicted ? "Self-inflicted" : `From ${name}`;
  return <button type="button" data-source className={styles.link} aria-haspopup="listbox" aria-expanded={targets.draft?.search !== undefined}
    disabled={targets.draft?.pending} onClick={() => targets.show({ search: targets.draft?.search === undefined ? "" : undefined })}>{text}</button>;
}

export function SourceOptions({ targets, actors, selfInflicted }: { targets: CombatTargets; actors: DnD5eEntity[]; selfInflicted?: number }) {
  const { source } = useDraftSource(targets, actors);
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = list.current;
    (box?.querySelector<HTMLElement>('[aria-selected="true"]') ?? box?.querySelector("button"))?.focus({ preventScroll: true });
  }, []);
  const pick = (next: CombatEventSource) => {
    targets.restart({ source: next });
    targets.show({ search: undefined });
  };
  return <div ref={list} role="listbox" aria-label="Source" className={styles.options}>
    <button type="button" role="option" aria-selected={source?.kind === "unknown"} onClick={() => pick({ kind: "unknown" })}>
      <span className={styles.noActor} aria-hidden="true">—</span>No source</button>
    {actors.map(actor => <button key={actor.instanceId} type="button" role="option"
      aria-selected={source?.kind === "combatant" && source.instanceId === actor.instanceId}
      onClick={() => pick({ kind: "combatant", instanceId: actor.instanceId })}>
      <CreatureMark iconKey={playerIconKey(actor)} />{label(actor)}{" "}
      <small>{actor.instanceId === selfInflicted ? "Self-inflicted" : actor.role === "pc" ? "PC" : "Companion"}</small></button>)}
  </div>;
}

/** What changed around an open draft, in the words of the player's own board. */
export function DraftNotes({ targets, lost, hitsSelf }: { targets: CombatTargets; lost: boolean; hitsSelf?: string }) {
  return <>
    {targets.turned && <p role="status" className={styles.note}>Turn changed{targets.turnName && ` · ${targets.turnName}’s turn`}</p>}
    {lost && <p role="alert" className={styles.note}>Source unavailable. Choose a source or No source.</p>}
    {hitsSelf && <p className={styles.selfHit}>{hitsSelf} will also take damage.</p>}
  </>;
}

const entry = (form: HTMLElement | null) =>
  form?.querySelector<HTMLElement>("[data-done]:enabled") ?? form?.querySelector<HTMLElement>("[data-amount]:enabled") ?? form?.querySelector<HTMLElement>("button:enabled");

/**
 * Where the keyboard is in a player's form. It goes to the amount when the player opens, resumes or switches to the
 * draft, and when a press takes away or disables the button that was pressed. A change on the board never moves it.
 */
export function useFormFocus(targets: CombatTargets, form: RefObject<HTMLFormElement | null>) {
  const { opening, action } = targets.draft ?? {};
  const { arrived } = targets;
  const pressed = useRef(false);
  useLayoutEffect(() => {
    if (arrived()) entry(form.current)?.focus({ preventScroll: true });
    // Only the opening of a draft counts, not every new render of its targets.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opening, action, form]);
  useLayoutEffect(() => {
    if (!pressed.current) return;
    const active = document.activeElement;
    if (active && active !== document.body && !active.matches(":disabled")) return;
    entry(form.current)?.focus({ preventScroll: true });
  });
  // The source list closes on its button, where the choice is read.
  const choosing = targets.draft?.search !== undefined;
  const chose = useRef(choosing);
  useEffect(() => {
    if (chose.current && !choosing && document.activeElement === document.body) form.current?.querySelector<HTMLElement>("[data-source]")?.focus({ preventScroll: true });
    chose.current = choosing;
  }, [choosing, form]);
  return () => {
    pressed.current = true;
    setTimeout(() => { pressed.current = false; }, 0);
  };
}

/**
 * On a wide board a press outside the roster and the pane leaves the open action, and does nothing else. The tabs
 * under the board only put something over it, so the action waits open beneath.
 */
export function useOutsideLeave(board: Board | undefined, shell: RefObject<HTMLElement | null>, inside: HTMLElement | null) {
  useEffect(() => {
    // A sent action cannot be left before its answer, so a press elsewhere does what it says.
    if (!board?.targets?.draft || board.targets.draft.pending) return;
    function capture(event: globalThis.MouseEvent) {
      const { target } = event;
      // The second press of the double-click that opened it is not a way out.
      if (event.detail > 1 || !(target instanceof Element) || !shell.current?.contains(target) || inside?.contains(target)
        || target.closest('[aria-label="Encounter console"], [aria-label="Encounter views"], [data-board-hold], [role="dialog"], dialog')) return;
      event.preventDefault();
      event.stopPropagation();
      board!.leave();
    }
    document.addEventListener("click", capture, true);
    return () => document.removeEventListener("click", capture, true);
  });
}

const control = (target: EventTarget | null) => target instanceof Element
  ? target.closest('button, a, input, select, textarea, summary, label, [role="button"], [role="checkbox"]') : null;

/**
 * The second press of a double-click is for what the first one hit. When that press opened, closed or moved
 * something, another control is under the pointer now, and the press does nothing to it.
 */
export function useSecondPress() {
  useEffect(() => {
    let first: Element | null = null;
    const swallow = (event: globalThis.MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
    };
    const down = (event: globalThis.MouseEvent) => {
      if (event.detail < 2) first = control(event.target);
      else if (control(event.target) !== first) swallow(event);
    };
    const click = (event: globalThis.MouseEvent) => {
      if (event.detail > 1 && control(event.target) !== first) swallow(event);
    };
    document.addEventListener("mousedown", down, true);
    document.addEventListener("click", click, true);
    return () => {
      document.removeEventListener("mousedown", down, true);
      document.removeEventListener("click", click, true);
    };
  }, []);
}
