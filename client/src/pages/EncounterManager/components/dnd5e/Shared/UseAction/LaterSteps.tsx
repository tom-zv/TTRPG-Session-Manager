import type { LaterMoment } from "shared/domain/dnd5e/useRules.js";
import { laterName, stepName } from "shared/domain/dnd5e/useRulesText.js";
import type { EffectApplication, FollowUp } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import { pointedAt } from "shared/domain/encounters/dnd5e/useAction/later.js";
import { laterMoments, stepsOf } from "shared/domain/encounters/dnd5e/useAction/resolve.js";
import { controlsEntity } from "shared/domain/encounters/dnd5e/view.js";
import { Button } from "src/components/Button/Button.js";
import { useBoardHeld } from "../BoardHold.js";
import type { Board } from "../Effects/useEffectPicker.js";

/** Whoever keeps the effect going, if this viewer may act for them now. */
export function casterOf({ targets, viewer }: Board, { source }: Pick<EffectApplication, "source">) {
  if (!targets?.actions || targets.phase !== "running") return undefined;
  return targets.members.find(member => member.instanceId === source && !member.inGrave && !member.inReserve &&
    (viewer.isGm || member.role === "pc" && !member.hidden && controlsEntity(viewer, member)));
}

/** The later moments of an active effect that this viewer can act on. What follows its end waits for the notice of it. */
export const offeredMoments = (board: Board, app: EffectApplication): LaterMoment[] =>
  app.active && casterOf(board, app) ? laterMoments(app.active.rules).filter(moment => moment !== "ends") : [];

/** What a notice asks for, by what that leaves or tests: "Apply Lethargy", "Constitution save". */
function noticeName({ rules: { steps, effect } }: FollowUp["active"], moment: LaterMoment) {
  const step = steps.find(({ when }) => when?.includes(moment))!;
  const keys = step.results.flatMap(result => result.kind === "effect" && result.variant ? [result.variant] : []);
  const variant = effect?.variants?.find(({ key }) => keys.includes(key));
  const name = stepName(step);
  return variant && !step.test ? `Apply ${variant.name}` : name.charAt(0).toUpperCase() + name.slice(1);
}

/** One button for each moment. It opens the form on what happens then, with those the moment points at. Nothing applies by itself. */
export function LaterSteps({ board, app, moments, className, opened }: {
  board: Board; app: EffectApplication | FollowUp; moments: readonly LaterMoment[]; className?: string;
  /** Told whether the form could be opened. */
  opened?: (done: boolean) => void;
}) {
  const held = useBoardHeld();
  const { active } = app, caster = casterOf(board, app), { effects, targets, acting } = board;
  if (!active || !caster || !effects || !moments.length) return null;
  const open = (moment: LaterMoment) => {
    const { instanceId, templateId, controllerRevision = 0 } = caster;
    const pick = { kind: "laterStep", ...("instanceIds" in app && app.applicationId !== undefined ? { applicationId: app.applicationId, noticeId: app.id } : { applicationId: app.id }), moment } as const;
    const rows = stepsOf(active.rules, pick).flatMap(step => (!("instanceIds" in app) ? pointedAt(app, effects, active.rules.steps[step], moment, acting)
      : active.rules.steps[step].targets.who === "affected" ? app.instanceIds : [])
      .filter(id => targets!.members.some(member => member.instanceId === id)).map(target => ({ step, target })));
    const done = board.openUse({ source: { kind: "combatant", instanceId }, ids: [], use: { pick, actor: { instanceId, templateId, controllerRevision }, rows } });
    opened?.(done);
  };
  return <div className={className} role="group" aria-label={`Later steps of ${active.owner.name}`}>
    {moments.map(moment => <Button key={moment} size="sm" disabled={held || !!targets?.draft?.pending} onClick={() => open(moment)}>{"instanceIds" in app ? noticeName(active, moment) : laterName(moment, active.owner.kind)}</Button>)}
  </div>;
}
