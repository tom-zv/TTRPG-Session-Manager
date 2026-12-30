import { useState } from "react";
import { entrySpell } from "shared/domain/encounters/dnd5e/pcPlayEntries.js";
import { Button } from "src/components/Button/Button.js";
import { usePcSheetAdapter } from "../../adapter.js";
import { useNamedReaction, useReactionBlock } from "../ReactionUse.js";
import type { PcSheet, PcSpellView } from "shared/DTO/pcSheets/types.js";
import { paladinSpells } from "shared/domain/encounters/dnd5e/pcPaladin/casting.js";
import { healingSelf, receivesLight } from "shared/domain/encounters/dnd5e/pcPaladin/healing.js";
import { warcraftIssue, warcraftSpell } from "shared/domain/encounters/dnd5e/pcPaladin/warcraft.js";
import { formatModifier } from "../AbilitiesAndSkills.js";
import { Amount, Commit, Roll, Toggle, type Controls } from "./controls.js";
import { usePayment } from "./payment.js";
import { Target } from "./Targets.js";
import styles from "./Paladin.module.css";

export function WarcraftReactionNotice({ sheet, spell }: { sheet: PcSheet; spell: PcSpellView }) {
  const name = warcraftSpell(spell);
  if (!name || name === "Consecration") return null;
  const issue = warcraftIssue(sheet, name);
  return <p>{issue ?? (name === "Divine Shield"
    ? "Use when taking damage. Prevent this hit and all damage until your next turn. Correct any damage already entered on the board."
    : "Use after becoming Bloodied or taking damage while Bloodied. Find your healing roll in Paladin → Turn and apply it on the board.")}</p>;
}

function Consecration({ controls }: { controls: Controls }) {
  const [target, setTarget] = useState({ name: "", feet: 5 });
  const [start, setStart] = useState(false);
  const [covered, setCovered] = useState(false);
  const [rolled, setRolled] = useState("");
  return <div className={styles.group}>
    <strong>Consecration · Start of a creature’s turn</strong>
    <Target label="Chosen creature" target={target} range={15} change={setTarget} />
    <Toggle checked={start} change={setStart}>Its turn starts here</Toggle>
    <Toggle checked={covered} change={setCovered}>Behind Total Cover</Toggle>
    <Roll label="Radiant damage · d8" value={rolled} change={setRolled} sides={8} />
    <Commit controls={controls} action={{ kind: "consecration", target, start, covered, rolled: Number(rolled) }}
      issue={!target.name.trim() || !rolled ? "Enter a target and roll damage." : undefined}
      onDone={() => { setTarget({ name: "", feet: 5 }); setRolled(""); setStart(false); }}>Record damage</Commit>
  </div>;
}

function BoardReaction({ controls, spell }: { controls: Controls; spell: PcSpellView }) {
  const { BoardCast, sheet, state } = controls;
  const { reactions } = usePcSheetAdapter();
  const blocked = useReactionBlock();
  const [anchor, setAnchor] = useState<HTMLElement>();
  const entry = useNamedReaction((row, from) => {
    const candidate = entrySpell(from, row);
    return candidate?.id === spell.id && candidate.sourceId === spell.sourceId;
  });
  const active = state.spells?.find(row => row.name === spell.name);
  const name = warcraftSpell(spell);
  if (!name) return null;
  return <>
    {active && <p role="status">{active.detail}</p>}
    <WarcraftReactionNotice sheet={sheet} spell={spell} />
    {BoardCast && reactions?.use && !reactions.barred && entry
      ? <>
        {blocked && <p role="status">{blocked}</p>}
        <Button disabled={!!blocked || !!warcraftIssue(sheet, name) || reactions.locked} aria-haspopup="dialog"
          onClick={event => setAnchor(event.currentTarget)}>Cast {name} · Reaction</Button>
        {anchor && <BoardCast anchor={anchor} sourceId={spell.sourceId} spellId={spell.id} entryKey={entry.key} onClose={() => setAnchor(undefined)} />}
      </>
      : <p>Open this character on the encounter board to react.</p>}
  </>;
}

function Casting({ controls, spell }: { controls: Controls; spell: PcSpellView }) {
  const { sheet, state, paladin } = controls;
  const name = warcraftSpell(spell);
  const { cast, picker } = usePayment(controls, spell);
  const [incoming, setIncoming] = useState("");
  const [triggered, setTriggered] = useState(false);
  const [rolled, setRolled] = useState("");
  const [light, setLight] = useState("");
  const [swift, setSwift] = useState(!!controls.swift);
  const [near, setNear] = useState(false);
  if (!name) return null;
  if (name === "Consecration") return <>
    <p>Concentration · 1 minute · 15 ft. around you. Fiends and Undead face Difficult Terrain. Choose creatures for 1d8 radiant at turn start.</p>
    {picker}
    {state.effects?.elder && <Toggle checked={swift} change={setSwift}>Swift Spells · Bonus action</Toggle>}
    {cast && <Commit controls={controls} action={{ kind: "consecrate", cast, swift }}>
      Cast Consecration · {swift ? "Bonus action" : "Action"}
    </Commit>}
  </>;
  if (sheet.context.authority.kind === "live") return <BoardReaction controls={controls} spell={spell} />;
  const issue = warcraftIssue(sheet, name);
  if (name === "Divine Shield") return <>
    <p>Use before applying the damage. Until your next turn, prevent all damage, forced movement and Speed reductions.</p>
    {picker}
    <Amount label="Incoming damage" value={incoming} min={1} change={setIncoming} />
    {cast && <Commit controls={controls} action={{ kind: "divineShield", cast, incoming: Number(incoming) }}
      issue={issue ?? (!incoming ? "Enter the damage before you take it." : undefined)} onDone={() => setIncoming("")}>
      Cast Divine Shield · Reaction
    </Commit>}
  </>;
  const extra = receivesLight(sheet, paladin, healingSelf(sheet));
  const modifier = sheet.calculated.abilities[spell.ability ?? "cha"].modifier;
  return <>
    <p>Restore 8d4 {formatModifier(modifier)} HP. Gain Advantage on your next attack before your next turn ends.</p>
    {picker}
    <Toggle checked={triggered} change={setTriggered}>I just became Bloodied or took damage while Bloodied</Toggle>
    <Roll label="Healing · 8d4" count={8} sides={4} value={rolled} change={setRolled} />
    {extra && <Roll label="Lightbringer · d6" sides={6} value={light} change={setLight} />}
    {state.steed && !state.steed.riding && <Toggle checked={near} change={setNear}>My steed is within 5 ft.</Toggle>}
    {cast && <Commit controls={controls}
      action={{ kind: "guidedPrayer", cast, triggered, rolled: Number(rolled), ...(extra && { light: Number(light) }), near: !!state.steed && near }}
      issue={issue ?? (!rolled || extra && !light ? "Enter each healing roll." : undefined)}
      onDone={() => { setRolled(""); setLight(""); setTriggered(false); setNear(false); }}>Cast Guided Prayer · Reaction</Commit>}
  </>;
}

export function Warcraft({ controls }: { controls: Controls }) {
  const { sheet, paladin, state } = controls;
  const choices = paladinSpells(sheet, paladin).filter(warcraftSpell);
  const [id, setId] = useState<string>();
  const spell = controls.spell ?? (id ? choices.find(row => row.id === id) : choices[0]);
  const active = state.spells?.find(row => row.name === "Consecration");
  return <>
    {!controls.spell && choices.length > 0 && <label className={styles.field}>Warcraft spell
      <select value={spell?.id ?? ""} onChange={event => setId(event.target.value)}>
        {!spell && <option value="">Choose a spell</option>}
        {choices.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
      </select>
    </label>}
    {spell && <Casting key={spell.id} controls={controls} spell={spell} />}
    {active && <Consecration controls={controls} />}
  </>;
}
