import { useRef, useState } from "react";
import { DRAKE_ESSENCES, type DrakeEssence } from "shared/DTO/pcSheets/ranger.js";
import type { PcPoolId } from "shared/DTO/pcSheets/types.js";
import { drakeCompanion, drakeSlots, isResistance, drakeStats, drakewardenUnableToAct } from "shared/domain/encounters/dnd5e/pcDrakewarden.js";
import { ownerTurn } from "shared/domain/encounters/dnd5e/pcBeastTurn.js";
import { primalBeastCasting } from "shared/domain/encounters/dnd5e/pcRangerBeast.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { canRun, isBound, usePcSheetAdapter } from "../adapter.js";
import { Check, Entry, Pick } from "../artificer/Controls.js";
import { formatModifier } from "../play/AbilitiesAndSkills.js";
import { poolCounter } from "../play/ResourceCounter.js";
import { UseReaction, useNamedReaction } from "../play/ReactionUse.js";
import { PipCounter } from "../ui/PipCounter.js";
import { DrakeActions } from "./BeastActions.js";
import { Health, OwnerDown, useBeastDesk, type BeastDesk } from "./PrimalCompanion.js";
import styles from "../artificer/Workshop.module.css";
import play from "./PrimalCompanion.module.css";

const TITLE = "Drake Companion";
const elements = DRAKE_ESSENCES.map(type => [type, type[0].toUpperCase() + type.slice(1)] as const);
type Companion = NonNullable<ReturnType<typeof drakeCompanion>>;

export function DrakeCompanion() {
  const { sheet, inGrave } = usePcSheetAdapter();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const companion = drakeCompanion(sheet);
  if (!companion || inGrave) return null;
  const { beast } = companion;
  const { max } = drakeStats(companion, sheet.calculated.proficiency);
  return <>
    <div className={play.open}>
      <Button ref={trigger} size="sm" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        {TITLE} · {beast ? `${beast.essence} · ${beast.hp}/${max} HP` : "none yet"}
      </Button>
    </div>
    {open && <Dialog isOpen onClose={() => setOpen(false)} title={TITLE} className={styles.dialog} returnFocusRef={trigger}>
      <Panel companion={companion} />
    </Dialog>}
  </>;
}

function Panel({ companion }: { companion: Companion }) {
  const { desk, notes } = useBeastDesk();
  const { sheet, beastBoard } = usePcSheetAdapter();
  const { beast, grant } = companion;
  const named = useNamedReaction(entry => entry.kind === "feature" && isResistance(sheet, entry.feature));
  const stats = drakeStats(companion, sheet.calculated.proficiency);
  return <div className={styles.workshop}>
    {notes}
    {beast && <>
      <Entry title={`${stats.size} Dragon`} meta={`AC ${stats.ac} · ${beast.hp}/${stats.max} HP${beast.tempHp ? ` + ${beast.tempHp} temp` : ""}`}>
        <p>Walk 40 ft.{grant.perfected ? " · Fly 40 ft. even while mounted" : grant.fang && " · Fly 40 ft. only while unmounted"}</p>
        <p>Dex save {formatModifier(stats.dexSave)} · Wis save {formatModifier(stats.wisSave)}</p>
        <p>Immune to {beast.essence}.{grant.fang && ` You can ride the drake and have resistance to ${beast.essence} while it’s present.`}</p>
        <Health key={beast.stamp} desk={desk} beast={beast} hp={beast.hp} stats={stats} />
        {sheet.vitals.currentHp < 1 && <OwnerDown key={`death-${beast.stamp}`} desk={desk} beast={beast} />}
      </Entry>
      <DrakeActions desk={desk} drake={beast} />
      <Entry title="Bite" meta={`${formatModifier(stats.attack)} to hit`}>
        <p>1d6 + {stats.piercing} piercing{stats.essenceDice > 0 && ` + ${stats.essenceDice}d6 ${beast.essence}`}</p>
        <p>It acts after your turn. Use your Bonus Action to command it or it takes the Dodge action.</p>
        <p>Infused Strikes · When another creature the drake can see within 30 ft. hits with a weapon, the drake can use its reaction to add 1d6 {beast.essence} damage.</p>
      </Entry>
      {grant.perfected && <Entry title="Reflexive Resistance" meta="Your reaction">
        <p>While the drake is within 30 ft., when either of you takes damage, grant that creature resistance to that instance of damage.</p>
        {named && <UseReaction entry={named} inline />}
        {isBound(sheet.context) && !named && <p>Use My Sheet on the running board to spend your reaction with it.</p>}
        {named && <p>Correct the counter alone below. That takes no reaction.</p>}
        {grant.resistance && canRun(sheet.context, "primalBeast") && <PipCounter inline label="Reflexive Resistance" detail="Per Long Rest" {...poolCounter(grant.resistance)} />}
      </Entry>}
    </>}
    {!beast && grant.breath && beastBoard && <DrakeActions desk={desk} />}
    {grant.breath && <Entry title="Drake’s Breath" meta="Action">
      <p>30 ft. cone from you{beast && " or the drake"} · {stats.breathDice}d6 · Dex save DC {primalBeastCasting(sheet, grant).dc} for half.</p>
      <Payment desk={desk} allowance={grant.breath} breath drake={beast?.stamp} />
    </Entry>}
    <Entry title={beast ? "Replace your drake" : "Summon your drake"} meta="Action · within 30 ft.">
      <p>At 0 HP, on your death or when replaced, the drake vanishes and leaves its gear behind.</p>
      {isBound(sheet.context) ? <p>Summon a drake after this encounter.</p> : grant.summon
        ? <Payment key={beast?.stamp} desk={desk} allowance={grant.summon} stamp={beast?.stamp} />
        : <p>Link the Drake Companion counter in Build to summon a drake.</p>}
    </Entry>
  </div>;
}

/** An element is chosen afresh for each action. An available free use always goes first. */
function Payment({ desk, allowance, stamp, breath, drake }: { desk: BeastDesk; allowance: PcPoolId; stamp?: number; breath?: boolean; drake?: number }) {
  const { sheet, context, beastBoard: board } = usePcSheetAdapter();
  // The drake that was picked. Another one is asked about again.
  const [picked, exhale] = useState<number>();
  const fromDrake = drake !== undefined && picked === drake;
  const [element, choose] = useState<DrakeEssence>();
  const [slot, select] = useState<PcPoolId>();
  const free = sheet.calculated.pools.find(pool => pool.id === allowance)?.current;
  const slots = drakeSlots(sheet, breath ? 3 : 1);
  const paid = !free && slots.some(pool => pool.id === slot);
  if (drakewardenUnableToAct(sheet)) return <p>You can’t take an action right now.</p>;
  if (breath && isBound(context) && !board) return <p>Use Drake’s Breath from My Sheet on the running board.</p>;
  const waiting = !!breath && !!board && (board.locked || !board.own || !ownerTurn(sheet, sheet.play.drakeTurn).action);
  const submit = async () => {
    if (!element || (!free && !paid)) return;
    const cost = paid ? { poolId: slot } : {};
    const done = breath
      ? await desk.run({ type: "breath", damage: element, ...(fromDrake && { stamp: drake }), ...cost }, `You used Drake’s Breath for ${element} damage.`)
      : await desk.run({ type: "summonDrake", essence: element, ...(stamp && { stamp }), ...cost }, `You summoned a drake with ${element} essence.`);
    if (done) {
      choose(undefined);
      select(undefined);
    }
  };
  return <>
    <Pick<DrakeEssence> label={breath ? "Breath damage" : "Draconic Essence"} choices={elements} value={element} change={choose} />
    {free ? <p>One free use per Long Rest. Further uses cost {breath ? "a level 3 or higher slot" : "a spell slot"}.</p>
      : <Pick<PcPoolId> label={breath ? "Breath slot · level 3 or higher" : "Summon slot"} value={slot} change={select}
        choices={slots.map(pool => [pool.id, `${pool.kind === "pact" ? "Pact " : ""}Level ${pool.slotLevel} · ${pool.current} of ${pool.capacity} left`])} />}
    {breath && drake !== undefined && <Check checked={fromDrake} change={checked => exhale(checked ? drake : undefined)}>The cone starts at the drake</Check>}
    {waiting && <p>It takes your action on your turn.</p>}
    <div className={styles.line}>
      <Button variant="primary" disabled={desk.locked || waiting || !element || (!free && !paid)} onClick={() => void submit()}>
        {breath ? "Use Breath" : stamp ? "Replace drake" : "Summon drake"} · {free ? "free" : "spend slot"}
      </Button>
    </div>
  </>;
}
