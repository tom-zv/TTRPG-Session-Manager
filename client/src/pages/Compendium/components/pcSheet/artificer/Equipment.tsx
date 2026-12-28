import { useState } from "react";
import type { PcInventoryRow, PcInventoryRowId, PcPoolId } from "shared/DTO/pcSheets/types.js";
import { deathEffects, displaced, replicas } from "shared/domain/encounters/dnd5e/artificer/gear.js";
import { knownPlans, planFits, planFromChoices, withinLimit } from "shared/domain/encounters/dnd5e/artificer/plans.js";
import { wearablePower } from "shared/domain/encounters/dnd5e/artificer/itemPowers.js";
import { isArmor, TINKER_ITEMS } from "shared/domain/encounters/dnd5e/artificer/rules.js";
import { Act, Check, Entry, FeatureLink, fits, FlashUse, namedChoice, NumberField, Pick, poolOf, SlotPicker, slots, uses, type Desk } from "./Controls.js";
import { ItemPowers } from "./ItemPowers.js";
import styles from "./Workshop.module.css";

function Flash({ desk }: { desk: Desk }) {
  const [target, setTarget] = useState("You");
  const [roll, setRoll] = useState<number>();
  const [teleport, setTeleport] = useState("");
  const { owner, casting, sheet } = desk;
  const genius = poolOf(desk, "flash-of-genius");
  const recover = owner.has("Soul of Artifice") && sheet.calculated.attunement.used ? "All uses" : owner.level >= 14 ? "One use" : "";
  return (
    <Entry title="Flash of Genius" meta={uses(desk, "flash-of-genius")}>
      <p>Reaction · Add {casting.bonus} to your failed check or save, or one by a creature you see within 30 ft.</p>
      <div className={styles.fields}>
        <label>Target<input value={target} onChange={event => setTarget(event.target.value)} maxLength={80} /></label>
        <NumberField label="Failed total" value={roll} min={-100} max={1000} change={setRoll} />
      </div>
      {owner.has("Ingenious Movement") &&
        <label className={styles.input}>Also teleport up to 30 ft. · optional
          <input value={teleport} onChange={event => setTeleport(event.target.value)} maxLength={80} placeholder="You or a willing creature in sight within 30 ft." />
        </label>}
      <div className={styles.line}>
        <FlashUse desk={desk} action={!!genius?.current && !!target.trim() && fits(roll, -100, 1000) &&
          { type: "flash", target: target.trim(), roll, ...(teleport.trim() && { teleport: teleport.trim() }) }}>
          {fits(roll, -100, 1000) ? `Use reaction · total ${roll + casting.bonus}` : "Use reaction"}
        </FlashUse>
        <span className={styles.hint}>{recover && `${recover} on a Short Rest · `}All on a Long Rest</span>
      </div>
    </Entry>
  );
}

function Refuel({ desk, row }: { desk: Desk; row: PcInventoryRow }) {
  const [slot, setSlot] = useState<PcPoolId>();
  const used = desk.state.refueled?.includes(row.rowId);
  return (
    <Entry title={row.name} meta={used ? "Spent until dawn" : "Once per dawn"}>
      {!used && <><SlotPicker desk={desk} restore value={slot} change={setSlot} />
        <Act desk={desk} action={slot && slots(desk, true).some(pool => pool.id === slot) && { type: "refuel", rowId: row.rowId, slot }}>
          Recover slot · Bonus Action
        </Act></>}
    </Entry>
  );
}

export function ArtificerActions({ desk }: { desk: Desk }) {
  const { owner, sheet } = desk;
  const [item, setItem] = useState<string>();
  const magic = poolOf(desk, "tinker-s-magic");
  return (
    <>
      {owner.has("Flash of Genius") && <Flash desk={desk} />}
      {owner.has("Tinker's Magic") && <Entry title="Tinker’s Magic" meta={uses(desk, "tinker-s-magic")}>
        <p>Magic action · Hold Tinker’s Tools. The item vanishes at your next Long Rest.</p>
        <div className={styles.fields}>
          <Pick label="Mundane item" value={item} change={setItem} choices={TINKER_ITEMS.map(namedChoice)} />
          <Act desk={desk} action={item && magic?.current ? { type: "tinker", item, tools: true } : undefined}>Make with tools</Act>
        </div>
      </Entry>}
      {sheet.inventory.items.filter(row => row.equipped && row.copy?.attuned && wearablePower(row) === "refuel")
        .map(row => <Refuel key={row.rowId} row={row} desk={desk} />)}
      <ItemPowers desk={desk} />
      <Expiration desk={desk} />
    </>
  );
}

function Expiration({ desk }: { desk: Desk }) {
  const { sheet, state, owner } = desk;
  const made = replicas(sheet.inventory.items);
  const choices = made.filter(row => row.rarity === "uncommon" || row.rarity === "rare");
  const [chosen, setChosen] = useState<PcInventoryRowId[]>([]);
  const [days, setDays] = useState<Record<string, number | undefined>>({});
  const effects = deathEffects(owner, state);
  const expiry = made.flatMap(({ row: { rowId } }) => {
    const value = days[rowId];
    return fits(value, 1, 4) ? [{ rowId, days: value }] : [];
  });
  const rows = chosen.filter(id => choices.some(({ row }) => row.rowId === id));
  const expiring = made.some(item => item.days);
  if (!made.length && !effects.length) return null;
  return (
    <>
      {owner.has("Soul of Artifice") && !!choices.length && (
        <Entry title="Cheat Death" meta="On dropping to 0 HP">
          <p>If you were not killed outright, destroy one or more Uncommon or Rare replicas to recover 20 HP each.</p>
          {choices.map(({ row }, index) => (
            <Check key={row.rowId} checked={rows.includes(row.rowId)} change={checked =>
              setChosen(checked ? [...rows, row.rowId] : rows.filter(id => id !== row.rowId))}>
              {index + 1} · {row.name}{row.copy?.attuned && " · attuned"}
            </Check>
          ))}
          <Act desk={desk} danger confirm="Disintegrate the selected items? Confirm that you dropped to 0 HP without dying outright."
            action={rows.length > 0 && sheet.vitals.currentHp === 0 && { type: "cheatDeath", rows, notKilled: true }}>
            {`Recover ${20 * rows.length} HP`}
          </Act>
        </Entry>
      )}
      {expiring && <Act desk={desk} confirm="Remove replicas with one day left and advance all other pending expirations?" action={{ type: "day" }}>Advance one day</Act>}
      <details>
        <summary>On the Artificer’s death</summary>
        <div className={styles.panel}>
          {!!effects.length && <p>{effects.join(" · ")}</p>}
          {made.map(({ row }, index) => <NumberField key={row.rowId} label={`${index + 1} · ${row.name} · 1d4 days`}
            min={1} max={4} value={days[row.rowId]} change={amount => setDays({ ...days, [row.rowId]: amount })} />)}
          <Act desk={desk} danger confirm="Resolve these effects of death now? This cannot be undone."
            action={expiry.length === made.length && { type: "death", expiry }}>Resolve death</Act>
        </div>
      </details>
    </>
  );
}

function Make({ desk, original }: { desk: Desk; original?: PcInventoryRow }) {
  const { sheet, owner, state, options } = desk;
  const [key, setKey] = useState<string>();
  const [chosen, setChosen] = useState<number>();
  const [attune, setAttune] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const held = original ? replicas(sheet.inventory.items).filter(copy => copy.row.rowId !== original.rowId) : state.made ?? [];
  const armorOnly = !withinLimit([...held, { armor: false }], owner.limit, owner.extraArmor);
  const eligible = options?.items.filter(item => item.id !== original?.itemId && (!armorOnly || isArmor(item.category)));
  const learned = knownPlans(sheet.build).filter(plan => plan.from <= owner.level &&
    (original || !held.some(row => row.plan === plan.key)) && (!eligible || eligible.some(item => planFits(plan, item))));
  const plan = learned.find(entry => entry.key === key);
  const prints = plan && eligible ? eligible.filter(item => planFits(plan, item)) : [];
  const item = prints.length === 1 ? prints[0] : prints.find(entry => entry.id === chosen);
  const lost = item && !original ? displaced(sheet.inventory.items, owner, { armor: isArmor(item.category) }) : [];
  const worn = sheet.inventory.items.filter(row => row.copy?.attuned && !lost.includes(row));
  const room = worn.length < sheet.calculated.attunement.limit && !worn.some(row => row.itemId === item?.id);
  const instant = attune && room ? item?.attunement : undefined;
  const clear = () => { setConfirmed(false); setAttune(false); };
  return (
    <>
      <div className={styles.fields}>
        <Pick label={original ? "Transmute into" : "Plan to make"} value={plan?.key} choices={learned.map(row => [row.key, row.label])}
          change={id => { setKey(id); setChosen(undefined); clear(); }} />
        {prints.length > 1 && <Pick label="Specific item" value={chosen} choices={prints.map(row => [row.id, `${row.name} · ${row.source}`])}
          change={id => { setChosen(id); clear(); }} />}
      </div>
      {armorOnly && <p className={styles.hint}>This item must be armor or a shield.</p>}
      {options && !learned.length && <p className={styles.hint}>No available item matches your remaining plans.</p>}
      {item && <p>{item.name} · {item.source} · {item.rarity}{item.attunement && ` · Attunement ${item.attunement.optional ? "optional" : item.attunement.prerequisite ?? "required"}`}</p>}
      {!!lost.length && <p>Oldest to vanish · {lost.map(row => row.name).join(", ")}. Contents stay.</p>}
      {!original && item?.attunement && <>
        <Check checked={!!instant} change={setAttune} disabled={!room}>{room ? "Attune immediately" : "Immediate attunement unavailable"}</Check>
        {instant?.prerequisite && <Check checked={confirmed} change={setConfirmed}>I meet the prerequisite · {instant.prerequisite}</Check>}
      </>}
      {original ? <Act desk={desk} danger confirm={`Replace ${original.name}? Its attunement and stored spell will end.`}
        action={item && plan && { type: "transmute", rowId: original.rowId, plan: plan.key, itemId: item.id }}>Transmute</Act>
        : <Act desk={desk} action={item && plan && (!instant?.prerequisite || confirmed) && {
          type: "replicate", tools: true, plan: plan.key, itemId: item.id,
          ...(instant ? { attune: true, ...(instant.prerequisite && { prerequisiteMet: true }) } : {}),
        }} confirm={lost.length ? `Making this item removes ${lost.map(row => row.name).join(", ")} from Gear.` : undefined}>Make with Tinker’s Tools</Act>}
    </>
  );
}

function Maintain({ desk, row }: { desk: Desk; row: PcInventoryRow }) {
  const copy = row.copy?.artificer;
  const charges = row.copy?.charges;
  const [slot, setSlot] = useState<PcPoolId>();
  const slotLevel = slots(desk).find(pool => pool.id === slot)?.slotLevel;
  if (copy?.kind !== "replica") return null;
  const restore = charges && slotLevel && Math.min(slotLevel, charges.max - charges.current);
  return (
    <details>
      <summary>{row.name} · {copy.rarity}{row.copy?.attuned && " · attuned"}{copy.days && ` · ${copy.days} days left`}</summary>
      <div className={styles.panel}>
        {charges && charges.current < charges.max && <>
          <p>Charge · Bonus Action · Touch within 5 ft. · {charges.current}/{charges.max} charges</p>
          <SlotPicker desk={desk} value={slot} change={setSlot} />
          <Act desk={desk} action={slot && slotLevel ? { type: "charge", rowId: row.rowId, slot } : undefined}>
            {restore ? `Restore ${restore} charge${restore === 1 ? "" : "s"}` : "Charge"}
          </Act>
        </>}
        {copy.rarity !== "very rare" && <div className={styles.line}>
          <Act desk={desk} danger confirm={`Destroy ${row.name} for a spell slot until your next Long Rest?`}
            action={!!poolOf(desk, "drain-magic-item")?.current && { type: "drain", rowId: row.rowId }}>
            {`Drain for a level ${copy.rarity === "common" ? 1 : 2} slot`}
          </Act>
          <span className={styles.hint}>Bonus Action · Touch · {uses(desk, "drain-magic-item")}</span>
        </div>}
        <p className={styles.hint}>Transmute · Magic action · Touch · {uses(desk, "transmute-magic-item")}</p>
        {!!poolOf(desk, "transmute-magic-item")?.current && <Make desk={desk} original={row} />}
      </div>
    </details>
  );
}

export function Plans({ desk }: { desk: Desk }) {
  const { sheet, owner, state } = desk;
  const plans = knownPlans(sheet.build);
  const held = replicas(sheet.inventory.items);
  const limit = owner.limit + Number(owner.extraArmor);
  const used = state.made?.length ?? 0;
  const exchanged = state.exchanged?.find(row => row.level === owner.level);
  const original = exchanged && planFromChoices(exchanged.slot, exchanged.before);
  return (
    <>
      <Entry title="Replicate Magic Item" meta={`${plans.length} plans · ${held.length} / ${limit} items`}>
        <p>{plans.map(row => row.label).join(" · ") || "Choose your plans in Features."}</p>
        {owner.extraArmor && <p className={styles.hint}>One extra plan and one extra item for armor only.</p>}
        <div className={styles.line}>
          <FeatureLink desk={desk} name="Replicate Magic Item">Edit plans</FeatureLink>
          {owner.extraArmor && <FeatureLink desk={desk} name="Improved Armorer">Edit armor plan</FeatureLink>}
          <span className={styles.hint}>{original
            ? `You can still correct ${original.armorOnly ? "the armor plan" : "plan " + original.slot} or restore ${original.label} to undo this level’s exchange.`
            : "One exchange per Artificer level"}</span>
        </div>
        {state.rest !== "long" || desk.quick ? <p>Finish a Long Rest and open Plans in the full sheet to create items.</p>
          : used >= limit ? <p>All items made for this rest.</p> : <>
            <p>{limit - used} {limit - used === 1 ? "creation" : "creations"} left this rest · Make each plan once. Hold Tinker’s Tools.</p>
            <Make desk={desk} />
          </>}
      </Entry>
      {!!held.length && <Entry title="Created items" meta="Oldest first">
        {held.map(({ row, days }) => owner.has("Magic Item Tinker") ? <Maintain key={row.rowId} desk={desk} row={row} />
          : <p key={row.rowId}>{row.name}{row.copy?.attuned && " · attuned"}{days && ` · ${days} days left`}</p>)}
      </Entry>}
    </>
  );
}
