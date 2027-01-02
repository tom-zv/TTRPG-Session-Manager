import { useEffect, useState } from "react";
import type { EffectsState } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import { conditionLabel } from "shared/domain/dnd5e/effects/conditionRules.js";
import { projectEffects } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { resolveSaves } from "shared/domain/encounters/dnd5e/combat/triggers.js";
import { turnMoments } from "shared/domain/encounters/dnd5e/useAction/later.js";
import { conditionCode, CONDITION_REMINDERS } from "src/components/CombatEffects/conditionIcons.js";
import { getVitalStatus } from "../DnD5eEntityRow/vitalStatus.js";
import { rollNotes, rollText } from "shared/domain/dnd5e/rollNumbers.js";
import type { LiveEncounterController } from "../../LiveEncounter/useLiveEncounterController.js";
import styles from "../../LiveEncounter/TurnDock.module.css";
import { LaterSteps, offeredMoments } from "../UseAction/LaterSteps.js";
import { describe } from "./causes.js";
import { EndNotices } from "./EndNotices.js";
import { memberLabel, shownEffectName, shownSpellName, type Board } from "./useEffectPicker.js";
import own from "./TurnReminders.module.css";

type Reminder = { summary: string; detail?: string };

// Compare the accepted turn to the state after explicit outcomes. A success or
// broken concentration must not be reported a second time as timed expiry.
function expiry(before: EffectsState, after: EffectsState, controller: LiveEncounterController): Reminder[] {
  const event = controller.lastOperation?.appliedEvents.find(e => e.type === "effectChange");
  if (event?.type !== "effectChange" || event.values.kind !== "turn") return [];
  const { results } = event.values;
  const explicit = results.length ? resolveSaves({ ...before, pending: results.map(r => r.prompt) },
    results, controller.board?.settings.automation.concentrationLoss)?.state : before;
  if (!explicit) return [];
  const surviving = new Set(after.applications.flatMap(a => a.recipients.map(r => r.id)));
  const names = new Map(controller.visibleEntities.map(m => [m.instanceId, memberLabel(m, true)]));
  const removed: Reminder[] = explicit.applications.flatMap(app => {
    const lost = app.recipients.filter(r => !surviving.has(r.id));
    return lost.length ? [{
      summary: `Expired · ${app.snapshot.name} #${app.id} ×${lost.length}`,
      detail: lost.map(r => names.get(r.instanceId)).join(", "),
    }] : [];
  });
  return removed.concat(explicit.legacy.filter(f => !after.legacy.some(other => other.id === f.id))
    .map(f => ({ summary: "Expired · " + conditionLabel(f.condition.name), detail: names.get(f.instanceId) })));
}

function feedback(controller: LiveEncounterController, before: EffectsState, after: EffectsState) {
  const { lastOperation, visibleEntities } = controller;
  const lines = expiry(before, after, controller);
  const hits = new Set(lastOperation?.appliedEvents.flatMap(e => e.type === "damage" ? [e.values.targetId] : []));
  const prior = new Set(before.applications.flatMap(a => a.recipients.map(r => r.id)));
  for (const member of visibleEntities) {
    for (const { recipientId, snapshot } of projectEffects(after, member.instanceId).effects) {
      for (const { context, text } of snapshot.reminders ?? []) {
        if ((context === "damage" && hits.has(member.instanceId)) || (context === "apply" && !prior.has(recipientId))) {
          lines.push({ summary: `${memberLabel(member, true)} · ${snapshot.name} · ${text}` });
        }
      }
    }
  }
  return lines;
}

/** `brief`: an open sheet needs the room on a phone, so several later steps take one line until it is pressed. */
export function TurnReminders({ controller, effectBoard, brief }: { controller: LiveEncounterController; effectBoard?: Board; brief?: boolean }) {
  const { board, saves, activeMembers, isGm, lastOperation } = controller;
  const [seen, setSeen] = useState(board);
  const [recent, setRecent] = useState<Reminder[]>([]);
  if (board && seen?.version !== board.version) {
    setSeen(board);
    setRecent(isGm && seen?.effects && board.effects && lastOperation?.version === board.version &&
      board.version === seen.version + 1 && !lastOperation.appliedEvents.some(e => e.type === "restoreCombat")
      ? feedback(controller, seen.effects, board.effects) : []);
  }
  useEffect(() => {
    if (!recent.length) return;
    const timer = setTimeout(() => setRecent([]), 10000);
    return () => clearTimeout(timer);
  }, [recent]);

  const lines = isGm ? [...recent] : [];
  const { stored } = saves;
  // A player has the count beside the round.
  if (isGm && stored.length) lines.push({
    summary: stored.length === 1 ? "1 save pending" : `${stored.length} saves pending`,
    detail: stored.map(({ label }) => label).join(" • "),
  });
  const hints = new Map<string, { names: Set<string>; detail?: string }>();
  const actors = isGm ? activeMembers : activeMembers.filter(controller.outOfDate ? controller.runsEntity : controller.canControlEntity);
  for (const member of actors) {
    const add = (hint: string, detail?: string) => {
      const entry = hints.get(hint) ?? { names: new Set<string>(), detail };
      entry.names.add(memberLabel(member, isGm));
      hints.set(hint, entry);
    };
    if (controller.hpDisplayForEntity(member) === "exact" && getVitalStatus(member) === "dying") {
      const card = member.rolls?.death;
      add(card && rollNotes(card) ? `Death save ${rollText(card)} · ${rollNotes(card)}` : "Death save");
    }
    if (member.isConcentrating) add("Concentrating");
    for (const condition of member.conditions ?? []) {
      const code = conditionCode(condition.name);
      add(conditionLabel(condition.name), code && CONDITION_REMINDERS[code]);
    }
    if (!board?.effects) continue;
    for (const { snapshot, applicationId } of projectEffects(board.effects, member.instanceId).effects) {
      const app = board.effects.applications.find(a => a.id === applicationId);
      const shown = app ? shownEffectName({ userId: controller.currentUser?.id, isGm }, controller.visibleEntities, app, snapshot.name) : snapshot.name;
      for (const { context, text } of snapshot.reminders ?? []) {
        if (context === "active" || context === "start" || context === "end") add(`${context} · ${shown} · ${text}`);
      }
    }
  }
  for (const [hint, { names, detail }] of hints) {
    const who = names.size === actors.length && actors.length > 1 ? "All " + actors.length : [...names].join(", ");
    lines.push({ summary: `${who} · ${hint}`, detail });
  }
  return <>
    {lines.length > 0 && <ReminderList key={controller.sourceScope} lines={lines} player={!isGm} />}
    {effectBoard && <EndNotices board={effectBoard} />}
    {effectBoard && <TurnOffers key={String(brief)} board={effectBoard} brief={brief} />}
  </>;
}

/** What the active spells do on this turn, each one press away. Nothing here applies by itself. */
function TurnOffers({ board, brief }: { board: Board; brief?: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const { effects, viewer, members, acting } = board;
  if (!effects) return null;
  const offers = effects.applications.flatMap(app => {
    const moments = turnMoments(app, effects, offeredMoments(board, app), acting);
    return moments.length ? [{ app, moments }] : [];
  });
  if (!offers.length) return null;
  const folds = brief && offers.length > 1;
  return <>
    {folds && <div className={`${styles.reminders} ${own.player}`}>
      <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        <strong>Later steps</strong>{" "}
        {!expanded && <span>{offers.map(({ app }) => shownSpellName(viewer, members, app)).join(" • ")}</span>}
      </button>
    </div>}
    {(!folds || expanded) && <div className={own.offers}>{offers.map(({ app, moments }) => <div key={app.id} className={own.offer}>
      <span><strong>{shownSpellName(viewer, members, app)}</strong>{viewer.isGm && typeof app.source === "number" && ` · ${describe(board, app.source)}`}</span>
      <LaterSteps board={board} app={app} moments={moments} className={own.steps} />
    </div>)}</div>}
  </>;
}

function ReminderList({ lines, player }: { lines: Reminder[]; player: boolean }) {
  const [expanded, setExpanded] = useState(false);
  return <div className={player ? `${styles.reminders} ${own.player}` : styles.reminders}>
    <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      <strong>Reminders</strong>
      {!expanded && <span>{lines.map(line => line.summary).join(" • ")}</span>}
    </button>
    {expanded && lines.map(({ summary, detail }, index) =>
      <p key={index}>{summary}{detail && " · " + detail}</p>)}
  </div>;
}
