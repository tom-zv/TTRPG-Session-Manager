import type { LaterMoment } from "shared/domain/dnd5e/spellCast.js";
import { LATER_NAMES } from "shared/domain/dnd5e/spellCastText.js";
import type { EffectApplication } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import { pointedAt } from "shared/domain/encounters/dnd5e/useAction/later.js";
import { laterMoments, stepsOf } from "shared/domain/encounters/dnd5e/useAction/resolve.js";
import { controlsEntity } from "shared/domain/encounters/dnd5e/view.js";
import { Button } from "src/components/Button/Button.js";
import { useBoardHeld } from "../BoardHold.js";
import type { Board } from "../Effects/useEffectPicker.js";

/** Whoever keeps the spell going, if this viewer may act for them now. */
function casterOf({ targets, viewer }: Board, { source }: EffectApplication) {
  if (!targets?.actions || targets.phase !== "running") return undefined;
  return targets.members.find(member => member.instanceId === source && !member.inGrave && !member.inReserve &&
    (viewer.isGm || member.role === "pc" && !member.hidden && controlsEntity(viewer, member)));
}

/** The later moments of an active spell that this viewer can act on. */
export const offeredMoments = (board: Board, app: EffectApplication): LaterMoment[] =>
  app.active && casterOf(board, app) ? laterMoments(app.active.spell.cast) : [];

/** One button for each moment. It opens the form on what the spell does then, with those the moment points at. Nothing applies by itself. */
export function LaterSteps({ board, app, moments, className, opened }: {
  board: Board; app: EffectApplication; moments: readonly LaterMoment[]; className?: string;
  /** Told whether the form could be opened. */
  opened?: (done: boolean) => void;
}) {
  const held = useBoardHeld();
  const { active } = app, caster = casterOf(board, app), { effects, targets, acting } = board;
  if (!active || !caster || !effects || !moments.length) return null;
  const open = (moment: LaterMoment) => {
    const { instanceId, templateId, controllerRevision = 0 } = caster;
    const pick = { kind: "laterStep", applicationId: app.id, moment } as const;
    const rows = stepsOf(active.spell.cast, pick).flatMap(step => pointedAt(app, effects, active.spell.cast.steps[step], moment, acting)
      .filter(id => targets!.members.some(member => member.instanceId === id)).map(target => ({ step, target })));
    const done = board.openUse({ source: { kind: "combatant", instanceId }, ids: [], use: { pick, actor: { instanceId, templateId, controllerRevision }, rows } });
    opened?.(done);
  };
  return <div className={className} role="group" aria-label={`Later steps of ${active.spell.name}`}>
    {moments.map(moment => <Button key={moment} size="sm" disabled={held || !!targets?.draft?.pending} onClick={() => open(moment)}>{LATER_NAMES[moment]}</Button>)}
  </div>;
}
