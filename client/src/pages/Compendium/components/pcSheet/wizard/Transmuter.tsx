import { useState } from "react";
import { Button } from "src/components/Button/Button.js";
import { ConfirmDialog } from "src/components/ConfirmDialog/ConfirmDialog.js";
import { STONE_BENEFITS, type StoneBenefit, type StonePower } from "shared/DTO/pcSheets/wizard.js";
import { canChangeStone, stoneBenefits } from "shared/domain/encounters/dnd5e/pcWizard/stone.js";
import { ShapeShifter } from "./ShapeShifter.js";
import { wizardSlots } from "shared/domain/encounters/dnd5e/pcWizard/pools.js";
import { activeWizardForm } from "shared/domain/encounters/dnd5e/pcWizard/shape.js";
import { Check, Group, slotText, usesLeft, type WizardPanel } from "./controls.js";
import styles from "./Wizard.module.css";

const labels: Record<StoneBenefit, string> = {
  acid: "Acid resistance", cold: "Cold resistance", fire: "Fire resistance", lightning: "Lightning resistance",
  poison: "Poison resistance", thunder: "Thunder resistance", darkvision: "+60 ft. Darkvision", speed: "+10 ft. Speed",
  "mighty-build": "Mighty Build", tremorsense: "Tremorsense 30 ft.",
};
const powers: Record<StonePower, string> = { transformation: "Major Transformation", life: "Restore Life", panacea: "Panacea", youth: "Restore Youth" };

function MasterTransmuter({ panel }: { panel: WizardPanel }) {
  const { sheet, locked, run } = panel;
  const [effect, select] = useState<StonePower>("panacea");
  const [confirm, ask] = useState(false);
  const [payment, pay] = useState("");
  const slot = wizardSlots(sheet, 7).find(row => row.id === payment && row.current);
  const armor = effect === "life" ? sheet.calculated.untrainedArmor : undefined;
  const use = () => {
    ask(false);
    void run({ kind: "masterStone", effect, ...(slot && { slot: slot.id }) },
      powers[effect] + " · " + (slot ? "slot spent, stone preserved." : "stone consumed."));
  };
  return <Group title="Master Transmuter · Magic action">
    <label className={styles.field}>Effect
      <select value={effect} onChange={event => select(event.target.value as StonePower)}>
        {Object.entries(powers).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
      </select>
    </label>
    {effect === "panacea" && <p>Heal half the target’s maximum HP ({Math.floor(sheet.vitals.fullHp / 2)} for you). End Poisoned and Petrified. Clear magical contagions, curses and cursed attunements with the GM.</p>}
    {effect === "youth" && <p>A willing target loses Exhaustion and appears 3d10 years younger, down to young adulthood.</p>}
    {effect === "transformation" && <p>Handle a nonmagical object for 10 minutes. Up to a 10 ft. cube or eight linked 5 ft. cubes. Keep similar size and mass, with equal or lower value.</p>}
    {effect === "life" && <p>Cast Raise Dead using the stone in place of material components. No spell slot required.</p>}
    <label className={styles.field}>Cost
      <select value={payment} onChange={event => pay(event.target.value)}>
        <option value="">Let the stone crumble</option>
        {wizardSlots(sheet, 7).filter(row => row.current).map(row => <option key={row.id} value={row.id}>Preserve stone · {slotText(row)}</option>)}
      </select>
    </label>
    <Button variant={slot ? "primary" : "danger"} disabled={locked || !!armor || (!!payment && !slot)} title={armor?.reason} onClick={() => slot ? use() : ask(true)}>
      {slot ? "Use " + powers[effect] + " and spend slot" : "Consume stone for " + powers[effect]}
    </Button>
    <ConfirmDialog isOpen={confirm} title="Consume your stone?" danger message="Its benefits end now. You can create a new one after a Long Rest."
      confirmLabel="Consume stone" onCancel={() => ask(false)} onConfirm={use} />
  </Group>;
}

function StonePicker({ panel, initial }: { panel: WizardPanel; initial: StoneBenefit[] }) {
  const [chosen, choose] = useState(initial);
  const { has, state, locked, run } = panel;
  const potent = has("potentStone");
  const available = potent ? STONE_BENEFITS : STONE_BENEFITS.slice(0, -2);
  return <Group title={state.stoneReady ? "Create a stone" : "Change benefits"}>
    <p>Choose {potent ? "up to two distinct benefits" : "one benefit"}. Constitution save proficiency is automatic.</p>
    {available.map(id => <Check key={id} checked={chosen.includes(id)} disabled={potent && chosen.length >= 2 && !chosen.includes(id)}
      onChange={value => choose(!value ? chosen.filter(other => other !== id) : potent ? [...chosen, id] : [id])}>
      {labels[id]}
    </Check>)}
    <Button disabled={locked || (!potent && !chosen.length)} onClick={() => void run({ kind: "stone", benefits: chosen }, "Stone benefits saved.")}>
      {state.stoneReady ? "Create and carry" : "Change stone"}
    </Button>
  </Group>;
}

function Stone({ panel }: { panel: WizardPanel }) {
  const { sheet, entry, state, locked, run, canWrite, has } = panel;
  const held = stoneBenefits(sheet.build, entry);
  const perks = state.lentStone ?? held;
  const carry = new Map([["tiny", 15], ["small", 15], ["medium", 30], ["large", 60], ["huge", 120], ["gargantuan", 120]]);
  const multiplier = carry.get(sheet.entity.size.toLowerCase());
  return <>
    <Group title="Transmuter’s Stone">
      {perks ? <>
        <p>{state.lentStone ? "Loaned" : "Carried · spellcasting focus"} · Constitution save proficiency{perks.map(id => " · " + labels[id])}</p>
        {perks.includes("mighty-build") && <p>Advantage on Strength saves · count one size larger for carrying
          {multiplier && !state.lentStone && " (" + multiplier * sheet.calculated.abilities.str.score + " lb.)"}.</p>}
        {canWrite && <Button disabled={locked}
          onClick={() => void run({ kind: state.lentStone ? "takeStone" : "lendStone" }, state.lentStone ? "Stone reclaimed." : "Stone loaned.")}>
          {state.lentStone ? "Take stone back" : "Lend stone and remove its benefits"}
        </Button>}
      </> : <p>{state.crumbled ? "Stone consumed." : "No stone carried."} Finish a Long Rest to create one.</p>}
      {!state.stoneReady && perks && <p>A Transmutation cast with a slot lets you change its benefits.</p>}
    </Group>
    {canWrite && canChangeStone(sheet, entry) && <StonePicker panel={panel} initial={perks ?? []} />}
    {held && has("masterTransmuter") && <MasterTransmuter panel={panel} />}
  </>;
}

export function Transmuter({ panel }: { panel: WizardPanel }) {
  const { sheet, has, pool } = panel;
  if (activeWizardForm(sheet.build, sheet.play)) return <ShapeShifter panel={panel} />;
  return <>
    {has("stone") && <Stone panel={panel} />}
    {has("alteration") && <Group title="Wondrous Alteration">
      <p>Alter Self also gives · Aquatic Adaptation, Dash underwater as a Bonus Action · Change Appearance, Advantage on Charisma (Deception) · Natural Weapons, 2d6 damage and Advantage on Constitution saves for concentration.</p>
    </Group>}
    {has("empoweredTransmutation") && <p>Empowered Transmutation{usesLeft(pool("empoweredTransmutation"))}. Tick when casting a Transmutation with a slot and no attack roll or saving throw for +1 effective level.</p>}
    {has("shapeShifter") && <ShapeShifter panel={panel} />}
  </>;
}
