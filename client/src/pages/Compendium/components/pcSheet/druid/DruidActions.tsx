import { classDc } from "shared/domain/encounters/dnd5e/pcDc.js";
import { useRef, useState } from "react";
import { druidState, pcFormUser } from "shared/domain/encounters/dnd5e/pcDruid/rules.js";
import { guardianPool, wornGuardian } from "shared/domain/encounters/dnd5e/pcDruid/guardian.js";
import { druidSpellSource, druidWarcraftSpell } from "shared/domain/encounters/dnd5e/pcDruid/spells.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { canRun, usePcSheetAdapter } from "../adapter.js";
import { useCommand } from "../useCommand.js";
import { CommandNote } from "../CommandNote.js";
import { DruidContext, Pool, SlotChoice, Use, useDruid } from "./DruidControls.js";
import { bonus } from "./DruidRoll.js";
import { MoonSickle } from "./MoonSickle.js";
import { InnervateSummary } from "./Innervate.js";
import { WildCompanion, WildShape } from "./WildShape.js";
import { CirclePowers } from "./CirclePowers.js";
import { FluidForms } from "./FluidForms.js";
import { GuardianArmor } from "./GuardianArmor.js";
import { druidCalls } from "shared/domain/encounters/dnd5e/pcDruid/calls.js";
import { DruidCall } from "./DruidCall.js";
import styles from "./Druid.module.css";

function WarcraftSpells() {
  const { druid, sheet } = useDruid();
  const spells = sheet.calculated.spells.filter(spell => spell.prepared && spell.eligible && druidSpellSource(sheet.build, druid, spell));
  const [self, setSelf] = useState(true);
  return <>
    {spells.map(spell => {
      if (druidWarcraftSpell(spell) !== "innervate") return null;
      return <section key={spell.id} className={styles.stack}>
        <h3>{spell.name}</h3>
          <p>Action · one creature within 30 ft. gains a level 4 slot. Regain a spent Wild Shape.</p>
          <label className={styles.check}><input type="checkbox" checked={self} onChange={event => setSelf(event.target.checked)} />
            Give the slot to me</label>
          {!self && <p>Ask the recipient to choose Receive Innervate on their Spells tab. Only your cast is recorded here.</p>}
          <SlotChoice label="Cast Innervate" min={spell.level}>{slot =>
            <Use action={{ kind: "innervate", spellId: spell.id, slot: slot.id, ...self && { self: true } }}>
              {self ? "Gain a level 4 slot" : "Give another creature a level 4 slot"}
            </Use>}
          </SlotChoice>
      </section>;
    })}
  </>;
}

function Powers() {
  const { druid, state, pool, wisdom } = useDruid();
  const [uses, setUses] = useState(1);
  return <>
    {druid.fury === "Primal Strike" && <p>Primal Strike · +{druid.level >= 15 ? "2d8" : "1d8"} Cold, Fire, Lightning or Thunder once on your turn on a weapon or form hit.</p>}
    {druid.fury === "Potent Spellcasting" && <p>Potent Spellcasting · {bonus(wisdom) || 0} to Druid cantrip damage.
      {druid.level >= 15 && " Ranges of 10 ft. or more include the extra 300 ft."}</p>}
    {druid.level >= 5 && <section className={styles.stack}>
      <h3>Wild Resurgence</h3>
      {pool("wild-shape")?.current === 0 ? <SlotChoice label="Once on your turn">{slot =>
          <Use action={{ kind: "resurgence", slot: slot.id }}>Regain 1 Wild Shape</Use>}
        </SlotChoice> : <p>When empty on your turn, spend a spell slot to regain one use of Wild Shape.</p>}
      {state.resurgenceSlot ? <p>You gained a level 1 slot. This option returns after a Long Rest.</p> : <>
        <p>No action · once per Long Rest</p>
        <Use action={{ kind: "createSlot" }}>Gain level 1 slot · 1 Wild Shape</Use>
      </>}
    </section>}
    {druid.level >= 20 && <section className={styles.stack}>
      <h3>Archdruid</h3>
      <p>Evergreen restores one Wild Shape when you roll Initiative with none. For every ten years, your body ages one.</p>
      {state.magicianSlot ? <p>Nature Magician granted one level {state.magicianSlot} slot this rest.</p> :
        <div className={styles.row}>
          <label className={styles.field}>Nature Magician · once per Long Rest
            <select value={uses} onChange={event => setUses(Number(event.target.value))}>
              {[1, 2, 3, 4].map(n => <option key={n} value={n}>{n} Wild Shape → level {n * 2}</option>)}
            </select>
          </label>
          <Use action={{ kind: "natureMagician", uses }}>{`Gain level ${uses * 2} slot`}</Use>
        </div>}
    </section>}
    {druid.warcraft && <WarcraftSpells />}
  </>;
}

type Panel = "shape" | "companion" | "circle" | "powers" | "fluid" | "guardian" | "call";

export function DruidActions() {
  return <><InnervateSummary /><MoonSickle /><FormActions /></>;
}

function FormActions() {
  const adapter = usePcSheetAdapter();
  const { sheet, context, owner } = adapter;
  const { calculated } = sheet;
  const [panel, setPanel] = useState<Panel>();
  const [message, setMessage] = useState("");
  const opener = useRef<HTMLButtonElement>(null);
  const command = useCommand();
  const hide = wornGuardian(sheet.inventory.items, sheet.play.druid);
  const guardian = sheet.play.druid?.shape?.form === "guardian";
  const druid = pcFormUser(sheet.build, !!hide || guardian);
  if (!druid) return null;
  const state = druidState(druid, sheet.play);
  if (druid.level < 2 && !druid.fluid && !hide && !guardian) return null;
  const wild = druid.level >= 2 && state.shape?.form !== "fluid" && !guardian;
  const pool = (key: string) => calculated.pools.find(counter => counter.id === (key === "shapechanger" ? druid.fluid : druid.pool(key)));
  const shapes = pool("wild-shape");
  const form = calculated.druidForm;
  const circle = druid.entry.subclass?.name;
  const title = { shape: "Wild Shape", companion: "Wild Companion", circle: circle ?? "Circle", powers: "Druid powers",
    fluid: "Boon of Fluid Forms", guardian: "Hide of the Feral Guardian",
    call: state.called ? druidCalls[state.called.kind].name : "Spirit" };
  const wisdom = calculated.abilities.wis.modifier;
  const first = calculated.spells.find(spell => druidSpellSource(sheet.build, druid, spell) && spell.eligible);
  const attack = first?.attack ?? calculated.proficiency + wisdom;
  const dc = classDc(sheet.build, calculated, druid.entry, "wis");
  const open = (key: Panel, label: string) => (
    <Button size="sm" aria-haspopup="dialog" aria-expanded={panel === key} onClick={event => {
      opener.current = event.currentTarget;
      setMessage("");
      setPanel(key);
    }}>{label}</Button>
  );
  const close = () => { command.dismiss(); setPanel(undefined); };
  return (
    <section className={styles.strip} aria-label={druid.level ? "Druid actions" : "Shape-changing actions"}>
      <div className={styles.row}>
        {wild && open("shape", `Wild Shape · ${shapes?.current ?? 0}/${shapes?.capacity ?? 0}`)}
        {wild && druid.circle && circle && open("circle", circle.replace(/^Circle of (the )?/, ""))}
        {wild && open("companion", state.familiar?.beast.name ?? "Companion")}
        {state.called && open("call", `${title.call} · ${state.called.hp} HP`)}
        {wild && (druid.level >= 5 || druid.warcraft && druid.level >= 3) && open("powers", druid.fury ? "Fury & slots" : "Druid powers")}
        {!guardian && druid.fluid && open("fluid", `Shapechanger · ${pool("shapechanger")?.current ?? 0}/1`)}
        {(hide || guardian) && open("guardian", guardian ? "Polymorph · active" : `Feral Guardian · ${hide && guardianPool(hide, sheet.play).current}/1`)}
      </div>
      {wild && state.known.length < druid.knownLimit && <small>Choose {druid.knownLimit - state.known.length} more in Wild Shape.</small>}
      {form && <b>{form.name} · AC {calculated.ac.total} · open {guardian ? "Polymorph" : wild ? "Wild Shape" : "Shapechanger"} for attacks</b>}
      {state.spiritHp && <small>Wildfire {state.spiritHp} HP</small>}
      {panel && <Dialog isOpen onClose={close} returnFocusRef={opener} title={title[panel]}>
        <DruidContext.Provider value={{ sheet, druid, state, command, wisdom, attack, dc, pool, announce: setMessage }}>
          <div className={styles.panel}>
            <div className={styles.status}>
              <div className={styles.row}><b>{owner ?? sheet.entity.name}</b> · {panel === "guardian" ? "Polymorph" : panel === "fluid" ? "Shapechanger" : "Wild Shape"}
                {panel !== "guardian" && <Pool name={panel === "fluid" ? "shapechanger" : "wild-shape"} />}</div>
              {panel !== "fluid" && panel !== "guardian" && <p className={styles.note}>Spell attack {bonus(attack) || 0} · save DC {dc} · short rest +1 · long rest all</p>}
              {form && hide && <p>Feral Guardian · +{hide.rules?.feralGuardian} included on melee attack and damage rolls.</p>}
              {!canRun(context, "druid") && <p>Read only. Use your active character when the sheet is ready.</p>}
              <CommandNote command={command} />
              <p role="status">{command.pending ? "Saving…" : message}</p>
            </div>
            {panel === "shape" && <WildShape />}
            {panel === "fluid" && <FluidForms />}
            {panel === "guardian" && <GuardianArmor />}
            {panel === "call" && <DruidCall />}
            {panel === "companion" && <WildCompanion />}
            {panel === "powers" && <Powers />}
            {panel === "circle" && <CirclePowers />}
          </div>
        </DruidContext.Provider>
      </Dialog>}
    </section>
  );
}
