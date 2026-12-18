import { useCallback, useEffect, useState } from "react";
import { activeConditions, recipientEffect } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import type { EncounterOperation } from "shared/sockets/encounters/types.js";
import { warnings } from "./useEffectPicker.js";

type Attempt = { instanceId: number; conditions: string[] };
type Accepted = { scope: string; version: number; attempts: Attempt[]; expires: number };

// Capture each live application before a buffered successor replaces lastOperation.
// Template data can still be loading, so match immunity only on the GM board at render.
export function useImmunityFeedback(scope: string | undefined) {
  const [recent, setRecent] = useState<Accepted[]>([]);
  const receive = useCallback((state: DnD5eEncounterState, operation?: EncounterOperation<DnD5eEncounterEvent>) => {
    if (!scope || !operation || state.settings.automation.immunityWarnings === false ||
      operation.appliedEvents.some(e => e.type === "restoreCombat" || e.type === "resetEncounter")) {
      setRecent([]);
      return;
    }
    const attempts = operation.appliedEvents.flatMap(event => {
      if (event.type !== "effectChange" || (event.values.kind !== "manual" && event.values.kind !== "preset")) return [];
      const { resolved, affectedIds } = event.values;
      return resolved.applications.flatMap(app => app.recipients.flatMap(recipient => {
        if (recipient.dormant || !affectedIds.includes(recipient.instanceId)) return [];
        const conditions = [...activeConditions(recipientEffect(app, recipient))];
        return conditions.length ? [{ instanceId: recipient.instanceId, conditions }] : [];
      }));
    });
    if (attempts.length) {
      const entry = { scope, version: operation.version, attempts, expires: Date.now() + 10000 };
      setRecent(previous => [...previous, entry]);
    }
  }, [scope]);

  const expiry = recent[0]?.expires;
  useEffect(() => {
    if (expiry === undefined) return;
    const timer = setTimeout(() => setRecent(entries => entries.filter(entry => entry.expires > expiry)), expiry - Date.now());
    return () => clearTimeout(timer);
  }, [expiry]);

  function feedback(members: DnD5eEntity[], version: number) {
    if (!scope || !recent.length) return;
    const byId = new Map(members.map(member => [member.instanceId, member]));
    const lines = new Set<string>();
    let latest: number | undefined;
    for (const entry of recent) {
      if (entry.scope !== scope || entry.version > version) continue;
      for (const { instanceId, conditions } of entry.attempts) {
        const member = byId.get(instanceId);
        if (!member) continue;
        for (const line of warnings([member], conditions, true)) {
          lines.add(line);
          latest = entry.version;
        }
      }
    }
    if (latest !== undefined) return { version: latest, text: [...lines].join(", ") };
  }

  return { receive: scope ? receive : undefined, feedback };
}
