import { damageDefenseKey } from "shared/domain/encounters/dnd5e/combat/damageDefenses.js";
import { useEffect, useMemo, useState } from "react";
import { subscribePcSheetUpdates } from "src/services/SocketService/pcSheetUpdates.js";
import { useDamagePreview } from "../../../api/dnd5e/encounters/query/useDamagePreview.js";
import type { CombatTargets } from "../../../hooks/useCombatTargets.js";
import { calculateHit, calculateTableHit } from "./damageDraft.js";
import type { DamagePreviewInput } from "../../../api/dnd5e/encounters/query/useDamagePreview.js";

/** What a player's review rests on. The server decides which targets they may see defenses for. */
export type PlayerReview = {
  campaignId: number;
  encounterId: number;
  runId: string | null | undefined;
  /** The source of this one action, undefined once it is no longer one the player may use. */
  source: DamagePreviewInput["source"];
  access: DamagePreviewInput["access"];
};

export function useReviewedHit(targets: CombatTargets, player?: PlayerReview) {
  const { draft, gm, members, ids, guardedDamageTargetId, missing, sourceOption } = targets;
  const actionSource = player ? player.source ?? { kind: "unknown" as const } : targets.actionSource;
  const asking = draft?.action === "damage" && !missing.length && ids.length <= 500 && !draft?.failed;
  const preview = useDamagePreview(!asking ? null : player
    ? player.source ? { ...player, targetIds: ids } : null
    : gm && sourceOption ? { ...gm, source: actionSource, targetIds: ids, access: { actors: [], sheetTemplateIds: [] } } : null);
  const involved = members.filter(m => ids.includes(m.instanceId) ||
    (actionSource.kind === "combatant" && actionSource.instanceId === m.instanceId));
  const revision = JSON.stringify([targets.version, gm?.partyRevision,
    involved.map(m => [m.templateId, m.resistances, m.immunities, m.vulnerabilities])]);
  const [checked, setChecked] = useState(revision);
  if (checked !== revision) {
    setChecked(revision);
    preview.refresh();
  }
  const table = !!player && preview.status === "ready" && preview.preview.recipients.every(({ facts }) => facts.status !== "known");
  const hit = preview.status === "ready" && preview.preview.version === targets.version && draft
    ? table ? calculateTableHit(preview.preview, draft.input, draft.damage ?? {}, actionSource)
      : calculateHit(preview.preview, draft.input, draft.damage ?? {}, actionSource, guardedDamageTargetId) : undefined;
  const snapshot = preview.status === "ready" ? preview.preview : undefined;
  const { facts, changed } = useMemo(() => {
    const facts: Record<number, string> = {};
    const changed: number[] = [];
    for (const entry of snapshot?.recipients ?? []) {
      const id = entry.recipient.instanceId;
      const rules = entry.facts.status === "known" ? entry.facts.defenses.map(damageDefenseKey).sort() : entry.facts.status;
      facts[id] = JSON.stringify([entry.recipient.templateId, rules]);
      const prior = draft?.reviewedFacts?.[id];
      if (prior && prior !== facts[id]) changed.push(id);
    }
    return { facts, changed };
  }, [snapshot, draft?.reviewedFacts]);
  useEffect(() => {
    if (preview.status === "failed" && (preview.reason === "access" || preview.reason === "session")) {
      targets.revoke();
      return;
    }
    if (!hit || draft?.pending) return;
    if (!changed.length && JSON.stringify(facts) !== JSON.stringify(draft?.reviewedFacts)) {
      targets.rememberFacts(facts);
      return;
    }
    if (!draft?.damage?.answers) return;
    const answers = Object.fromEntries(hit.rows.filter(row => draft.damage?.answers?.[row.id]).map(row => [row.id, row.review]));
    if (JSON.stringify(answers) !== JSON.stringify(draft.damage.answers)) targets.edit({ damage: { ...draft.damage, answers } });
  }, [changed, draft, facts, hit, preview, targets]);

  // A gear change can alter defenses without moving the board version.
  const campaignId = (gm ?? player)?.campaignId;
  // A player can only watch the sheets they may read.
  const readable = player?.access.sheetTemplateIds;
  const pcs = draft?.action === "damage" ? [...new Set(involved
    .filter(m => m.role === "pc" && (!readable || readable.includes(m.templateId))).map(m => m.templateId))].join(",") : "";
  const { refresh } = preview;
  useEffect(() => {
    if (!pcs || campaignId === undefined) return;
    const leave = pcs.split(",").map(id => subscribePcSheetUpdates({ campaignId, entityId: Number(id) }, {
      refresh: async reason => { if (reason !== "live-vitals") refresh(); },
      onUnavailable: refresh, onError: refresh, onReadyChange: () => {},
    }));
    return () => leave.forEach(stop => stop());
  }, [pcs, campaignId, refresh]);
  return { preview, hit, changed, facts };
}
