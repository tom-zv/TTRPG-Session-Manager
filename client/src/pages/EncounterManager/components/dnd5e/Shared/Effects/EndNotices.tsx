import { useState } from "react";
import type { EffectChange } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { ApplicationSource } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import { castStepText } from "shared/domain/dnd5e/spellCastText.js";
import { controlsEntity } from "shared/domain/encounters/dnd5e/view.js";
import { Button } from "src/components/Button/Button.js";
import { useBoardHeld } from "../BoardHold.js";
import { casterOf, LaterSteps } from "../UseAction/LaterSteps.js";
import { memberLabel, shownEffectName, type Board } from "./useEffectPicker.js";
import own from "./TurnReminders.module.css";

/**
 * What a spell asks of the table as it ends: for the GM, and for whoever controls the creature or the caster. It says so and
 * offers the step. A creature that left play is named to the GM alone. Nothing is applied, removed or ended without a press, since temporary HP can come from something else.
 */
export function EndNotices({ board }: { board: Board }) {
  const held = useBoardHeld();
  const [sending, setSending] = useState(false);
  const { effects, viewer, members, targets } = board;
  if (!effects || !targets?.actions || targets.phase !== "running") return null;
  const { actions, version } = targets;
  const disabled = held || sending || !!targets.draft?.pending;
  const send = async (command: EffectChange) => {
    setSending(true);
    try { await actions.effects.apply(version, command); } finally { setSending(false); }
  };
  const find = (id: ApplicationSource) => members.find(member => member.instanceId === id);
  const mine = (id: ApplicationSource) => { const member = find(id); return viewer.isGm || !!member && controlsEntity(viewer, member); };
  const nameOf = (id: number) => { const member = find(id); return member && memberLabel(member, viewer.isGm); };
  /** Temporary HP, where this viewer is shown them. */
  const tempOf = (id: number) => { const member = find(id); return member && board.hpDisplay(member) === "exact" ? member.tempHp : undefined; };
  const spellOf = (app: { source: ApplicationSource; formerSources?: number[] }, name: string) => shownEffectName(viewer, members, { ...app, snapshot: { name } });

  const spent = effects.applications.flatMap(app => app.active?.spell.cast.effect?.endsWithoutTempHp ? app.recipients.flatMap(({ id, instanceId, dormant }) => {
    const name = nameOf(instanceId), spell = spellOf(app, app.active!.spell.name);
    if (dormant || !name || find(instanceId)!.inGrave || tempOf(instanceId) !== 0 || !mine(app.source) && !mine(instanceId)) return [];
    return [<div key={`${app.id}:${id}`} className={own.offer}>
      <span><strong>{name}</strong> has no temporary HP left. {spell} ends then.</span>
      <span className={own.steps}><Button size="sm" disabled={disabled} onClick={() => void send({ type: "remove", applicationId: app.id, revision: app.revision, recipientId: id })}>End {spell}</Button></span>
    </div>];
  }) : []);

  const ended = (effects.followUps ?? []).flatMap(row => {
    const { cast, name } = row.active.spell;
    const last = cast.steps.filter(({ when }) => when?.includes("ends"));
    /** That only temporary HP are left to take back tells how many there are, so it is for whoever sees them. */
    const said = !!cast.effect?.afterwards || last.length > 0;
    const shown = row.instanceIds.filter(id => viewer.isGm ? said || tempOf(id) : nameOf(id) && !find(id)!.inGrave && (mine(row.source) || mine(id)) && (said || tempOf(id)));
    if (!shown.length) return [];
    const left = cast.effect?.losesTempHp ? shown.filter(id => tempOf(id)) : [];
    const spell = spellOf(row, name);
    const byHand = viewer.isGm && !casterOf(board, row) ? last : [];
    return [<div key={row.id} className={own.offer}>
      <span><strong>{spell}</strong> ended on {shown.map(id => nameOf(id) ?? "someone no longer here").join(", ")}.{cast.effect?.afterwards && ` ${cast.effect.afterwards}`}
        {left.map(id => ` ${nameOf(id)} still has ${tempOf(id)} temporary HP: what the spell gave goes now, anything else stays.`)}
        {byHand.map(step => ` ${castStepText(step, { level: row.active.spell.level, effect: cast.effect })}.`)}{byHand.length > 0 && ` Cast at level ${row.active.castLevel}${row.active.dc === undefined ? "" : `, DC ${row.active.dc}`}. The caster cannot act, so resolve this by hand.`}</span>
      <span className={own.steps}>
        {last.length > 0 && <LaterSteps board={board} app={row} moments={["ends"]} className={own.steps} />}
        <Button size="sm" variant="ghost" disabled={disabled} aria-label={`Done with the end of ${spell}`} onClick={() => void send({ type: "followed", followUpId: row.id, instanceIds: shown })}>Done</Button>
      </span>
    </div>];
  });
  return spent.length + ended.length > 0 && <div className={own.offers} role="status" aria-label="Ended spells">{ended}{spent}</div>;
}
