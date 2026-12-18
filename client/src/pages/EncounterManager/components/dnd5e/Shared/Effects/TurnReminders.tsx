import { useEffect, useState } from "react";
import type { EffectsState } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import { projectEffects } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { resolveSaves } from "shared/domain/encounters/dnd5e/combat/triggers.js";
import { conditionCode, CONDITION_REMINDERS } from "src/components/CombatEffects/conditionIcons.js";
import { getVitalStatus } from "../DnD5eEntityRow/vitalStatus.js";
import type { LiveEncounterController } from "../../LiveEncounter/useLiveEncounterController.js";
import styles from "../../LiveEncounter/TurnDock.module.css";
import { memberLabel } from "./useEffectPicker.js";

type Operation = LiveEncounterController["lastOperation"];

// Compare the accepted turn to the state after explicit outcomes. A success or
// broken concentration must not be reported a second time as timed expiry.
function expiry(before: EffectsState, after: EffectsState, operation: Operation) {
  const event = operation?.appliedEvents.find(e => e.type === "effectChange");
  if (event?.type !== "effectChange" || event.values.kind !== "turn") return [];
  const { results } = event.values;
  const explicit = results.length ? resolveSaves({ ...before, pending: results.map(r => r.prompt) }, results)?.state : before;
  if (!explicit) return [];
  const surviving = new Set(after.applications.flatMap(a => a.recipients.map(r => r.id)));
  const removed = explicit.applications.flatMap(app => {
    const lost = app.recipients.filter(r => !surviving.has(r.id));
    return lost.length ? [`${app.snapshot.name} #${app.id} ×${lost.length}`] : [];
  });
  return removed.concat(explicit.legacy.filter(f => !after.legacy.some(other => other.id === f.id)).map(f => f.condition.name));
}

function feedback(controller: LiveEncounterController, before: EffectsState, after: EffectsState) {
  const { lastOperation, visibleEntities } = controller;
  const expired = expiry(before, after, lastOperation);
  const lines = expired.length ? ["Expired · " + expired.join(", ")] : [];
  const hits = new Set(lastOperation?.appliedEvents.flatMap(e => e.type === "damage" ? [e.values.targetId] : []));
  const prior = new Set(before.applications.flatMap(a => a.recipients.map(r => r.id)));
  for (const member of visibleEntities) {
    for (const { recipientId, snapshot } of projectEffects(after, member.instanceId).effects) {
      for (const { context, text } of snapshot.reminders ?? []) {
        if ((context === "damage" && hits.has(member.instanceId)) || (context === "apply" && !prior.has(recipientId))) {
          lines.push(`${memberLabel(member, true)} · ${snapshot.name} · ${text}`);
        }
      }
    }
  }
  return lines;
}

export function TurnReminders({ controller }: { controller: LiveEncounterController }) {
  const { board, saves, activeMembers, isGm, lastOperation } = controller;
  const [seen, setSeen] = useState(board);
  const [recent, setRecent] = useState<string[]>([]);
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
  for (const { label, prompt } of saves.rows) {
    if (prompt.status === "due") lines.push(`${label} · ${prompt.save.ability.toUpperCase()} DC ${prompt.save.dc ?? "manual"}`);
  }
  const hints = new Map<string, string[]>();
  const actors = isGm ? activeMembers : activeMembers.filter(controller.canControlEntity);
  for (const member of actors) {
    const add = (hint: string) => {
      const names = hints.get(hint) ?? [];
      names.push(memberLabel(member, isGm));
      hints.set(hint, names);
    };
    if (controller.hpDisplayForEntity(member) === "exact" && getVitalStatus(member) === "dying") add("Death save");
    if (member.isConcentrating) add("Concentrating");
    for (const condition of member.conditions ?? []) {
      const code = conditionCode(condition.name);
      add(code ? `${condition.name} · ${CONDITION_REMINDERS[code]}` : condition.name);
    }
    if (!board?.effects) continue;
    for (const { snapshot } of projectEffects(board.effects, member.instanceId).effects) {
      for (const { context, text } of snapshot.reminders ?? []) {
        if (context === "active" || context === "start" || context === "end") add(`${context} · ${snapshot.name} · ${text}`);
      }
    }
  }
  for (const [hint, names] of hints) {
    lines.push(`${names.length === actors.length && actors.length > 1 ? "All " + actors.length : names.join(", ")} · ${hint}`);
  }
  if (!lines.length) return null;
  return <details className={styles.reminders} key={controller.sourceScope}>
    <summary aria-label="Turn reminders"><span>{lines.join(" • ")}</span></summary>
    {lines.map((line, index) => <p key={index}>{line}</p>)}
  </details>;
}
