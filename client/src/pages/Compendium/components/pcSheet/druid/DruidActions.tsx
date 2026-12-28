import { useRef, useState } from "react";
import type { PcDruidElement } from "shared/DTO/pcSheets/druid.js";
import { druidState, pcFormUser } from "shared/domain/encounters/dnd5e/pcDruid/rules.js";
import { shiftingHp } from "shared/domain/encounters/dnd5e/pcDruid/shapechanger.js";
import { guardianPool, wornGuardian } from "shared/domain/encounters/dnd5e/pcDruid/guardian.js";
import { druidSpellSource, druidWarcraftSpell } from "shared/domain/encounters/dnd5e/pcDruid/spells.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { canRun, usePcSheetAdapter } from "../adapter.js";
import { useCommand } from "../useCommand.js";
import { CommandNote } from "../CommandNote.js";
import { DruidContext, Pool, SlotChoice, TempChoice, Use, useDruid } from "./DruidControls.js";
import { bonus, Roll } from "./DruidRoll.js";
import { MoonSickle } from "./MoonSickle.js";
import { InnervateSummary } from "./Innervate.js";
import { WildCompanion, WildShape } from "./WildShape.js";
import { CirclePowers } from "./CirclePowers.js";
import { FluidForms } from "./FluidForms.js";
import { GuardianArmor } from "./GuardianArmor.js";
import { DruidTime } from "./DruidTime.js";
import { druidCalls } from "shared/domain/encounters/dnd5e/pcDruid/calls.js";
import { druidConcentration } from "shared/domain/encounters/dnd5e/pcDruid/concentration.js";
import { ConcentrationSave } from "./ConcentrationSave.js";
import { DruidCall } from "./DruidCall.js";
import { WarcraftRolls } from "./WarcraftRolls.js";
import styles from "./Druid.module.css";

function WarcraftSpells() {
  const { druid, sheet, state } = useDruid();
  const treeHp = shiftingHp(10, druid.fluid);
  const spells = sheet.calculated.spells.filter(spell => spell.prepared && spell.eligible && druidSpellSource(sheet.build, druid, spell));
  const [self, setSelf] = useState(true);
  return <>
    {state.tree && <section className={styles.active}>
      <h3>Tree of Life · 1 minute</h3>
      <p>AC +2 · Large · Speed 10 ft. No slowing or extra cost for difficult terrain. Immune to Paralyzed, Restrained and involuntary shape changes.</p>
      <p>Advantage on Druid spell attacks, +1 to Druid save DCs and extra healing on slotted spells.</p>
      <Roll name="Additional healing" dice="1d8" />
      <Use action={{ kind: "endSpell" }}>End Tree of Life</Use>
    </section>}
    {spells.map(spell => {
      const key = druidWarcraftSpell(spell);
      if (key !== "innervate" && key !== "tree") return null;
      return <section key={spell.id} className={styles.stack}>
        <h3>{spell.name}</h3>
        {key === "innervate" ? <>
          <p>Action · one creature within 30 ft. gains a level 4 slot. Regain a spent Wild Shape.</p>
          <label className={styles.check}><input type="checkbox" checked={self} onChange={event => setSelf(event.target.checked)} />
            Give the slot to me</label>
          {!self && <p>Ask the recipient to choose Receive Innervate on their Spells tab. Only your cast is recorded here.</p>}
          <SlotChoice label="Cast Innervate" min={spell.level}>{slot =>
            <Use action={{ kind: "innervate", spellId: spell.id, slot: slot.id, ...self && { self: true } }}>
              {self ? "Gain a level 4 slot" : "Give another creature a level 4 slot"}
            </Use>}
          </SlotChoice>
        </> : <>
          <p>Bonus Action · 1 minute · +2 AC · {treeHp} temporary HP.</p>
          <SlotChoice label="Cast Tree of Life" min={spell.level}>{slot =>
            <TempChoice amount={treeHp}>{keepTemp =>
              <Use action={{ kind: "tree", spellId: spell.id, slot: slot.id, keepTemp }}>Become a Tree of Life</Use>}
            </TempChoice>}
          </SlotChoice>
        </>}
      </section>;
    })}
  </>;
}

function Powers() {
  const { druid, state, pool, wisdom } = useDruid();
  const [element, setElement] = useState<PcDruidElement>("cold");
  const [uses, setUses] = useState(1);
  const dice = druid.level >= 15 ? "2d8" : "1d8";
  return <>
    {druid.fury === "Primal Strike" && <section className={styles.stack}>
      <h3>Primal Strike</h3>
      <p>Once on your turn when a weapon or Wild Shape attack hits.</p>
      {state.primalStrike ? <Roll name={`Extra ${state.primalStrike}`} dice={dice} critical /> :
        <div className={styles.row}>
          <label className={styles.field}>Damage type
            <select value={element} onChange={event => setElement(event.target.value as PcDruidElement)}>
              <option value="cold">Cold</option><option value="fire">Fire</option>
              <option value="lightning">Lightning</option><option value="thunder">Thunder</option>
            </select>
          </label>
          <Use action={{ kind: "primalStrike", element }}>{`Add ${dice} ${element}`}</Use>
        </div>}
    </section>}
    {druid.fury === "Potent Spellcasting" && <p>Potent Spellcasting · {bonus(wisdom) || 0} to Druid cantrip damage.
      {druid.level >= 15 && " Ranges of 10 ft. or more include the extra 300 ft."}</p>}
    {druid.level >= 5 && <section className={styles.stack}>
      <h3>Wild Resurgence</h3>
      {state.resurgenceUsed ? <p>You have already regained a use this turn.</p> :
        pool("wild-shape")?.current === 0 ? <SlotChoice label="Once on your turn">{slot =>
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

type Panel = "shape" | "companion" | "circle" | "powers" | "fluid" | "guardian" | "call" | "strikes";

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
  if (druid.level < 2 && !druid.fluid && !hide && !guardian && !state.strikes && panel !== "strikes") return null;
  const wild = druid.level >= 2 && state.shape?.form !== "fluid" && !guardian;
  const pool = (key: string) => calculated.pools.find(counter => counter.id === (key === "shapechanger" ? druid.fluid : druid.pool(key)));
  const shapes = pool("wild-shape");
  const form = calculated.druidForm;
  const save = druidConcentration(state)?.concentrationSaves?.[0];
  const circle = druid.entry.subclass?.name;
  const title = { shape: "Wild Shape", companion: "Wild Companion", circle: circle ?? "Circle", powers: "Druid powers",
    fluid: "Boon of Fluid Forms", guardian: "Hide of the Feral Guardian", strikes: "Spell rolls",
    call: state.call ? druidCalls[state.call.kind].name : "Concentration" };
  const wisdom = calculated.abilities.wis.modifier;
  const first = calculated.spells.find(spell => druidSpellSource(sheet.build, druid, spell) && spell.eligible);
  const attack = first?.attack ?? calculated.proficiency + wisdom;
  const dc = first?.dc ?? 8 + calculated.proficiency + wisdom;
  const open = (key: Panel, label: string) => (
    <Button size="sm" aria-haspopup="dialog" aria-expanded={panel === key} onClick={event => {
      opener.current = event.currentTarget;
      setMessage("");
      setPanel(key);
    }}>{label}</Button>
  );
  const active = [state.constellation, state.sea && "Wrath of the Sea", state.symbiosis && "Symbiotic Entity",
    state.shape?.spell === "prowl" && "Invisible (Feral Prowl)",
    state.sanctuary && "Sanctuary", state.tree && "Tree of Life", state.totem && `${state.totem} spirit`,
    state.spiritHp && `Wildfire ${state.spiritHp} HP`, state.step && "Step advantage"].filter(Boolean);
  const close = () => { command.dismiss(); setPanel(undefined); };
  return (
    <section className={styles.strip} aria-label={druid.level ? "Druid actions" : "Shape-changing actions"}>
      <div className={styles.row}>
        {wild && open("shape", `Wild Shape · ${shapes?.current ?? 0}/${shapes?.capacity ?? 0}`)}
        {wild && druid.circle && circle && open("circle", circle.replace(/^Circle of (the )?/, ""))}
        {wild && open("companion", state.familiar?.beast.name ?? "Companion")}
        {state.strikes && open("strikes", "Spell rolls")}
        {state.call && open("call", `${title.call}${save ? ` · CON save DC ${save}` : state.call.hp ? ` · ${state.call.hp} HP` : ` · level ${state.call.rank}`}`)}
        {wild && (druid.level >= 5 || druid.warcraft && druid.level >= 3) && open("powers", druid.fury ? "Fury & slots" : "Druid powers")}
        {!guardian && druid.fluid && open("fluid", `Shapechanger · ${pool("shapechanger")?.current ?? 0}/1`)}
        {(hide || guardian) && open("guardian", guardian ? `Polymorph · ${save ? `CON save DC ${save}` : "active"}` : `Feral Guardian · ${hide && guardianPool(hide, sheet.play).current}/1`)}
      </div>
      {wild && state.known.length < druid.knownLimit && <small>Choose {druid.knownLimit - state.known.length} more in Wild Shape.</small>}
      {form && <b>{form.name} · AC {calculated.ac.total} · open {guardian ? "Polymorph" : wild ? "Wild Shape" : "Shapechanger"} for attacks</b>}
      {!!active.length && <small>{active.join(" · ")}</small>}
      {panel && <Dialog isOpen onClose={close} returnFocusRef={opener} title={title[panel]}>
        <DruidContext.Provider value={{ sheet, druid, state, command, wisdom, attack, dc, pool, announce: setMessage }}>
          <div className={styles.panel}>
            <div className={styles.status}>
              <div className={styles.row}><b>{owner ?? sheet.entity.name}</b> · {panel === "strikes" ? "Latest casts" : panel === "guardian" ? "Polymorph" : panel === "fluid" ? "Shapechanger" : "Wild Shape"}
                {panel !== "guardian" && panel !== "strikes" && <Pool name={panel === "fluid" ? "shapechanger" : "wild-shape"} />}</div>
              {panel !== "fluid" && panel !== "guardian" && panel !== "strikes" && <p className={styles.note}>Spell attack {bonus(attack) || 0} · save DC {dc} · short rest +1 · long rest all</p>}
              {form && hide && <p>Feral Guardian · +{hide.rules?.feralGuardian} included on melee attack and damage rolls.</p>}
              {!canRun(context, "druid") && <p>Read only. Use your active character when the sheet is ready.</p>}
              <DruidTime />
              <CommandNote command={command} />
              <p role="status">{command.pending ? "Saving…" : message}</p>
            </div>
            {(panel === "call" && !!state.call || panel === "guardian" && guardian) && <ConcentrationSave />}
            {panel === "shape" && <WildShape />}
            {panel === "fluid" && <FluidForms />}
            {panel === "guardian" && <GuardianArmor />}
            {panel === "call" && <DruidCall />}
            {panel === "strikes" && <WarcraftRolls />}
            {panel === "companion" && <WildCompanion />}
            {panel === "powers" && <Powers />}
            {panel === "circle" && <CirclePowers />}
          </div>
        </DruidContext.Provider>
      </Dialog>}
    </section>
  );
}
