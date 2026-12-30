import { useState } from "react";
import { BEAST_MANEUVERS, BEAST_ORDERS, type BeastTurn, type PrimalBeast, type PrimalBeastGrant } from "shared/DTO/pcSheets/ranger.js";
import { rangerUnable } from "shared/domain/encounters/dnd5e/pcBeastTurn.js";
import { Button } from "src/components/Button/Button.js";
import { isBound, usePcSheetAdapter } from "../adapter.js";
import { Entry, Pick } from "../artificer/Controls.js";
import type { BeastDesk } from "./PrimalCompanion.js";
import styles from "../artificer/Workshop.module.css";

const names = { strike: "Beast’s Strike", dash: "Dash", disengage: "Disengage", dodge: "Dodge", help: "Help", other: "Other action" };

export function BeastActions({ desk, grant, beast }: { desk: BeastDesk; grant: PrimalBeastGrant; beast: PrimalBeast }) {
  const { beastBoard: board, markBoard, sheet, context } = usePcSheetAdapter();
  const [order, choose] = useState<NonNullable<BeastTurn["order"]>>("strike");
  const [extra, add] = useState<NonNullable<BeastTurn["maneuver"]> | "">("");
  if (!board) return isBound(context) ? <p>Use My Sheet on the bound copy to command your beast.</p> : null;
  const { stamp, turn = {} } = beast;
  const down = rangerUnable(sheet);
  const locked = desk.locked || board.locked;
  const attacks = turn.action ? 0 : Math.max(0, sheet.calculated.attacksPerAction - (turn.attacks ?? 0));
  const mark = markBoard?.beastMark;
  const quarry = mark && markBoard.quarries.find(row => row.id === mark.quarryId);
  const spell = grant.share && turn.spell;
  const strike = grant.fury ? "Two Strikes" : "One Strike";
  return <Entry title="Companion turn" meta={board.own ? "Your turn" : "Another turn"}>
    {board.own && <>
      {turn.order ? <p>{turn.order === "strike" && turn.cost !== "free" ? strike : names[turn.order]}
        {turn.maneuver && " + " + names[turn.maneuver]} · {turn.cost === "bonus" ? "Bonus Action spent" : turn.cost === "attack" ? "Attack exchanged" : "No order needed"}</p>
        : <>
          <p>{down ? "You’re incapacitated. The beast chooses its own action." : "The beast Dodges unless you give an order."}</p>
          <Pick label="Beast action" choices={BEAST_ORDERS.map(key => [key, names[key]] as const)} value={order} change={choose} />
          {grant.training && !down && !turn.bonus && <Pick label="Extra maneuver with Bonus Action" value={extra} change={add}
            choices={[["", "None"], ...BEAST_MANEUVERS.map(key => [key, names[key]] as const)]} />}
          <div className={styles.line}>
            {down ? <Button disabled={locked} onClick={() => void desk.run({ type: "order", cost: "free", order, stamp }, names[order])}>Act independently</Button>
              : <>
                <Button disabled={locked || !!turn.bonus} onClick={() => void desk.run({
                  type: "order", cost: "bonus", order, stamp, ...(grant.training && extra && { maneuver: extra }),
                }, "Order given.")}>Command · Bonus Action</Button>
                <Button disabled={locked || !attacks} onClick={() => void desk.run({ type: "order", cost: "attack", order: "strike", stamp }, "Attack exchanged.")}>
                  Trade one attack for Strike
                </Button>
                <Button disabled={locked} onClick={() => void desk.run({ type: "order", cost: "free", order: "dodge", stamp }, "The beast Dodges.")}>Dodge for free</Button>
              </>}
          </div>
        </>}
      {!down && <>
        <p>{turn.bonus ? "Bonus Action spent" : "Bonus Action available"} · {attacks} Ranger {attacks === 1 ? "attack" : "attacks"} left</p>
        <div className={styles.line}><Button disabled={locked || !attacks} onClick={() => void desk.run({ type: "attack", stamp }, "Ranger attack used.")}>Use one Ranger attack</Button></div>
      </>}
    </>}
    {spell && <div className={styles.line}>{spell.shared ? <p>Shared {spell.name}.</p> : <>
      <p>If you cast {spell.name} on yourself and the beast is within 30 ft., include it at no extra cost.</p>
      <Button disabled={locked} onClick={() => void desk.run({ type: "share", stamp, castAt: spell.at, selfWithin30: true }, "Spell shared.")}>Confirm and share</Button>
    </>}</div>}
    <div className={styles.line}>
      <Button disabled={locked || !!turn.reaction} onClick={() => void desk.run({ type: "reaction", stamp }, "Beast reaction spent.")}>
        {turn.reaction ? "Beast reaction spent" : "Use beast reaction"}
      </Button>
    </div>
    {grant.fury && (turn.markedHit ? <p>First marked hit this turn · add {turn.markedHit} Force once.</p>
      : mark && quarry && <div className={styles.line}>
        <Button disabled={locked} onClick={() => void desk.run({ type: "markedHit", stamp, applicationId: mark.applicationId, quarryId: mark.quarryId },
          "Marked hit recorded.")}>First hit on {quarry.name} · +{grant.markDie ?? "1d6"} Force</Button>
      </div>)}
    <p>Resolve movement, targets, rolls and damage at the table.</p>
  </Entry>;
}
