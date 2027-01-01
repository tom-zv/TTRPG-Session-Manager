import { useContext, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { BsPinAngle, BsPinAngleFill } from "react-icons/bs";
import { FiX } from "react-icons/fi";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { forecastChange } from "shared/domain/encounters/dnd5e/combat/turnForecast.js";
import { fullHpOf, type DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { getVitalStatus } from "../Shared/DnD5eEntityRow/vitalStatus.js";
import { usesDeathSaves } from "shared/domain/encounters/dnd5e/settings.js";
import { NO_ANSWER_NOTICE } from "../../../hooks/useGenericLiveEncounter.js";
import { useBoardHeld } from "../Shared/BoardHold.js";
import { CreatureMark } from "../Shared/DnD5eEntityRow/CreatureMark.js";
import { InlineConfirm } from "../Shared/DnD5eEntityRow/InlineConfirm.js";
import { preventRepeatedEnter } from "../Shared/HpEditor.js";
import { boardFacts } from "../Shared/Menus/sharedTurns.js";
import { ToolClose } from "../Shared/toolClose.js";
import { GraveIcon } from "../Shared/toolIcons.js";
import { combatantName, returnText } from "../Shared/turnText.js";
import { restoredHp, type GraveDesk } from "./useGraveDesk.js";
import styles from "./Grave.module.css";

/** "Round 4 · Automatic". Empty where nothing recorded what buried it. */
const burialText = ({ burial }: DnD5eEntity) => burial
  ? [burial.round !== undefined && `Round ${burial.round}`, burial.automatic ? "Automatic" : "Manual"].filter(Boolean).join(" · ") : "";
const savesText = (member: DnD5eEntity) => getVitalStatus(member) === "stable" ? "Stable"
  : usesDeathSaves(member) && (member.deathSaveSuccesses > 0 || member.deathSaveFailures > 0)
  ? `Death saves ${member.deathSaveSuccesses} ✓ ${member.deathSaveFailures} ✗` : "";

/** The GM's Grave: newest first, one line each, with the return to initiative opening under its row. */
export function GraveTool({ desk, entities, canMutate, selectedId, pinned, togglePin, inspect, remove, links }: {
  desk: GraveDesk;
  /** Everyone on the board, to tell two of one name apart. */
  entities: readonly DnD5eEntity[];
  canMutate: boolean;
  selectedId?: number;
  pinned?: boolean;
  togglePin: () => void;
  inspect: (id: number) => void;
  remove: (id: number) => void;
  /** The way to the effects still tied to the members here. */
  links?: ReactNode;
}) {
  const close = useContext(ToolClose);
  const root = useRef<HTMLDivElement>(null);
  const pressed = useRef<Element>(null);
  const [removing, setRemoving] = useState<number>();
  const { buried, draft, result, focusOn } = desk;
  useEffect(() => {
    const selector = focusOn.current;
    if (!selector) return;
    const target = root.current?.querySelector<HTMLElement>(selector);
    if (!target) return;
    focusOn.current = undefined;
    // An answer that comes late never takes the keyboard from where the GM went meanwhile.
    const active = document.activeElement;
    if (active && active !== document.body && !root.current?.contains(active)) return;
    target.focus({ preventScroll: true });
    target.scrollIntoView?.({ block: "nearest" });
    if (target instanceof HTMLInputElement) target.select();
  });

  function onKeyDown(event: KeyboardEvent) {
    preventRepeatedEnter(event);
    if (event.key !== "Escape" || event.defaultPrevented || !draft || !root.current?.contains(event.target as Node)) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) draft.close();
  }

  /** The tray grows upwards, so the second press of a double-click can meet another control than the first. */
  function onClickCapture(event: MouseEvent) {
    const button = (event.target as Element).closest("button");
    if (event.detail < 2 || button === pressed.current) {
      pressed.current = button;
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    root.current?.querySelector<HTMLElement>("[data-restore-hp]")?.focus();
  }

  return <div ref={root} className={styles.grave} onKeyDown={onKeyDown} onClickCapture={onClickCapture}>
    <header>
      <GraveIcon />
      <h2>Grave</h2>
      <span className={styles.count}>{buried.length}</span>
      {close && <button type="button" data-close-grave className={styles.close} aria-label="Close Grave" onClick={close}><FiX aria-hidden="true" /></button>}
    </header>
    {buried.map(member => {
      const id = member.instanceId;
      const name = combatantName({ entities }, id);
      const open = draft?.id === id;
      const about = [burialText(member), savesText(member), member.hidden && "Hidden"].filter(Boolean).join(" · ");
      return <section key={id} data-open={open || undefined}>
        <div className={styles.row}>
          <span className={styles.mark} aria-hidden="true"><CreatureMark iconKey={member.iconKey} /></span>
          <button type="button" className={styles.name} data-entity-instance-id={id} aria-pressed={id === selectedId}
            aria-label={`Inspect ${name}${about ? ` · ${about}` : ""}`} onClick={() => inspect(id)}>
            <strong>{name}</strong>{about && <small>{about}</small>}
          </button>
          {id === selectedId && <button type="button" className={styles.quiet} aria-pressed={!!pinned} title={pinned ? "Unpin from inspector" : "Pin in inspector"}
            aria-label={`${pinned ? "Unpin" : "Pin"} ${name}`} onClick={togglePin}>{pinned ? <BsPinAngleFill aria-hidden="true" /> : <BsPinAngle aria-hidden="true" />}</button>}
          <div className={styles.hp}>{member.currentHp} <span>/ {fullHpOf(member)} HP{member.tempHp > 0 && ` + ${member.tempHp} temp`}</span></div>
          {canMutate && (removing === id
            ? <InlineConfirm label="Remove from encounter?" confirmLabel={`Permanently remove ${name} from this encounter`}
              onConfirm={() => { setRemoving(undefined); remove(id); }} onCancel={() => {
                setRemoving(undefined);
                focusOn.current = `[data-remove="${id}"]`;
              }} />
            : <>
              <button type="button" className={styles.restore} data-restore={id} aria-expanded={open} aria-label={`Restore ${name}`} onClick={event => {
                // The second press of a double-click leaves the form that the first one opened, with the keyboard in it.
                if (event.detail > 1) root.current?.querySelector<HTMLElement>("[data-restore-hp]")?.focus();
                else if (open) draft.close();
                else desk.openRestore(id);
              }}>Restore…</button>
              <button type="button" className={styles.quiet} data-remove={id} title={`Remove ${name} from the encounter`}
                aria-label={`Remove ${name} from the encounter`} onClick={() => setRemoving(id)}>✕</button>
            </>)}
        </div>
        {open && <RestoreForm desk={desk} draft={draft} name={name} />}
        {!canMutate && !open && member.burial?.round !== undefined && <div className={styles.details}><OriginalAction desk={desk} member={member} /></div>}
      </section>;
    })}
    {links && <div className={styles.links}>{links}</div>}
    <div className={styles.foot} role="status">{result
      ? <span className={result.done && styles.positive}>{result.text}</span>
      : buried.length ? "Restore keeps the original action in history." : "No combatants in Grave."}</div>
  </div>;
}

/** Only where a recorded action in play is known. Preparation and older boards have none to show. */
function OriginalAction({ desk, member }: { desk: GraveDesk; member: DnD5eEntity }) {
  const { burial } = member;
  if (burial?.round === undefined) return null;
  return <button type="button" className={styles.link} data-original={member.instanceId} onClick={() => {
    desk.focusOn.current = `[data-original="${member.instanceId}"]`;
    desk.showAction(burial.version);
  }}>View original action in Activity ↗</button>;
}

function RestoreForm({ desk, draft, name }: { desk: GraveDesk; draft: NonNullable<GraveDesk["draft"]>; name: string }) {
  const held = useBoardHeld();
  const field = useRef<HTMLInputElement>(null);
  const { judged, id, value, status } = draft;
  const member = judged.entities.find(row => row.instanceId === id)!;
  const returning = useMemo(() => {
    const board = rosterState({ ...judged, entityStates: judged.entities });
    return returnText(board, forecastChange(board, { type: "restore", instanceId: id }, boardFacts(judged.entities)), id);
  }, [judged, id]);
  const { currentHp } = member, fullHp = fullHpOf(member);
  const hp = restoredHp(value, fullHp);
  const hint = hp === null ? /^\d+$/.test(value.trim()) ? `Maximum ${fullHp} HP. Change maximum HP separately.` : `Enter a whole number from 0 to ${fullHp}.`
    : hp === 0 ? "Returns Down at 0 HP." : currentHp > hp ? `HP will drop from ${currentHp} to ${hp}.` : `Returns with ${hp} HP.`;
  const presets = [["0", 0], ["1", 1], ["Half", Math.ceil(fullHp / 2)], ["Full", fullHp]] as const;
  const sending = status === "sending";
  return <div className={styles.details}>
    <p aria-live="polite">{returning ? <>{"both" in returning ? <strong>{returning.first}</strong> : returning.first} {returning.why}</> : "This return is not possible on the current board."}</p>
    <form aria-label={`Restore ${name}`} onSubmit={event => {
      event.preventDefault();
      if (hp !== null && returning && !held) draft.submit();
    }}>
      <label htmlFor={`restore-hp-${id}`}>Return at</label>
      <input ref={field} id={`restore-hp-${id}`} data-restore-hp inputMode="numeric" autoComplete="off" value={value} readOnly={sending}
        aria-invalid={hp === null} aria-describedby={`restore-hint-${id}`} onChange={event => draft.type(event.target.value)} /> HP
      <div className={styles.presets} role="group" aria-label="HP presets">
        {presets.map(([label, amount]) => <button key={label} type="button" aria-pressed={hp === amount} disabled={sending} title={`${amount} HP`} onClick={() => {
          draft.type(String(amount));
          field.current?.focus();
          field.current?.select();
          // A new value arrives with the next render, which selects it again.
          if (value !== String(amount)) desk.focusOn.current = "[data-restore-hp]";
        }}>{label}</button>)}
      </div>
      <button type="submit" className={styles.primary} disabled={held || hp === null || !returning || draft.blocked}>{sending ? "Returning…" : "Return to initiative"}</button>
    </form>
    <small id={`restore-hint-${id}`} aria-live="polite" data-warning={hp === null || undefined}>{hint}</small>
    <OriginalAction desk={desk} member={member} />
    {!held && !sending && <Recovery desk={desk} draft={draft} name={name} />}
  </div>;
}

/** Why the form waits, and the one way on. The typed HP stays through all of it. */
function Recovery({ desk, draft, name }: { desk: GraveDesk; draft: NonNullable<GraveDesk["draft"]>; name: string }) {
  const { status, canRejudge } = draft;
  const reading = draft.readFailed
    ? <>The board could not be read again. <button type="button" onClick={desk.readAgain}>Read the board again</button></> : "Reading the board again…";
  if (canRejudge) return <p role="alert" className={styles.problem}>
    {status === "unconfirmed" ? `No answer came, and ${name} is still in the Grave. ` : status === "refused" ? "Nothing was restored. "
      : status === "unsent" ? "Not sent. The connection was down. " : ""}
    {draft.outdated && "The board changed. "}
    <button type="button" onClick={() => {
      draft.rejudge();
      desk.focusOn.current = "[data-restore-hp]";
    }}>Use current board</button></p>;
  if (status === "unconfirmed") return <p role="alert" className={styles.problem}>{NO_ANSWER_NOTICE} {reading}</p>;
  if (status === "refused") return <p role="alert" className={styles.problem}>Nothing was restored. {reading}</p>;
  if (status === "unsent") return <p role="alert" className={styles.problem}>Not sent. The connection was down. The HP you entered is kept.</p>;
  return null;
}
