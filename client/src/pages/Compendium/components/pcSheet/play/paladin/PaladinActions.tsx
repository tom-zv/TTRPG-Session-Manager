import { useState } from "react";
import { auraActive, auraRadius } from "shared/domain/encounters/dnd5e/pcPaladin/aura.js";
import { currentPaladinState } from "shared/domain/encounters/dnd5e/pcPaladin/state.js";
import { boardBloodHp } from "shared/domain/encounters/dnd5e/pcPaladin/vampiric.js";
import { companionCosts, companionTurn } from "shared/domain/encounters/dnd5e/pcOwnerTurn.js";
import { PALADIN_OATHS, PALADIN_TRAITS, deathKnight, paladinOf, type PaladinTrait } from "shared/domain/encounters/dnd5e/pcPaladin/traits.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { canRun, usePcSheetAdapter } from "../../adapter.js";
import { CommandNote } from "../../CommandNote.js";
import { useCommand } from "../../useCommand.js";
import { useReactionBlock } from "../ReactionUse.js";
import { CastPopover, pcCastChoices } from "../CastPopover.js";
import { Aura } from "./Aura.js";
import { Attack, MasteryEffects } from "./Attack.js";
import { Channel } from "./Channel.js";
import { ActiveGroups } from "./ChannelTargets.js";
import { EbonEffect, EbonSpells } from "./EbonSpells.js";
import { ebonSpell } from "shared/domain/encounters/dnd5e/pcPaladin/ebonCasting.js";
import { RunicMastery } from "./RunicMastery.js";
import { DeathCoil, Runeforging } from "./DeathKnight.js";
import { Healing } from "./Healing.js";
import { HealingSpells } from "./HealingSpells.js";
import { Warcraft } from "./Warcraft.js";
import { warcraftSpell } from "shared/domain/encounters/dnd5e/pcPaladin/warcraft.js";
import { healingSpells } from "shared/domain/encounters/dnd5e/pcPaladin/healingSpells.js";
import { restorationSpells } from "shared/domain/encounters/dnd5e/pcPaladin/restoration.js";
import { PaladinChoices } from "./Choices.js";
import { Steed } from "./Steed.js";
import { Oath, oathActions } from "./Oath.js";
import { Strike } from "./Strike.js";
import { paladinSpells, revisedSpell } from "shared/domain/encounters/dnd5e/pcPaladin/casting.js";
import { smiteOf } from "shared/domain/encounters/dnd5e/pcPaladin/strike.js";
import { Amount, Commit, type Controls } from "./controls.js";
import { formatModifier } from "../AbilitiesAndSkills.js";
import styles from "./Paladin.module.css";

function Turn({ controls }: { controls: Controls }) {
  const { state } = controls;
  const [total, setTotal] = useState("");
  const { authority } = controls.sheet.context;
  const live = authority.kind === "live";
  const reactionIssue = useReactionBlock();
  const blood = boardBloodHp(controls.sheet, state);
  const companion = companionCosts(companionTurn(controls.sheet.play));
  const shared = { action: companion.action || companion.attacking, "bonus action": companion.bonus };
  return <>
    <strong>Turn and duration</strong>
    {live ? <p>The board advances effects and refreshes your actions and reaction. Turn on tracking to count actions and spells here.</p>
      : <p>Track Paladin actions and casts from any spell list. End your turn before reacting on someone else’s turn.
        The next turn refreshes actions and advances effects by one round.</p>}
    {state.effects?.elder && state.effects.elder.rounds > 1 && <p>Elder Champion restores up to 10 HP at turn start.</p>}
    {blood && blood.maxHp !== controls.sheet.vitals.maxHp && <p>
      Vampiric Blood {blood.active ? "is active" : "ended"}. Set the board maximum to {blood.maxHp}, then current HP to {blood.currentHp}.
    </p>}
    <div className={styles.row}>
      {state.turn && !state.offTurn && !live && <Commit controls={controls} action={{ kind: "turn", step: "end" }}>End turn</Commit>}
      {(!live || !state.turn) && <Commit controls={controls} action={{ kind: "turn", step: "start" }}>
        {live ? "Track actions" : state.turn ? "Next turn" : "Start turn"}
      </Commit>}
      {state.turn && <Commit controls={controls} action={{ kind: "turn", step: "stop" }} secondary>Stop tracking</Commit>}
    </div>
    {state.turn && <div className={styles.result}>
      <strong>{state.offTurn ? "Between turns" : "Your turn"}</strong>
      {!state.offTurn && (["action", "bonus action"] as const).map(when => <p key={when}>{when} · {state.turn?.[when] ?? (shared[when] ? "Used with your companion" : "Ready")}</p>)}
      <p>{reactionIssue ?? <>reaction · {live ? authority.combat.reactionSpent ? "Used on board" : "Ready on board" : state.turn.reaction ?? "Ready"}</>}</p>
      {state.slotCast && <p>Spell slot used for casting</p>}
    </div>}
    <ActiveGroups controls={controls} />
    <MasteryEffects controls={controls} />
    {state.spells?.map((spell, index) => <div key={spell.name} className={styles.group}>
      <div className={styles.line}><strong>{spell.name}</strong><span>{spell.rounds} rounds left</span></div>
      <p>{spell.focus && "Concentration · "}{spell.detail}</p>
      {(spell.blood || spell.name.startsWith("Unholy · ")) && <EbonEffect controls={controls} spell={spell} index={index} key={spell.revision} />}
      {spell.saves?.length ? <>
        <p>DC {spell.saves[0]} · Constitution {formatModifier(controls.sheet.calculated.saves.con.total)}
          {spell.saves.length > 1 && ` · ${spell.saves.length} saves left`}</p>
        <Amount label="Concentration save total" value={total} change={setTotal} min={-100} max={200} />
        <Commit controls={controls} action={{ kind: "focusSave", total: Number(total) }} issue={!total ? "Enter your total including bonuses." : undefined}
          onDone={() => setTotal("")}>Resolve save</Commit>
      </> : null}
      <Commit controls={controls} action={{ kind: "endSpell", index }} secondary>End {spell.name}</Commit>
    </div>)}
    {Object.entries(state.effects ?? {}).map(([id, effect]) => {
      const key = id as PaladinTrait;
      return <div key={id} className={styles.group}>
        <div className={styles.line}><strong>{PALADIN_TRAITS[key].name}</strong><span>{effect.rounds} rounds left</span></div>
        {effect.targets?.length && <p>{effect.targets.join(" · ")}</p>}
        {effect.detail && <p>{effect.detail}</p>}
        <Commit controls={controls} action={{ kind: "end", effect: key }} secondary>End {PALADIN_TRAITS[key].name}</Commit>
      </div>;
    })}
  </>;
}

const panels = { attack: Attack, coil: DeathCoil, rune: Runeforging, runic: RunicMastery, ebon: EbonSpells,
  hands: Healing, healing: HealingSpells, warcraft: Warcraft, channel: Channel, aura: Aura, steed: Steed, strike: Strike,
  turn: Turn, oath: Oath, choices: PaladinChoices };
type Page = keyof typeof panels;

/** Shared by desktop, phone and encounter Play. A single open dialog follows the sheet's canonical revisions. */
export function PaladinActions() {
  const { sheet, context, owner, inGrave } = usePcSheetAdapter();
  const [page, setPage] = useState<Page>();
  const command = useCommand();
  const paladin = paladinOf(sheet.build);
  if (!paladin || !Object.keys(paladin.traits).length || !canRun(context, "paladin") || inGrave || context.authority.kind === "other-scope") return null;
  const state = currentPaladinState(sheet.play, paladin);
  const controls = { sheet, paladin, state, command, castChoices: pcCastChoices, BoardCast: CastPopover };
  const { traits, oath } = paladin;
  const active = Object.keys(state.effects ?? {}).length + (state.spells?.length ?? 0) + (state.groups?.length ?? 0) + (state.marks?.length ?? 0);
  const save = state.spells?.find(row => row.saves?.length)?.saves?.[0];
  const pages: Partial<Record<Page, string>> = {
    attack: traits.mastery && "Attack",
    coil: traits.coil && "Death Coil",
    rune: traits.runeforging && (state.forging?.inscribed?.rune ?? "Runeforging"),
    runic: oath === "ebon" && (traits.runicMastery || paladinSpells(sheet, paladin).some(row => revisedSpell(row, "Summon Undead", 3))
      || state.spells?.some(row => row.spirit)) ? traits.runicMastery ? "Runic Mastery" : "Undead spirit" : undefined,
    ebon: deathKnight(paladin.entry) && traits.casting && paladinSpells(sheet, paladin).some(ebonSpell) ? "Ebon Blade spells" : undefined,
    hands: traits.hands && "Lay on Hands",
    healing: traits.casting && (healingSpells(sheet, paladin).length || restorationSpells(sheet, paladin).length
      || state.spells?.some(row => row.name === "Aura of Vitality")) ? "Healing spells" : undefined,
    warcraft: traits.casting && (paladinSpells(sheet, paladin).some(warcraftSpell) || state.spells?.some(row => row.name === "Consecration"))
      ? "Warcraft spells" : undefined,
    strike: traits.radiant || traits.runicStrikes || paladinSpells(sheet, paladin).some(spell => smiteOf(spell) || revisedSpell(spell, "Divine Favor", 1)) ? "Smite" : undefined,
    channel: traits.channel && "Channel",
    oath: oathActions(controls).length ? traits.intercept || traits.protect ? "Powers & reactions" : "Oath" : undefined,
    steed: traits.steed && "Steed",
    aura: traits.protection && (auraActive(paladin, sheet) ? `Aura · ${auraRadius(paladin)} ft.` : "Aura off"),
    turn: save ? `Turn · Save DC ${save}` : active ? `Turn · ${active} active` : "Turn",
    choices: context.authority.kind === "persistent" && (state.styleLevels || state.rest?.prepare || state.rest?.mastery || page === "choices")
      ? "Change choices" : undefined,
  };
  const Panel = page && pages[page] ? panels[page] : undefined;
  const buttons = (inside: boolean) => Object.entries(pages).map(([id, label]) => label && (
    <Button key={id} size="sm" variant="ghost" aria-haspopup={inside ? undefined : "dialog"} aria-pressed={inside ? page === id : undefined}
      onClick={() => { command.dismiss(); setPage(id as Page); }}>{label}</Button>
  ));
  return <>
    <div className={styles.launch} role="group" aria-label="Paladin actions">{buttons(false)}</div>
    {Panel && <Dialog isOpen title={oath ? `Paladin · ${PALADIN_OATHS[oath]}` : "Paladin"} keepScrollOnReturn
      className={styles.dialog} onClose={() => setPage(undefined)}>
      <div className={styles.content}>
        <div className={styles.launch} role="group" aria-label="Paladin options">{buttons(true)}</div>
        {owner && <p>Charges {owner}.</p>}
        <Panel controls={controls} />
        <CommandNote command={command} />
        {state.last && <div className={styles.result} role="status">
          <strong>Last use · {state.last.title}</strong>
          {state.last.lines.map((line, index) => <p key={index}>{line}</p>)}
        </div>}
      </div>
    </Dialog>}
  </>;
}
