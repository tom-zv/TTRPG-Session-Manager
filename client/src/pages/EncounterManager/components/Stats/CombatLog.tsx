import type { ReactNode } from "react";
import { FiArrowLeft, FiArrowRight, FiChevronRight, FiFilter } from "react-icons/fi";
import { LuCircleCheck, LuCircleX, LuHeartPulse, LuShield, LuSkull, LuSparkles, LuSword } from "react-icons/lu";
import type { CombatEventRecord } from "shared/DTO/combatStats.js";
import { Button } from "src/components/Button/Button.js";
import { StatsBlank } from "./StatsFrame.js";
import styles from "./CombatLog.module.css";

function sourceOf(event: CombatEventRecord) {
  if (event.sourceKind === "combatant" || event.sourceKind === "group") return event.sourceName ?? "Combatant";
  if (event.sourceKind === "environment") return "Environment / Hazard";
  // Only a hit, a heal or temp HP has someone behind it. A death save without a source is not missing one.
  return ["damage", "heal", "temp_hp"].includes(event.eventType) ? "Unattributed" : null;
}

function outcome(event: CombatEventRecord): { icon: ReactNode; tone: "loss" | "gain" | "plain"; text: string } {
  const { eventType, effectiveAmount: hp } = event;
  switch (eventType) {
    case "damage": return { icon: <LuSword aria-hidden />, tone: "loss", text: [hp > 0 || !event.tempHpAbsorbed ? `−${hp} HP` : "Absorbed",
      event.causedDown && "Downed", event.causedKill && "Killed"].filter(Boolean).join(" · ") };
    case "heal": return { icon: <LuHeartPulse aria-hidden />, tone: "gain", text: `+${hp} HP` };
    case "temp_hp": return { icon: <LuShield aria-hidden />, tone: "plain", text: `+${hp} temp HP` };
    case "revived": return { icon: <LuSparkles aria-hidden />, tone: "gain", text: "Revived" };
    case "downed": return { icon: <LuSkull aria-hidden />, tone: "loss", text: "Downed" };
    case "killed": return { icon: <LuSkull aria-hidden />, tone: "loss", text: "Killed" };
    case "death_save": return event.deathSaveOutcome === "failure"
      ? { icon: <LuCircleX aria-hidden />, tone: "loss", text: "Death save · Failed" }
      : { icon: <LuCircleCheck aria-hidden />, tone: "plain", text: "Death save · Passed" };
  }
}

function Arithmetic({ event }: { event: CombatEventRecord }) {
  const { eventType, targetName, rawAmount } = event;
  if (eventType !== "damage" && eventType !== "heal") return <p>{
    eventType === "temp_hp" ? `${targetName} gained ${event.effectiveAmount} temporary HP.`
    : eventType === "revived" ? `${targetName} returned to positive HP. Any healing is its own entry.`
    : eventType === "death_save" ? `${targetName} ${event.deathSaveOutcome === "failure" ? "failed" : "passed"} a death save.`
    : `${targetName} dropped to 0 HP by a direct change.`}</p>;
  const damage = eventType === "damage";
  const parts = ([
    ["hp", event.effectiveAmount, damage ? "HP lost" : "HP restored"],
    ["temp", event.tempHpAbsorbed, "temp HP absorbed"],
    ["extra", event.overkillAmount, damage ? "overkill" : "overhealing"],
  ] as const).filter(([, amount]) => amount > 0);
  return <>
    <p>{rawAmount} {damage ? "damage" : "healing"} applied to {targetName}</p>
    <div className={styles.stack} data-kind={eventType} aria-hidden>{parts.map(([part, amount]) =>
      <i key={part} data-part={part} style={{ flexGrow: amount }} />)}</div>
    <ul className={styles.key} data-kind={eventType}>{parts.map(([part, amount, label]) =>
      <li key={part}><i data-part={part} aria-hidden />{amount} {label}</li>)}</ul>
  </>;
}

/** Recorded results in order by round. Filtering, corrections and going back belong to the caller. */
export function CombatLog({ events, filter, empty, showTurns, onShowAll, onBack, backLabel = "Summary", corrections }: {
  events: readonly CombatEventRecord[];
  /** What the entries were narrowed to. Without it this is the whole log. */
  filter?: string;
  /** Said when a filter leaves nothing. */
  empty?: string;
  /** GM only. */
  showTurns?: boolean;
  onShowAll: () => void;
  onBack: () => void;
  backLabel?: string;
  /** GM only: the source and Void or Restore for one entry. */
  corrections?: (event: CombatEventRecord) => ReactNode;
}) {
  const rounds = Map.groupBy(events, event => event.roundNum);
  return <div className={styles.view}>
    <div className={styles.bar}>
      <Button variant="ghost" size="sm" icon={<FiArrowLeft aria-hidden />} onClick={onBack}>{backLabel}</Button>
      <strong>{filter && <FiFilter aria-hidden />}{filter ?? "All recorded results"}</strong>
      {filter ? <Button variant="ghost" size="sm" onClick={onShowAll}>Show all</Button> : <small>Oldest first</small>}
    </div>
    {!events.length && <StatsBlank title={filter ? empty ?? "No matching results." : "No combat events recorded."}>
      {filter && "Choose Show all to return to the full log."}</StatsBlank>}
    {[...rounds].map(([round, list]) => <section key={round}>
      <h3>Round {round}</h3>
      <ol aria-label={`Combat events, round ${round}`}>{list.map(event => {
        const { icon, tone, text } = outcome(event);
        const source = sourceOf(event);
        return <li key={event.id} data-voided={event.isVoided || undefined}>
          <details>
            <summary data-turns={showTurns || undefined}>
              {showTurns && <small className={styles.turn}>Turn {event.turnIndex + 1}</small>}
              <span className={styles.icon} data-tone={tone}>{icon}</span>
              <span className={styles.flow}>{source && <>{source}<FiArrowRight aria-label="to" /></>}{event.targetName}
                {event.isVoided && <mark>Voided</mark>}</span>
              <span className={styles.result} data-tone={tone}>{text}</span>
              <FiChevronRight className={styles.chevron} aria-hidden />
            </summary>
            <div className={styles.math}>
              <Arithmetic event={event} />
              {corrections && <div className={styles.corrections}><small>Statistics only · HP stays as played</small>{corrections(event)}</div>}
            </div>
          </details>
        </li>;
      })}</ol>
    </section>)}
    <p className={styles.foot}>HP, temporary HP, downs, deaths, death saves and revivals</p>
  </div>;
}
