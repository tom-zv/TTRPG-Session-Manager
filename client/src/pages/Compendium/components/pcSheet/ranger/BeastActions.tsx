import { useState } from "react";
import { BEAST_MANEUVERS, BEAST_ORDERS, type BeastOrderName, type BeastTurn, type BondedBeast, type Drake, type PrimalBeast, type PrimalBeastGrant } from "shared/DTO/pcSheets/ranger.js";
import { SPECIALIZATIONS } from "shared/domain/encounters/dnd5e/pcPetFamilies.js";
import { activeSpecialization, petFamily } from "shared/domain/encounters/dnd5e/pcRangerBeast.js";
import { ownerTurn, rangerUnable } from "shared/domain/encounters/dnd5e/pcBeastTurn.js";
import { Button } from "src/components/Button/Button.js";
import { isBound, usePcSheetAdapter } from "../adapter.js";
import { Check, Entry, Pick } from "../artificer/Controls.js";
import type { BeastDesk } from "./PrimalCompanion.js";
import styles from "../artificer/Workshop.module.css";

const names = { strike: "Beast’s Strike", multiattack: "Multiattack", dash: "Dash", disengage: "Disengage", dodge: "Dodge", help: "Help", other: "Other action" };

interface Row { desk: BeastDesk; locked: boolean }

/** What the owner has left, with the one press that records an attack of their own. */
export function OwnerAttacks({ desk, locked, stamp, turn }: Row & { stamp?: number; turn?: Pick<BeastTurn, "attacks" | "action" | "bonus"> }) {
  const { sheet } = usePcSheetAdapter();
  const { bonus, attacks } = ownerTurn(sheet, turn);
  return <>
    <p>{bonus ? "Bonus Action available" : "Bonus Action spent"} · {attacks} Ranger {attacks === 1 ? "attack" : "attacks"} left</p>
    <div className={styles.line}><Button disabled={locked || !attacks} onClick={() => void desk.run({ type: "attack", ...(stamp !== undefined && { stamp }) }, "Ranger attack used.")}>Use one Ranger attack</Button></div>
  </>;
}

function Share({ desk, locked, stamp, spell }: Row & { stamp: number; spell: NonNullable<BeastTurn["spell"]> }) {
  return <div className={styles.line}>{spell.shared ? <p>Shared {spell.name}.</p> : <>
    <p>If you cast {spell.name} on yourself and the beast is within 30 ft., include it at no extra cost.</p>
    <Button disabled={locked} onClick={() => void desk.run({ type: "share", stamp, castAt: spell.at, selfWithin30: true }, "Spell shared.")}>Confirm and share</Button>
  </>}</div>;
}

export function BeastReaction({ desk, locked, stamp, spent, name = "beast" }: Row & { stamp: number; spent: boolean; name?: string }) {
  const title = name.charAt(0).toUpperCase() + name.slice(1);
  return <div className={styles.line}>
    <Button disabled={locked || spent} onClick={() => void desk.run({ type: "reaction", stamp }, `${title} reaction spent.`)}>
      {spent ? `${title} reaction spent` : `Use ${name} reaction`}
    </Button>
  </div>;
}

const bondNames = { ...names, strike: "Attack" };

/** The 2014 companion's turn. An order costs the Ranger's action, and from level 7 three of them can cost a Bonus Action. */
export function BondActions({ desk, grant, beast, multiattack }: { desk: BeastDesk; grant: PrimalBeastGrant; beast: BondedBeast; multiattack: boolean }) {
  const { beastBoard: board, sheet, context } = usePcSheetAdapter();
  const [order, choose] = useState<BeastOrderName>("strike");
  const [absent, leave] = useState(false);
  if (!board) return isBound(context) ? <p>Use My Sheet on the bound copy to command your beast.</p> : null;
  const { stamp, turn = {} } = beast;
  const down = rangerUnable(sheet);
  const free = down || absent;
  const locked = desk.locked || board.locked;
  const left = ownerTurn(sheet, turn);
  const choices = BEAST_ORDERS.filter(key => free ? key !== "multiattack" || multiattack
    : key !== "dodge" && key !== "other" && (key !== "multiattack" || multiattack && grant.fury)).map(key => [key, bondNames[key]] as const);
  const chosen = choices.some(([key]) => key === order) ? order : "strike";
  const attack = chosen === "strike" || chosen === "multiattack";
  const give = (cost: "action" | "bonus" | "free") => desk.run({ type: "order", order: chosen, cost, stamp, ...(cost === "free" && absent && !down && { absent }) },
    cost === "free" ? "The beast acts on its own." : "Order given.");
  const spell = grant.share && turn.spell;
  return <Entry title="Companion turn" meta={board.own ? "Your turn" : "Another turn"}>
    {board.own && <>
      {turn.order && turn.order !== "spell" ? <p>{turn.order === "strike" && turn.cost === "action" && grant.fury ? "Two attacks" : bondNames[turn.order]}
        {" · "}{turn.cost === "action" ? "Action spent" : turn.cost === "bonus" ? "Bonus Action spent" : "No order needed"}</p>
        : <>
          <p>{down ? "You’re incapacitated. The beast chooses its own action." : "The beast Dodges unless you give an order."}</p>
          {!down && <Check checked={absent} change={leave}>I’m away from the beast, so it acts on its own</Check>}
          <Pick label="Beast action" choices={choices} value={chosen} change={choose} />
          <div className={styles.line}>
            {free ? <Button disabled={locked} onClick={() => void give("free")}>Act independently</Button> : <>
              <Button disabled={locked || !(attack ? left.command : left.action)} onClick={() => void give("action")}>Command · Action</Button>
              {grant.training && <Button disabled={locked || attack || !left.bonus} onClick={() => void give("bonus")}>Command · Bonus Action</Button>}
              <Button disabled={locked} onClick={() => void desk.run({ type: "order", cost: "free", order: "dodge", stamp }, "The beast Dodges.")}>Dodge for free</Button>
            </>}
          </div>
        </>}
      {!down && <OwnerAttacks desk={desk} locked={locked} stamp={stamp} turn={turn} />}
    </>}
    {spell && <Share desk={desk} locked={locked} stamp={stamp} spell={spell} />}
    <BeastReaction desk={desk} locked={locked} stamp={stamp} spent={!!turn.reaction} />
    <p>Resolve movement, targets, rolls and damage at the table.</p>
  </Entry>;
}

const drakeNames = { ...names, strike: "Bite" };
const DRAKE_ORDERS = BEAST_ORDERS.filter(key => key !== "multiattack");

/** The drake's turn follows its Ranger's. The order is given and paid before it. */
export function DrakeActions({ desk, drake }: { desk: BeastDesk; drake?: Drake }) {
  const { beastBoard: board, sheet, context } = usePcSheetAdapter();
  const [order, choose] = useState<BeastOrderName>("strike");
  const [own, act] = useState<BeastOrderName>("dodge");
  if (!board) return isBound(context) ? <p>Use My Sheet on the bound copy to command your drake.</p> : null;
  const turn = sheet.play.drakeTurn;
  const locked = desk.locked || board.locked;
  const down = rangerUnable(sheet);
  const { bonus } = ownerTurn(sheet, turn);
  const title = (key: NonNullable<BeastTurn["order"]>) => key === "spell" ? "Spell" : drakeNames[key];
  const due = drake && turn?.due;
  const ordered = due?.order;
  const next: BeastOrderName = ordered && ordered !== "spell" ? ordered : down ? own : "dodge";
  return <Entry title={drake ? "Drake’s turn" : "Your turn"} meta={due && !due.acted ? "Now" : board.own ? "Your turn" : "Another turn"}>
    {due && (due.acted ? <p>The drake acted · {title(due.acted)}</p> : <>
      <p>{ordered ? `The drake follows your order · ${title(ordered)}.` : down ? "You’re incapacitated. The drake chooses its own action." : "No order was given, so the drake Dodges."}</p>
      {!ordered && down && <Pick label="Drake action" choices={DRAKE_ORDERS.map(key => [key, drakeNames[key]] as const)} value={own} change={act} />}
      <div className={styles.line}><Button disabled={locked} onClick={() => void desk.run({ type: "act", stamp: drake.stamp, order: next }, `The drake acted · ${title(next)}.`)}>Drake acts · {title(next)}</Button></div>
    </>)}
    {board.own && <>
      {drake && (turn?.order ? <p>Ordered · {title(turn.order)} · Bonus Action spent. It acts right after your turn.</p> : !down && <>
        <p>The drake acts right after your turn. It Dodges unless you give an order.</p>
        <Pick label="Order for the drake" choices={DRAKE_ORDERS.map(key => [key, drakeNames[key]] as const)} value={order} change={choose} />
        <div className={styles.line}>
          <Button disabled={locked || !bonus} onClick={() => void desk.run({ type: "order", cost: "bonus", order, stamp: drake.stamp }, "Order given.")}>Command · Bonus Action</Button>
        </div>
      </>)}
      {!down && <OwnerAttacks desk={desk} locked={locked} stamp={drake?.stamp} turn={turn} />}
    </>}
    {drake && <BeastReaction desk={desk} locked={locked} stamp={drake.stamp} spent={!!turn?.reaction} name="drake" />}
    <p>Resolve movement, targets, rolls and damage at the table.</p>
  </Entry>;
}

export function BeastActions({ desk, grant, beast }: { desk: BeastDesk; grant: PrimalBeastGrant; beast: PrimalBeast }) {
  const { beastBoard: board, markBoard, sheet, context } = usePcSheetAdapter();
  const [order, choose] = useState<NonNullable<BeastTurn["order"]>>("strike");
  const [extra, add] = useState<NonNullable<BeastTurn["maneuver"]> | "">("");
  if (!board) return isBound(context) ? <p>Use My Sheet on the bound copy to command your beast.</p> : null;
  const { stamp, turn = {} } = beast;
  const down = rangerUnable(sheet);
  const locked = desk.locked || board.locked;
  const pet = petFamily(grant, beast);
  const older = grant.printing === "tce";
  const title = (key: NonNullable<BeastTurn["order"]>) => older && key === "strike" ? "Attack" : key === "spell" ? `Cast ${pet ? SPECIALIZATIONS[pet.specialization].spell : "its spell"}` : names[key];
  const cast = !!activeSpecialization(grant, beast) && !sheet.play.beastSpellSpent;
  const choices = [...BEAST_ORDERS.filter(key => key !== "multiattack").map(key => [key, title(key)] as const), ...(cast ? [["spell", title("spell")] as const] : [])];
  // A spell that has gone since it was picked asks again. It never turns into another order.
  const gone = order === "spell" && !cast;
  const command = (cost: "bonus" | "free", describe: string) => desk.run({
    ...(order === "spell" ? { type: "spell" } : { type: "order", order }), cost, stamp, ...(cost === "bonus" && !older && grant.training && extra && { maneuver: extra }),
  }, order === "spell" ? `${title(order)}: the beast’s use is spent until your next Long Rest.` : describe);
  const { bonus, attacks } = ownerTurn(sheet, turn);
  const mark = markBoard?.beastMark;
  const quarry = mark && markBoard.quarries.find(row => row.id === mark.quarryId);
  const spell = grant.share && turn.spell;
  const strike = older ? grant.fury ? "Two attacks" : "One attack" : grant.fury ? "Two Strikes" : "One Strike";
  return <Entry title="Companion turn" meta={board.own ? "Your turn" : "Another turn"}>
    {board.own && <>
      {turn.order ? <p>{turn.order === "strike" && turn.cost !== "free" ? strike : title(turn.order)}
        {turn.maneuver && " + " + names[turn.maneuver]} · {turn.cost === "bonus" ? "Bonus Action spent" : turn.cost === "attack" ? "Attack exchanged" : "No order needed"}</p>
        : <>
          <p>{down ? "You’re incapacitated. The beast chooses its own action." : "The beast Dodges unless you give an order."}</p>
          <Pick label="Beast action" choices={choices} value={order} change={choose} />
          {!older && grant.training && !down && bonus && <Pick label="Extra maneuver with Bonus Action" value={extra} change={add}
            choices={[["", "None"], ...BEAST_MANEUVERS.map(key => [key, names[key]] as const)]} />}
          <div className={styles.line}>
            {down ? <Button disabled={locked || gone} onClick={() => void command("free", title(order))}>Act independently</Button>
              : <>
                <Button disabled={locked || gone || !bonus} onClick={() => void command("bonus", "Order given.")}>Command · Bonus Action</Button>
                <Button disabled={locked || !attacks} onClick={() => void desk.run({ type: "order", cost: "attack", order: "strike", stamp }, "Attack exchanged.")}>
                  Trade one attack for {older ? "its attack" : "Strike"}
                </Button>
                <Button disabled={locked} onClick={() => void desk.run({ type: "order", cost: "free", order: "dodge", stamp }, "The beast Dodges.")}>Dodge for free</Button>
              </>}
          </div>
        </>}
      {!down && <OwnerAttacks desk={desk} locked={locked} stamp={stamp} turn={turn} />}
    </>}
    {spell && <Share desk={desk} locked={locked} stamp={stamp} spell={spell} />}
    <BeastReaction desk={desk} locked={locked} stamp={stamp} spent={!!turn.reaction} />
    {!older && grant.fury && (turn.markedHit ? <p>First marked hit this turn · add {turn.markedHit} Force once.</p>
      : mark && quarry && <div className={styles.line}>
        <Button disabled={locked} onClick={() => void desk.run({ type: "markedHit", stamp, applicationId: mark.applicationId, quarryId: mark.quarryId },
          "Marked hit recorded.")}>First hit on {quarry.name} · +{grant.markDie ?? "1d6"} Force</Button>
      </div>)}
    <p>Resolve movement, targets, rolls and damage at the table.</p>
  </Entry>;
}
