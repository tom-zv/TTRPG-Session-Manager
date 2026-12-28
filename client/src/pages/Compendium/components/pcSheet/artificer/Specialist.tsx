import { useState } from "react";
import { activeGear } from "shared/domain/encounters/dnd5e/pcDruid/projection.js";
import { ELIXIRS, type Elixir, type TempHpChoice } from "shared/DTO/pcSheets/artificer.js";
import type { PcInventoryRowId, PcPoolId } from "shared/DTO/pcSheets/types.js";
import { category, elixirDice, elixirEffect, firearmEligible, planName, wornArcaneArmor } from "shared/domain/encounters/dnd5e/artificer/rules.js";
import { Act, Check, Entry, FeatureLink, fits, namedChoice, NumberField, Pick, poolOf, rowChoice, SlotPicker, slots, TempHpPicker, uses, type Desk } from "./Controls.js";
import { canGrow } from "shared/domain/encounters/dnd5e/artificer/armor.js";
import { usePcSheetAdapter } from "../adapter.js";
import { ArmorHits, ArmorWeapon, GuardianPull } from "./ArmorWeapon.js";
import { Allies } from "./Allies.js";
import styles from "./Workshop.module.css";

function Drink({ desk, effect, rowId }: { desk: Desk; effect: Elixir; rowId: PcInventoryRowId }) {
  const { owner, casting } = desk;
  const [healing, setHealing] = useState<number>();
  const count = elixirDice(owner.level);
  const valid = effect !== "Healing" || fits(healing, count, count * 8);
  return (
    <div className={styles.panel}>
      <h4>{effect} · {elixirEffect(effect, owner.level, casting.int)}</h4>
      {effect === "Healing" && <NumberField label={`Healing · roll ${count}d8 before INT`} min={count} max={count * 8} value={healing} change={setHealing} />}
      <div className={styles.line}>
        <Act desk={desk} action={valid && { type: "drink", rowId, self: true, healing }}>Drink</Act>
        <Act desk={desk} action={valid && { type: "drink", rowId, healing }}>Give within 5 ft.</Act>
        <span className={styles.hint}>Bonus Action</span>
      </div>
    </div>
  );
}

function Elixirs({ desk }: { desk: Desk }) {
  const { state, owner, sheet, casting } = desk;
  const [roll, setRoll] = useState<number>();
  const [chosen, setEffect] = useState<Elixir>();
  const [slot, setSlot] = useState<PcPoolId>();
  const [extra, setExtra] = useState(false);
  const left = poolOf(desk, "experimental-elixir")?.current;
  const free = state.rest === "long" && !!left && !desk.quick;
  const pay = extra || !free;
  const effect = pay || roll === 6 ? chosen : roll ? ELIXIRS[roll - 1] : undefined;
  return (
    <Entry title="Experimental Elixir" meta={uses(desk, "experimental-elixir")}>
      <p>Hold Alchemist’s Supplies. Unused vials vanish at your next Long Rest.</p>
      {free ? <Check checked={extra} change={setExtra}>Make an extra elixir with a spell slot</Check> :
        <p className={styles.hint}>After a Long Rest you can also roll for free elixirs in the full sheet.</p>}
      <div className={styles.fields}>
        {pay ? <SlotPicker desk={desk} value={slot} change={setSlot} /> :
          <Pick label="Roll a d6 for this vial" choices={[...ELIXIRS.map((value, i) => [i + 1, `${i + 1} · ${value}`] as const), [6, "6 · Choose"]]}
            value={roll} change={setRoll} />}
        {(pay || roll === 6) && <Pick label="Effect" choices={ELIXIRS.map(namedChoice)} value={chosen} change={setEffect} />}
      </div>
      {effect && <p>{elixirEffect(effect, owner.level, casting.int)}</p>}
      <Act desk={desk} action={effect && (pay
        ? slot && slots(desk).some(row => row.id === slot) && { type: "elixir", slot, effect, tools: true }
        : roll ? { type: "elixir", effect, roll, tools: true } : undefined)}>
        {pay ? "Create · Magic action" : "Create at Long Rest"}
      </Act>
      {sheet.inventory.items.map(row => row.copy?.artificer?.kind === "elixir" &&
        <Drink key={row.rowId} desk={desk} rowId={row.rowId} effect={row.copy.artificer.effect} />)}
      {state.effects?.map(current => <div key={current} className={styles.line}>
        <span>{elixirEffect(current, owner.level, casting.int)}</span>
        <Act desk={desk} action={{ type: "endEffect", effect: current }}>{`End ${current}`}</Act>
      </div>)}
    </Entry>
  );
}

function ArmorPowers({ desk }: { desk: Desk }) {
  const { state, owner, sheet } = desk;
  const model = owner.model;
  const [tempHp, setTempHp] = useState<TempHpChoice>();
  const { artificerBoard } = usePcSheetAdapter();
  const bound = sheet.context.authority.kind !== "persistent";
  const board = bound && !!artificerBoard;
  const existing = sheet.vitals.tempHp;
  const perfected = owner.has("Perfected Armor");
  const large = canGrow(sheet.calculated.size, "Large");
  const huge = perfected && canGrow(sheet.calculated.size, "Huge");
  const [size, setSize] = useState<"Large" | "Huge" | "unchanged">(large ? "Large" : huge ? "Huge" : "unchanged");
  const bloodied = sheet.vitals.currentHp > 0 && sheet.vitals.currentHp * 2 <= sheet.vitals.maxHp;
  if (!model) return null;
  if (model === "Dreadnaught") return (
    <Entry title="Giant Stature" meta={uses(desk, "giant-stature")}>
      <p>Bonus Action · Increase reach by {perfected ? 10 : 5} ft. for 1 minute.{perfected && " Gain Advantage on Strength checks and saves."}</p>
      {state.stature ? <Act desk={desk} action={{ type: "endEffect", effect: "Giant Stature" }}>End Giant Stature</Act> : <>
        <Pick<"Large" | "Huge" | "unchanged"> label="Size" value={size} change={setSize}
          choices={[...large ? [namedChoice("Large")] : [], ...huge ? [namedChoice("Huge")] : [],
            ["unchanged", large || huge ? "No room to grow" : "Stay your size"]]} />
        <Act desk={desk} action={!!poolOf(desk, "giant-stature")?.current && { type: "armorPower", model, size }}>Use Giant Stature</Act>
      </>}
    </Entry>
  );
  const key = planName(model);
  return (
    <>
      {model === "Guardian" ? <Entry title="Defensive Field" meta="Bonus Action">
        <p>While Bloodied, gain {owner.level} temporary HP until you doff this armor.</p>
        {!!existing && state.field && <p className={styles.hint}>{existing} Field points remaining.</p>}
        {bound && !board ? <p className={styles.hint}>Raise the field from My Sheet on the live board.</p>
          : !bloodied ? <p className={styles.hint}>Requires at least 1 HP and no more than half your maximum.</p> : <>
            {!!existing && <TempHpPicker recipient="You" current={existing} grant={owner.level} value={tempHp} change={setTempHp} />}
            {existing > 0 && tempHp === "keep" && <p className={styles.hint}>Keep your current points. No action needed.</p>}
          </>}
        <Act desk={desk} action={(!bound || board) && bloodied && (!existing || tempHp === "replace")
          && { type: "defensiveField", ...(existing && { tempHp }) }}>Raise field</Act>
      </Entry> : <p>+5 ft. Speed · Advantage on Stealth cancels armor Disadvantage. Add 1d6 Lightning to one launcher hit on your turn.</p>}
      {perfected && <Entry title={`Perfected ${model}`} meta={uses(desk, key)}>
        {model === "Guardian" ? <GuardianPull desk={desk} /> : <>
          <p>Bonus Action · Gain a Fly Speed equal to twice your Speed until the end of this turn.</p>
          {state.flight ? <Act desk={desk} action={{ type: "endEffect", effect: "Perfected Flight" }}>End flight</Act> :
            <Act desk={desk} action={!!poolOf(desk, key)?.current && { type: "armorPower", model }}>Fly this turn</Act>}
        </>}
      </Entry>}
    </>
  );
}

function Armor({ desk }: { desk: Desk }) {
  const { state, owner, sheet } = desk;
  const items = activeGear(sheet);
  const armor = wornArcaneArmor(owner, state, items);
  const suit = items.find(row => row.equipped && category(row)?.endsWith(" armor"));
  return (
    <>
      <Entry title="Arcane Armor" meta={owner.model}>
        {armor ? <p>{armor.name} · Spellcasting Focus</p> : suit ?
          <Act desk={desk} action={{ type: "armor", tools: true, rowId: suit.rowId }}>{`Designate ${suit.name} with Smith’s Tools`}</Act> :
          <p>Equip a suit in Gear first.</p>}
        <p className={styles.hint}>Choose a model in Features. Change it at a Short or Long Rest with Smith’s Tools.</p>
        {!owner.model || (state.rest && !state.modelChanged)
          ? <FeatureLink desk={desk} name="Armor Model">{owner.model ? "Change armor model" : "Choose armor model"}</FeatureLink>
          : state.modelChanged && <p className={styles.hint}>Model changed at this rest.</p>}
      </Entry>
      <ArmorHits desk={desk} />
      {armor && owner.model && <ArmorWeapon key={`weapon-${sheet.revisions.play}`} desk={desk} model={owner.model} />}
      {armor && <ArmorPowers key={`${sheet.revisions.play}-${sheet.vitals.tempHp}`} desk={desk} />}
    </>
  );
}

function Firearm({ desk }: { desk: Desk }) {
  const { state, sheet } = desk;
  const [rowId, setRow] = useState<PcInventoryRowId>();
  const choices = sheet.inventory.items.filter(firearmEligible);
  const carved = sheet.inventory.items.find(row => row.rowId === state.firearm);
  return (
    <Entry title="Arcane Firearm" meta={carved?.name}>
      <p>Use the carved item as a focus to add 1d8 to one damage roll of an Artificer spell.</p>
      {!state.carved && state.rest === "long" && !desk.quick ? <div className={styles.fields}>
        <Pick label="Rod, Staff, Wand or Martial Ranged weapon" value={rowId} change={setRow} choices={choices.map(rowChoice)} />
        <Act desk={desk} action={rowId && choices.some(row => row.rowId === rowId) ? { type: "firearm", rowId, tools: true } : undefined}
          confirm={carved && `Move the sigils from ${carved.name}?`}>Carve with Woodcarver’s Tools</Act>
      </div> : <p>Carve sigils after a Long Rest in the full sheet.</p>}
    </Entry>
  );
}

function Atlas({ desk }: { desk: Desk }) {
  const { sheet, owner, casting, state } = desk;
  const [names, setNames] = useState("You, ");
  const [holder, setHolder] = useState("");
  const maps = state.maps ?? [];
  const holders = names.split(",").map(entry => entry.trim()).filter(Boolean);
  const limit = Math.max(2, 1 + casting.int);
  const valid = holders.length >= 2 && holders.length <= limit && holders.length === new Set(holders.map(planName)).size;
  const speed = sheet.calculated.speeds.walk ?? 0;
  const superior = owner.has("Superior Atlas");
  return (
    <>
      <Entry title="Adventurer’s Atlas" meta={`${maps.length} holders`}>
        {!!maps.length && <>
          <p>+1d4 Initiative · Track positions on the same plane. Holders can target one another through cover and without sight if in range.</p>
          {maps.map(name => <div className={styles.line} key={name}>
            <strong>{name}</strong>
            {superior && <Act desk={desk} danger confirm={`Use Safe Haven for ${name} at 0 HP without dying outright? Destroy this map, set HP to ${2 * owner.level} and teleport to within 5 ft. of you or another holder.`}
              action={(name !== "You" || !sheet.vitals.currentHp) && { type: "haven", holder: name, notKilled: true }}>Safe Haven</Act>}
          </div>)}
        </>}
        {superior && <p className={styles.hint}>{maps.includes("You") ? "You can use Unerring Path in Spells." : "Keep a map for yourself to use Unerring Path."}</p>}
        {state.rest === "long" && !state.mapped && !desk.quick ? <>
          <label className={styles.input}>Touch 2–{limit} holders · comma-separated names, “You” for yourself
            <input value={names} onChange={event => setNames(event.target.value)} />
          </label>
          <Act desk={desk} action={valid && { type: "maps", tools: true, holders }}
            confirm={maps.length ? "Replace all previous maps?" : undefined}>Make with Cartographer’s Tools</Act>
        </> : <p>Make maps at the end of a Long Rest in the full sheet.</p>}
      </Entry>
      <Entry title="Portal Jump" meta={`Spend ${Math.floor(speed / 2)} ft. of movement`}>
        <Pick label="Visible, unoccupied destination" value={holder} change={setHolder}
          choices={[["", "Within 10 ft. of you"], ...maps.filter(name => name !== "You").map(name => [name, `Within 5 ft. of ${name} · holder within 30 ft.`] as const)]} />
        <Act desk={desk} action={speed > 0 && (!holder || maps.includes(holder)) && { type: "portal", holder: holder || undefined }}>Jump</Act>
      </Entry>
    </>
  );
}

export function Specialist({ desk }: { desk: Desk }) {
  const { owner } = desk;
  return (
    <>
      {owner.has("Experimental Elixir") && <Elixirs desk={desk} />}
      {owner.has("Arcane Armor") && <Armor desk={desk} />}
      {owner.has("Adventurer's Atlas") && <Atlas desk={desk} />}
      {(owner.has("Eldritch Cannon") || owner.has("Steel Defender") || owner.has("Reanimated Companion")) && <Allies desk={desk} />}
      {owner.has("Arcane Firearm") && <Firearm desk={desk} />}
    </>
  );
}
