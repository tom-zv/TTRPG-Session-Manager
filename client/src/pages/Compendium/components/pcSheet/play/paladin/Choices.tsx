import { useState } from "react";
import type { PcSpell, PcSpellId, PcSpellSource } from "shared/DTO/pcSheets/types.js";
import { pcClassSpellSources } from "shared/domain/encounters/dnd5e/pcAcquire/casting.js";
import { classCasting } from "shared/domain/encounters/dnd5e/pcClassRules.js";
import { isPcMasteryChoice, pcMasteryOwnerIds, pcMasteryTaken } from "shared/domain/encounters/dnd5e/pcMastery.js";
import { paladinPreparation } from "shared/domain/encounters/dnd5e/pcPaladin/choices.js";
import { currentPaladinState } from "shared/domain/encounters/dnd5e/pcPaladin/state.js";
import { CANTRIP_STYLES, cantripList, PALADIN_TRAITS, paladinOf, type CantripStyle } from "shared/domain/encounters/dnd5e/pcPaladin/traits.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { canRun, usePcSheetAdapter } from "../../adapter.js";
import { classSpellList, usePcCatalogAdapter } from "../../catalogAdapter.js";
import { CommandNote } from "../../CommandNote.js";
import { useCommand } from "../../useCommand.js";
import type { Pick as SpellPick } from "../../features/choosers/draft.js";
import { SpellChooser } from "../../features/choosers/SpellChooser.js";
import { Commit, type Controls } from "./controls.js";
import styles from "./Paladin.module.css";

type ChoiceControls = Pick<Controls, "sheet" | "command" | "paladin" | "state">;
type Exchange = "prepare" | CantripStyle;

function SpellExchange({ controls, kind, onDone }: { controls: ChoiceControls; kind: Exchange; onDone?: () => void }) {
  const { sheet, paladin, command } = controls;
  const { build } = sheet;
  const { entry, traits } = paladin;
  const cantrip = kind !== "prepare";
  const catalog = usePcCatalogAdapter();
  const [outgoing, setOutgoing] = useState<PcSpellId>();
  const [picks, setPicks] = useState<SpellPick[]>([]);
  const id = picks[0]?.spellId;
  const selected = catalog?.useSpellDetail(id ?? null);
  const styleId = cantrip && traits[kind]?.source.catalogId;
  const style = catalog?.useDetails(styleId ? [styleId] : []);
  const source = cantrip ? build.spellSources.find(row => row.featureId === traits[kind]?.id && row.featureId)
    : pcClassSpellSources(build, entry)[0];
  const ready = sheet.calculated.spells.filter(spell => spell.sourceId === source?.id && spell.prepared);
  const eligible = ready.filter(spell => cantrip ? spell.level === 0 && spell.spellId : paladinPreparation(sheet, spell));
  const list = classSpellList(build, entry);
  if (!catalog || (!cantrip && !list)) return <p>The class spell list is unavailable here.</p>;
  if (!eligible.length) return <p>{cantrip ? "Finish choosing both cantrips in Build." : "Prepare your first Paladin spells in Spells."}</p>;
  const detail = id && selected?.data?.id === id ? selected.data : undefined;
  const incoming: PcSpell | undefined = detail && {
    id: "paladin-preview" as PcSpellId, spellId: detail.id, name: detail.name, level: detail.level,
    source: detail.source, availability: cantrip ? "learned" : "preparable",
  };
  const held = eligible.find(row => row.id === outgoing);
  const query = cantrip ? { levels: [0], classes: [cantripList(kind)] }
    : { ...list, levels: Array.from({ length: classCasting(entry).maxSpellLevel }, (_, index) => index + 1) };
  return <div className={styles.group}>
    <p>{cantrip ? `Level ${controls.state.styleLevels?.[kind]} · Replace one ${PALADIN_TRAITS[kind].name} cantrip. Keep ${source?.ability?.toUpperCase() ?? "your spellcasting ability"}.`
      : "Long Rest · Replace one prepared Paladin spell. Your oath and other spell sources stay as they are."}</p>
    <label className={styles.field}>Replace
      <select value={held?.id ?? ""} onChange={event => setOutgoing(event.target.value as PcSpellId)}>
        <option value="">Choose a {cantrip ? "cantrip" : "prepared spell"}</option>
        {eligible.map(row => <option key={row.id} value={row.id}>{row.name}{row.source && ` · ${row.source}`}</option>)}
      </select>
    </label>
    {held && <SpellChooser label={cantrip ? `New ${cantripList(kind)} cantrip` : "New Paladin spell"} count={1} picks={picks} onChange={setPicks}
      query={query} disabled={command.locked} fits={spell => spell.origin === "imported"
        && !ready.some(row => row.spellId === spell.id || row.name.toLowerCase() === spell.name.toLowerCase())} />}
    {held && id && <Commit controls={controls} action={{ kind, outgoing: held.id, spellId: id }}
      catalog={{ spell: incoming, options: style?.options }} onDone={onDone}
      issue={selected?.status === "loading" || style?.loading ? "Reading the selection…" : undefined}>
      Replace {held.name} with {picks[0].label}
    </Commit>}
  </div>;
}

function Masteries({ controls }: { controls: ChoiceControls }) {
  const { sheet: { build }, paladin: { entry } } = controls;
  const catalog = usePcCatalogAdapter();
  const detail = catalog?.useDetails([...new Set([...pcMasteryOwnerIds(build), ...entry.origin.catalogId ? [entry.origin.catalogId] : []])]);
  const award = entry.origin.catalogId && detail?.options.get(entry.origin.catalogId)?.choices.find(isPcMasteryChoice);
  const [draft, setDraft] = useState<string[]>();
  if (!detail || !award) return <p>{detail?.loading ? "Reading weapons…" : "The weapon list is unavailable here."}</p>;
  const held = entry.origin.choices?.find(row => row.key === award.key)?.selections ?? [];
  const weapons = draft ?? held.map(pick => pick.key);
  const taken = pcMasteryTaken(build, detail.options, `class:${entry.id}`, award.key);
  const eligible = award.values.filter(value => value.weaponCategory && !taken.has(value.value));
  return <div className={styles.group}>
    <p>Long Rest · Change one or both masteries. Keep two different Simple or Martial weapons.</p>
    {held.length > 0 && <p>Current · {held.map(row => row.label).join(" and ")}</p>}
    {[0, 1].map(index => <label className={styles.field} key={index}>Weapon {index + 1}
      <select value={weapons[index] ?? ""} onChange={event => {
        const next = [...weapons];
        next[index] = event.target.value;
        setDraft(next);
      }}>
        <option value="">Choose a weapon</option>
        {eligible.map(weapon => <option key={weapon.value} value={weapon.value} disabled={weapons[1 - index] === weapon.value}>
          {weapon.label} · {weapon.weaponCategory}
        </option>)}
      </select>
    </label>)}
    <Commit controls={controls} action={{ kind: "mastery", weapons }} catalog={{ options: detail.options }}
      issue={!weapons[0] || !weapons[1] ? "Choose two weapons." : detail.loading ? "Reading weapons…" : undefined}>
      Save masteries
    </Commit>
  </div>;
}

export function PaladinChoices({ controls }: { controls: ChoiceControls }) {
  const { state } = controls;
  const labels = { blessed: "Blessed Warrior", arcane: "Arcane Warrior", prepare: "Prepared spell", mastery: "Weapon Mastery" };
  const [choice, setChoice] = useState<keyof typeof labels>();
  const available = (Object.keys(labels) as (keyof typeof labels)[]).filter(key =>
    key === "blessed" || key === "arcane" ? state.styleLevels?.[key] : state.rest?.[key]);
  const selected = choice && available.includes(choice) ? choice : available[0];
  if (!selected) return <p>Your choices are saved.</p>;
  return <>
    <div className={styles.row}>{available.map(key => <Button key={key} size="sm" aria-pressed={key === selected}
      onClick={() => setChoice(key)}>{labels[key]}</Button>)}</div>
    {selected === "mastery" ? <Masteries controls={controls} /> : <SpellExchange controls={controls} kind={selected} key={selected} />}
  </>;
}

export function PaladinPreparationLink({ source }: { source: PcSpellSource }) {
  const { sheet, context, inGrave } = usePcSheetAdapter();
  const [open, setOpen] = useState(false);
  const command = useCommand();
  const paladin = paladinOf(sheet.build);
  if (!paladin || inGrave || context.authority.kind !== "persistent" || !canRun(context, "paladin")) return null;
  const state = currentPaladinState(sheet.play, paladin);
  const style = CANTRIP_STYLES.find(key => source.featureId && source.featureId === paladin.traits[key]?.id);
  if (!(style ? state.styleLevels?.[style] : state.rest?.prepare && source.id === pcClassSpellSources(sheet.build, paladin.entry)[0]?.id)) return null;
  const label = style ? `Replace a ${PALADIN_TRAITS[style].name} cantrip` : "Exchange a Paladin spell";
  return <div className={styles.row}>
    <Button variant="secondary" size="sm" aria-haspopup="dialog" onClick={() => { command.dismiss(); setOpen(true); }}>{label}</Button>
    {open && <Dialog isOpen title={label} className={styles.dialog} onClose={() => setOpen(false)}>
      <div className={styles.content}>
        <SpellExchange controls={{ sheet, paladin, state, command }} kind={style ?? "prepare"} onDone={() => setOpen(false)} />
        <CommandNote command={command} />
      </div>
    </Dialog>}
  </div>;
}
