import type { DamagePreview } from "shared/domain/encounters/dnd5e/combat/damagePreview.js";
import { useEffect, useMemo, useState } from "react";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { subscribePcSheetUpdates } from "src/services/SocketService/pcSheetUpdates.js";
import { useDamagePreview } from "../../../api/dnd5e/encounters/query/useDamagePreview.js";
import type { CombatTargets } from "../../../hooks/useCombatTargets.js";
import { calculateHit, calculateTableHit, factsKey, type DamageEdits, type Hit } from "./damageDraft.js";
import { useMasteryChoices } from "./useMasteryChoices.js";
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

/** Whose final amount was decided on a hit that has another type, portion or defense now. */
const lostFinals = (hit: Hit, edits: DamageEdits | undefined) => hit.rows.filter(({ id, share, review }) =>
  share !== "zero" && review.finalAmount === undefined && edits?.answers?.[id]?.finalAmount !== undefined).map(({ id }) => id);

/**
 * The hit on the open draft. Every change on the board has the defenses read again. Until that read is in, `hit` is
 * worked out on the last one, so its fields stay with what is typed in them, and it holds no request to send.
 */
export function useReviewedHit(targets: CombatTargets, player?: PlayerReview) {
  const { currentUser, sessionToken } = useAuth();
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
  const fresh = preview.status === "ready" && preview.preview.version === targets.version ? preview.preview : undefined;
  // Defenses are private to who read them, for the source and access they were read with.
  const reader = JSON.stringify([sessionToken, currentUser?.id, currentUser?.isGm, (gm ?? player)?.campaignId,
    (gm ?? player)?.encounterId, actionSource, // Who may be named and read counts, not the order the board lists them in.
    player?.access.actors.map(actor => [actor.instanceId, actor.templateId, actor.controllerRevision]).sort(([a], [b]) => Number(a) - Number(b)),
    player && [...player.access.sheetTemplateIds].sort((a, b) => a - b)]);
  const refused = preview.status === "failed" && (preview.reason === "access" || preview.reason === "session");
  const [kept, setKept] = useState<{ reader: string; preview: DamagePreview }>();
  if (fresh ? kept?.preview !== fresh || kept.reader !== reader : kept && (refused || kept.reader !== reader)) {
    setKept(fresh && { reader, preview: fresh });
  }
  const runId = (gm ?? player)?.runId;
  const last = !fresh && kept && !refused && kept.reader === reader && (runId === undefined || kept.preview.runId === runId) ? kept.preview : undefined;
  const read = fresh ?? last;
  // Whoever left the board has no row. Someone added since has not been read, so nothing is worked out yet.
  const present = members.filter(m => ids.includes(m.instanceId)).map(m => m.instanceId);
  const usable = read && draft?.action === "damage" && !draft.failed && present.length > 0
    && present.every(id => read.recipients.some(({ recipient }) => recipient.instanceId === id))
    ? { ...read, recipients: read.recipients.filter(({ recipient }) => present.includes(recipient.instanceId)) } : undefined;
  const table = !!player && !!read && read.recipients.every(({ facts }) => facts.status !== "known");
  const hit = !usable || !draft ? undefined
    : table ? calculateTableHit(usable, draft.input, draft.damage ?? {}, actionSource, ids.length + missing.length > 1)
      : calculateHit(usable, draft.input, draft.damage ?? {}, actionSource, guardedDamageTargetId);
  const checking = !fresh || missing.length > 0;
  if (hit && (checking || lostFinals(hit, draft?.damage).length)) hit.request = undefined;
  // A hit of an effect says which turn it answers. Once that is gone, or nobody would take damage, there is no such hit.
  if (hit?.request && draft?.link) {
    const { applicationId, dueId } = draft.link;
    hit.request = targets.linked?.now && hit.rows.some(({ result }) => result.status === "damage")
      ? { ...hit.request, link: { applicationId, dueId } } : undefined;
  }
  const snapshot = preview.status === "ready" ? preview.preview : undefined;
  const { facts, changed } = useMemo(() => {
    const facts: Record<number, string> = {};
    const changed: number[] = [];
    for (const entry of snapshot?.recipients ?? []) {
      const id = entry.recipient.instanceId;
      facts[id] = factsKey(entry);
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
    if (!hit || checking || draft?.pending) return;
    if (!changed.length && JSON.stringify(facts) !== JSON.stringify(draft?.reviewedFacts)) {
      targets.rememberFacts(facts);
      return;
    }
    // While a roll turns into an amount agreed at the table, or back, the draft still holds the answers of the other
    // kind. The form settles that first, or the total of the roll would pass for what the table agreed.
    if (!draft?.damage?.answers || player && draft.table !== table) return;
    const answers = Object.fromEntries(hit.rows.filter(row => draft.damage?.answers?.[row.id]).map(row => [row.id, row.review]));
    if (JSON.stringify(answers) !== JSON.stringify(draft.damage.answers)) targets.settleAnswers(answers);
  }, [changed, checking, draft, facts, hit, player, preview, table, targets]);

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
  const reviewed = useMasteryChoices(hit, fresh, asking ? draft?.opening : undefined);
  return { preview, hit: reviewed, table: hit && table, checking, changed, facts };
}
