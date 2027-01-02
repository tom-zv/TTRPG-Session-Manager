import { useRef, useState } from "react";
import { DRAKE_ESSENCES, type DrakeEssence } from "shared/DTO/pcSheets/ranger.js";
import type { PcPoolId } from "shared/DTO/pcSheets/types.js";
import { drakeCompanion, drakeSlots, isResistance, drakeStats } from "shared/domain/encounters/dnd5e/pcDrakewarden.js";
import { offeredUses } from "shared/domain/encounters/dnd5e/useAction/bind.js";
import { rangerUnable } from "shared/domain/encounters/dnd5e/pcBeastBody.js";
import { primalBeastCasting } from "shared/domain/encounters/dnd5e/pcRangerBeast.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { canRun, isBound, usePcSheetAdapter } from "../adapter.js";
import { Entry, Pick } from "../artificer/Controls.js";
import { formatModifier } from "../play/AbilitiesAndSkills.js";
import { poolCounter } from "../play/ResourceCounter.js";
import { UseReaction, useNamedReaction } from "../play/ReactionUse.js";
import { PipCounter } from "../ui/PipCounter.js";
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
      <Panel companion={companion} close={() => setOpen(false)} />
    </Dialog>}
  </>;
}

function Panel({ companion, close }: { companion: Companion; close: () => void }) {
  const { desk, notes } = useBeastDesk();
  const { sheet } = usePcSheetAdapter();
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
    {grant.breath && <Entry title="Drake’s Breath" meta="Action">
      <p>30 ft. cone from you{beast && " or the drake"} · {stats.breathDice}d6 · Dex save DC {primalBeastCasting(sheet, grant).dc} for half.</p>
      <Payment desk={desk} allowance={grant.breath} breath={close} />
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
function Payment({ desk, allowance, stamp, breath }: { desk: BeastDesk; allowance: PcPoolId; stamp?: number; breath?: () => void }) {
  const { sheet, useInEncounter: openUse } = usePcSheetAdapter();
  const [element, choose] = useState<DrakeEssence>();
  const [slot, select] = useState<PcPoolId>();
  const free = sheet.calculated.pools.find(pool => pool.id === allowance)?.current;
  const slots = drakeSlots(sheet, breath ? 3 : 1);
  const paid = !free && slots.some(pool => pool.id === slot);
  if (rangerUnable(sheet)) return <p>You can’t take an action right now.</p>;
  const live = isBound(sheet.context) && offeredUses(sheet).find(({ feature, use }) =>
    use.key === "drake-breath" && feature.poolIds?.includes(allowance));
  // The encounter takes the slot of a repeat itself. An older record of the feature has no price there: the sheet pays first.
  const priced = !!(live && live.use.slot);
  const launch = live && breath && openUse && <Button variant="primary" disabled={desk.locked || priced && !free && !slots.length} onClick={() => {
    breath();
    openUse({ kind: "feature", featureId: live.feature.id, use: live.use.key });
  }}>{free ? "Use Breath in encounter" : priced ? "Use Breath in encounter · spend slot" : "Apply paid Breath"}</Button>;
  if (launch && (free || priced)) return <>{launch}<p>{free ? "Choose the damage type and targets there. This spends the free use and marks your action."
    : slots.length ? "Choose the slot, the damage type and the targets there. That spends the slot and marks your action." : "The free use is gone and no slot of level 3 or higher is left."}</p></>;
  const submit = async () => {
    if (!element || (!free && !paid)) return;
    const cost = paid ? { poolId: slot } : {};
    const done = breath
      ? await desk.run({ type: "breath", damage: element, ...cost }, launch ? `Slot spent. Apply ${element} damage in the encounter.` : `You used Drake’s Breath for ${element} damage.`)
      : await desk.run({ type: "summonDrake", essence: element, ...(stamp && { stamp }), ...cost }, `You summoned a drake with ${element} essence.`);
    if (done) {
      choose(undefined);
      select(undefined);
    }
  };
  return <>
    {launch && <>
      {launch}
      <p>After paying for Breath, choose Already marked and mark your action separately. Undo on the board leaves the slot spent.</p>
      <strong>Pay on the sheet only</strong>
    </>}
    <Pick<DrakeEssence> label={breath ? "Breath damage" : "Draconic Essence"} choices={elements} value={element} change={choose} />
    {free ? <p>One free use per Long Rest. Further uses cost {breath ? "a level 3 or higher slot" : "a spell slot"}.</p>
      : <Pick<PcPoolId> label={breath ? "Breath slot · level 3 or higher" : "Summon slot"} value={slot} change={select}
        choices={slots.map(pool => [pool.id, `${pool.kind === "pact" ? "Pact " : ""}Level ${pool.slotLevel} · ${pool.current} of ${pool.capacity} left`])} />}
    <div className={styles.line}>
      <Button variant="primary" disabled={desk.locked || !element || (!free && !paid)} onClick={() => void submit()}>
        {launch ? "Pay for Breath" : breath ? "Use Breath" : stamp ? "Replace drake" : "Summon drake"} · {free ? "free" : "spend slot"}
      </Button>
    </div>
  </>;
}
