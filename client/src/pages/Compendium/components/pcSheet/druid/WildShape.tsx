import { useState } from "react";
import type { PcDruidForm } from "shared/DTO/pcSheets/druid.js";
import type { PcInventoryRowId } from "shared/DTO/pcSheets/types.js";
import { druidForm } from "shared/domain/encounters/dnd5e/pcDruid/projection.js";
import { isBeast } from "shared/domain/encounters/dnd5e/pcDruid/shapechanger.js";
import { guardianBonus } from "shared/domain/encounters/dnd5e/pcDruid/guardian.js";
import { druidFormHours, druidSummonHp, druidTempHp, druidUnableToAct } from "shared/domain/encounters/dnd5e/pcDruid/rules.js";
import { druidSpellSource, druidWarcraftSpell } from "shared/domain/encounters/dnd5e/pcDruid/spells.js";
import { BeastChoice, BeastDetails, LearnForms, movement, rating } from "./BeastChoices.js";
import { CompanionHealth, SlotChoice, TempChoice, Use, useDruid } from "./DruidControls.js";
import { bonus, DruidAttack, Roll } from "./DruidRoll.js";
import styles from "./Druid.module.css";

function ClassicForm({ form, active }: { form: "cat" | "bear"; active?: boolean }) {
  const { druid: { level }, attack, wisdom, dc, sheet, state } = useDruid();
  const extra = guardianBonus(sheet.inventory.items, state);
  const dice = level >= 17 ? 4 : level >= 11 ? 3 : level >= 5 ? 2 : 1;
  const cat = form === "cat";
  if (!active) return <p>{cat ? "Medium · walk 40 ft. · Stealth" : "Large · walk 30 ft."} · AC {(cat ? 13 : 15) + wisdom} · Darkvision 60 ft. · STR and DEX equal WIS.</p>;
  return <div className={styles.stack}>
    <p>Multiattack · {cat ? "Pounce and Prowl" : "two Mangle attacks"} · reach 5 ft.</p>
    <DruidAttack name={cat ? "Pounce" : "Mangle"} modifier={attack + extra} />
    <Roll name="Slashing" dice={`${dice}d${cat ? 10 : 8}${bonus(wisdom + extra)}`} critical />
    {cat ? <>
      <Roll name="Extra Slashing with Advantage" dice={`${Math.min(6, Math.floor(level / 3))}d6`} critical />
      <p>Pounce with Advantage also knocks Large and smaller targets Prone.</p>
      <p>Prowl · move up to half Speed without Opportunity Attacks, then you may Hide.</p>
      <p>Primal Wrath · spell slot · 2d6 per slot level{bonus(wisdom)} Slashing within 5 ft., DEX {dc}.</p>
    </> : <>
      <p>Growl · react when a visible creature attacks another target next to you. Attacks against that target have Disadvantage until your next turn while you stay within 5 ft.</p>
      <p>Frenzied Regeneration · spell slot · 5 temporary HP per slot level.</p>
    </>}
  </div>;
}

export function CurrentForm() {
  const { sheet, druid, state } = useDruid();
  const form = druidForm(state);
  const view = sheet.calculated;
  if (!form || !view.druidForm || !state.shape) return null;
  return (
    <section className={styles.active} aria-label="Current Wild Shape">
      <div className={styles.row}>
        <h3>{view.druidForm.name} · AC {view.ac.total}</h3>
        <Use action={{ kind: "leave" }} result="Returned to normal form. Temporary HP remain.">Revert</Use>
      </div>
      <p>{view.size} · {movement(view.speeds)} · up to {druidFormHours(druid.level)} h</p>
      <p className={styles.stats}>{(["str", "dex", "con"] as const).map(key => <span key={key}>{key.toUpperCase()} <b>{view.abilities[key].score}</b></span>)}</p>
      <p>You can speak and concentrate. {druid.level >= 18 ? "Cast spells without priced or consumed materials."
        : druid.circle === "moon" ? "Only Moon spells can be cast." : "Revert before casting spells."}</p>
      {sheet.vitals.exhaustion > 0 && <small>Exhaustion · −{2 * sheet.vitals.exhaustion} included on your attack rolls.</small>}
      {druid.circle === "moon" && druid.level >= 6 && <p>Increased Toughness is included in your CON save. You choose Radiant on each hit.</p>}
      {typeof form === "object" ? <BeastDetails beast={form} active /> : <ClassicForm key={form} form={form} active />}
    </section>
  );
}

function EnterForm({ form, name }: { form: PcDruidForm; name: string }) {
  const { druid, state, sheet } = useDruid();
  const [gear, setGear] = useState<Partial<Record<PcInventoryRowId, string>>>({});
  const [payment, setPayment] = useState("");
  const choice = typeof form === "number" ? state.known[form] : undefined;
  const inventory = sheet.inventory.items.filter(item => !state.dropped?.includes(item.rowId));
  const assigned = (which: string) => inventory.filter(item => gear[item.rowId] === which).map(item => item.rowId);
  const spells = druid.warcraft ? sheet.calculated.spells.filter(spell => spell.eligible && spell.prepared
    && druidSpellSource(sheet.build, druid, spell) && ["prowl", "roar"].includes(druidWarcraftSpell(spell) ?? "")) : [];
  const spell = spells.find(spell => spell.id === payment);
  const amount = druidTempHp(druid);
  const action = { kind: "shape", form, worn: assigned("wear"), drop: assigned("drop") } as const;
  return <>
    {choice && <details>
      <summary>Preview {choice.name} · {movement(choice.speeds)}</summary>
      <BeastDetails beast={choice} />
    </details>}
    {typeof form === "string" && <ClassicForm form={form} />}
    {!!inventory.length && <details>
      <summary>Equipment · merge unless worn or dropped</summary>
      <p>Your form’s limbs determine what it can handle. The DM decides which items fit. Merged items normally have no effect.</p>
      {inventory.map(item => <label key={item.rowId} className={styles.gear}>{item.name}
        <select value={gear[item.rowId] ?? "merge"} onChange={event => setGear({ ...gear, [item.rowId]: event.target.value })}>
          <option value="merge">{item.rules?.feralGuardian && item.copy?.attuned && item.equipped ? "Merge · retain armor benefits" : "Merge"}</option>
          <option value="wear">Wear</option><option value="drop">Drop here</option>
        </select>
      </label>)}
    </details>}
    {!!spells.length && <label className={styles.field}>Pay with
      <select value={spell?.id ?? ""} onChange={event => setPayment(event.target.value)}>
        <option value="">1 Wild Shape</option>
        {spells.map(known => <option key={known.id} value={known.id}>{known.name} · level {known.level}+ slot</option>)}
      </select>
    </label>}
    <p>Bonus Action · {amount} temporary HP · up to {druidFormHours(druid.level)} h. Ends on reuse, incapacitation or death. Revert as a Bonus Action.</p>
    <TempChoice amount={amount}>{keepTemp => spell ?
      <SlotChoice label={spell.name} spell={spell.id} min={spell.level}>{slot =>
        <Use primary action={{ ...action, keepTemp, spell: { spellId: spell.id, slot: slot.id } }}>{`Become ${name} · slot ${slot.slotLevel}`}</Use>}
      </SlotChoice>
      : <Use primary action={{ ...action, keepTemp }}>{`Become ${name} · 1 Wild Shape`}</Use>}
    </TempChoice>
  </>;
}

export function WildShape() {
  const { state, sheet, druid } = useDruid();
  const [pick, setPick] = useState<PcDruidForm>();
  const options: { form: PcDruidForm; name: string; label: string }[] = state.known.map((beast, form) =>
    ({ form, name: beast.name, label: `${beast.name} · CR ${rating(beast.cr)} · ${beast.source}` }));
  if (druid.warcraft && druid.circle === "moon") {
    options.push({ form: "cat", name: "Cat Form", label: "Cat Form · Warcraft" }, { form: "bear", name: "Bear Form", label: "Bear Form · Warcraft" });
  }
  const selected = options.find(option => option.form === pick) ?? options[0];
  return <>
    <CurrentForm />
    {state.dropped?.length && <div className={styles.row}>
      <p>Dropped · {sheet.inventory.items.filter(item => state.dropped?.includes(item.rowId)).map(item => item.name).join(", ")}</p>
      {!state.shape && <Use action={{ kind: "recoverGear" }}>Collect gear</Use>}
    </div>}
    {selected && <section className={styles.stack}>
      <label className={styles.field}>{state.shape ? "Change or renew form" : "Wild Shape form"}
        <select value={selected.form} onChange={event => setPick(options.find(option => String(option.form) === event.target.value)?.form)}>
          {options.map(option => <option key={option.form} value={option.form}>{option.label}</option>)}
        </select>
      </label>
      <EnterForm key={selected.name} form={selected.form} name={selected.name} />
    </section>}
    <LearnForms />
    {druid.warcraft && <p className={styles.note}>Classic travel forms include Elk, Giant Seahorse and, from level 8, Hawk or Raven.</p>}
  </>;
}

export function WildCompanion() {
  const { state, sheet, druid, pool } = useDruid();
  const [slot, setSlot] = useState(false);
  const companion = state.familiar;
  const available = sheet.calculated.spells.some(spell => spell.druidGrant === "companion");
  const canCast = available && !druidUnableToAct(sheet) && !(state.shape && druid.level < 18);
  return <>
    {companion && <section className={styles.active}>
      <h3>{companion.beast.name} · Fey{companion.dismissed && " · dismissed"}</h3>
      <CompanionHealth name={companion.beast.name} hp={companion.hp} max={druidSummonHp(druid, companion.beast)}
        update={hp => ({ kind: "companionHp", hp })} />
      <BeastDetails beast={companion.beast} familiar />
      <p>Own initiative. No attacks. Within 100 ft. you can communicate telepathically, use its senses until your next turn as a Bonus Action and deliver a touch spell with its Reaction.</p>
      <p>Dismiss or recall as a Magic action. When dismissed or reduced to 0 HP, it leaves carried items behind.</p>
      <div className={styles.row}>
        {companion.dismissed ? <Use action={{ kind: "recall" }}>Recall within 30 ft.</Use> : <Use action={{ kind: "dismiss" }}>Dismiss temporarily</Use>}
        <Use action={{ kind: "release" }}>Release companion</Use>
      </div>
    </section>}
    <section className={styles.stack}>
      <h3>{companion ? "Change your familiar’s form" : "Find Familiar"}</h3>
      <p>Magic action · no materials · choose a CR 0 Beast, including flying forms. The spirit leaves at 0 HP or after a Long Rest.</p>
      {!canCast && <p>{!available ? "Add the Wild Companion grant in Build." : "Return to a form that can cast first."}</p>}
      {canCast && <BeastChoice label="Companion form" choices={sheet.druidBeasts?.filter(beast => isBeast(beast) && beast.cr === 0) ?? []}>
        {beast => <>
          <label className={styles.field}>Pay for Wild Companion
            <select value={slot ? "slot" : "shape"} onChange={event => setSlot(event.target.value === "slot")}>
              <option value="shape">1 Wild Shape · {pool("wild-shape")?.current ?? 0} left</option>
              <option value="slot">Spell slot</option>
            </select>
          </label>
          {slot ? <SlotChoice label="Find Familiar">{chosen =>
            <Use primary action={{ kind: "companion", beastId: beast.id, slot: chosen.id }}>{`Summon ${beast.name} · slot ${chosen.slotLevel}`}</Use>}
          </SlotChoice> : <Use disabled={!pool("wild-shape")?.current} primary action={{ kind: "companion", beastId: beast.id }}>
            {`Summon ${beast.name} · 1 Wild Shape`}
          </Use>}
        </>}
      </BeastChoice>}
    </section>
  </>;
}
