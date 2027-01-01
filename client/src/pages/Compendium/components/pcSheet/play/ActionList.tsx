import { castTermsOf } from "shared/domain/encounters/dnd5e/pcCastingTime.js";
import { createContext, Fragment, useContext, useId, useRef, useState, type ReactNode, type Ref } from "react";
import type { PcAttack, PcFeature, PcFeatureId, PcPoolId, PcSheet, PcSpellId, PcSpellSourceId, PcSpellView, PcTiming } from "shared/DTO/pcSheets/types.js";
import { canBePactWeapon, isPcAttackAtHand } from "shared/domain/encounters/dnd5e/pcAttackCount.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { AttackForm } from "../features/AttackForm.js";
import { useBuildSave } from "../features/buildChanges.js";
import { CommandNote } from "../CommandNote.js";
import { PipCounter } from "../ui/PipCounter.js";
import { GmReaderContext, PlayerReaderContext } from "../ui/gmReader.js";
import { SheetPreview, useCloseSheetPreview } from "./SheetPreview.js";
import { canRun, usePcSheetAdapter } from "../adapter.js";
import { AttackReasons, attackText, DamageReasons, damageText, hitCallLines, ReasonValue } from "../../ArmorCard/HitCard.js";
import { pcArmorDisadvantage } from "shared/domain/encounters/dnd5e/pcArmorTraining.js";
import { CastPopover, castUnavailable, pcCastChoices } from "./CastPopover.js";
import { FeatureDetail, FeaturePreview } from "./FeaturePreview.js";
import { PlayChooser } from "./PlayChooser.js";
import { isNamedReaction, type ActionEntry, type PlayAttack as Attack } from "shared/domain/encounters/dnd5e/pcPlayEntries.js";
import { withModuleChoices } from "./playEntries.js";
import { counterText, UNLIMITED_USES } from "./counterText.js";
import { ConvertSlots } from "./ConvertSlots.js";
import { PoolActions, poolCounter } from "./ResourceCounter.js";
import { reactionPrice, UseReaction, useReactionBlock } from "./ReactionUse.js";
import { PaladinActions } from "./paladin/PaladinActions.js";
import { SpellActionName } from "./SpellActionPreview.js";
import { castPoolId } from "shared/domain/encounters/dnd5e/pcCastCandidates.js";
import { UseFeatureInEncounter, UseInEncounter } from "../ui/UseInEncounter.js";
import styles from "./PlayTab.module.css";

const TIMINGS: { timing: PcTiming; label: string }[] = [
  { timing: "action", label: "Action" },
  { timing: "bonus action", label: "Bonus Action" },
  { timing: "reaction", label: "Reaction" },
  { timing: "other", label: "Other" },
];

function rollText(attack: Attack): string | undefined {
  const { roll, rollValue } = attack;
  if (rollValue === undefined) return undefined;
  if (typeof rollValue === "string") return rollValue;
  switch (roll.kind) {
    case "attack":
      return attackText(rollValue, attack.attackCard);
    case "save":
      // `roll.ability` sets the DC; naming it here would read as the ability the target saves with.
      return `DC ${rollValue}`;
    case "spell":
      return roll.roll === "attack" ? attackText(rollValue, attack.attackCard) : `DC ${rollValue}`;
    case "manual":
      return String(rollValue);
  }
}

/**
 * Every pool that could pay for this spell now, with its remaining uses (surfaces U4: an action's
 * slot cost shows its counter inline). The player still picks the payment in the cast popup.
 */
function SpellSlotState({ spell, name }: { spell: PcSpellView; name: string }) {
  const { sheet } = usePcSheetAdapter();
  const choices = pcCastChoices(sheet, spell.sourceId, spell.id);
  if (choices.length === 0) return <span className={styles.muted}>{castUnavailable(sheet, spell)}</span>;
  return (
    <ul className={styles.slotState} aria-label={`${name} slots`}>
      {choices.map(choice => {
        const poolId = "poolId" in choice.payment ? choice.payment.poolId : undefined;
        const pool = poolId ? sheet.calculated.pools.find(entry => entry.id === poolId) : undefined;
        return (
          <li key={poolId ?? choice.payment.kind}>
            <span>{choice.label}</span>{pool && <> <span className={styles.slotCount}>{counterText(pool)}</span></>}
          </li>
        );
      })}
    </ul>
  );
}

/** The player row's short slot note: the level and what its payable pools still hold. */
function SlotNote({ spell }: { spell: PcSpellView }) {
  const { sheet } = usePcSheetAdapter();
  const pools = new Set(pcCastChoices(sheet, spell.sourceId, spell.id).flatMap(choice => "poolId" in choice.payment ? [choice.payment.poolId] : []));
  const left = sheet.calculated.pools.filter(pool => pools.has(pool.id) && (pool.kind === "slot" || pool.kind === "pact" || pool.slotFor));
  if (left.length === 0) return null;
  return <span className={styles.playerNote}>L{spell.level} · {left.reduce((sum, pool) => sum + pool.current, 0)} left</span>;
}

/** Amber "No slots"; assistive tech hears why, and the disabled Cast beside it points here. */
function NoSlots({ id, level }: { id: string; level: number }) {
  const reason = `No level ${level}+ spell slot remaining`;
  return (
    <span id={id} className={styles.noSlots} title={reason}>
      <span aria-hidden="true">No slots</span><span className="visually-hidden">{reason}</span>
    </span>
  );
}

type CastTarget = { sourceId: PcSpellSourceId; spellId: PcSpellId; key: string };

type OnCast = (target: CastTarget, trigger: HTMLButtonElement) => void;

type AttackParts = {
  attack: Attack;
  /** The feature this attack belongs to. */
  feature?: PcFeature;
  /** Absent for an attack the sheet makes from a held feature: the build has nothing to edit. */
  onEdit?: () => void;
  onOpenInFeatures?: (id: PcFeatureId) => void;
};

const attacksText = (attacks: number) => `${attacks} ${attacks === 1 ? "attack" : "attacks"}`;

/** Marks this attack's weapon for one feature, one attack at a time. Marking another moves the mark. */
function WeaponMarkToggle({ attack, field, label }: { attack: Attack; field: "pactWeaponId" | "dedicatedWeaponId"; label: string }) {
  const { sheet } = usePcSheetAdapter();
  const { save, command, localIssues } = useBuildSave();
  const noun = label.startsWith("Hex ") ? label : label.toLowerCase();
  return (
    <>
      <label className={styles.chooseOption}>
        <input
          type="checkbox"
          checked={sheet.build[field] === attack.id}
          disabled={command.locked}
          onChange={event => {
            const id = event.target.checked ? attack.id : undefined;
            void save(build => {
              const next = { ...build, [field]: id };
              if (!id) delete next[field];
              return next;
            }, { describe: () => id ? `${attack.name} is your ${noun}.` : `${attack.name} is no longer your ${noun}.` });
          }}
        />
        <span>{label}</span>
      </label>
      {localIssues.map((entry, index) => <p key={index} role="alert">{entry.message}</p>)}
      <CommandNote command={command} />
    </>
  );
}

const pactWeaponName = (hexOnly: boolean) => hexOnly ? "Hex Warrior weapon" : "Pact weapon";

/** What a weapon or other attack rolls, then its feature's text, with its editor one press away. */
function AttackPreview({ attack, feature, onEdit, onOpenInFeatures }: AttackParts) {
  const { sheet, context } = usePcSheetAdapter();
  const close = useCloseSheetPreview();
  const edit = context.capabilities.editBuild ? onEdit : undefined;
  // A weapon put away shows no number, so it can lose a mark but not take it.
  const { pactWeapon, dedicatedWeapon } = sheet.calculated;
  const pactMarkable = pactWeapon && canBePactWeapon(attack) && (sheet.build.pactWeaponId === attack.id
    || (pactWeapon.hexOffered ? pactWeapon.hexOffered.includes(attack.id) : isPcAttackAtHand(attack, sheet.inventory.items)));
  const dedicatable = dedicatedWeapon && (sheet.build.dedicatedWeaponId === attack.id || dedicatedWeapon.offered.includes(attack.id));
  const facts = [
    ["Roll", rollText(attack)],
    ["Damage", damageText(attack.damageValues)],
    ["Range", attack.range],
    ["Mastery", attack.mastery],
    ["Properties", attack.properties?.join(", ")],
    ["Ammunition", attack.ammunition],
  ].filter(([, value]) => value);
  return (
    <article className={`${styles.featurePreview} ${styles.featurePreviewCard}`}>
      <header className={styles.featurePreviewHeader}><strong className={styles.featurePreviewName}>{attack.name}</strong></header>
      <dl className={styles.breakdown}>
        {facts.map(([label, value]) => <div key={label} className={styles.breakdownRow}><dt>{label}</dt><dd>{value}</dd></div>)}
      </dl>
      {attack.attackCard && <AttackReasons card={attack.attackCard} />}
      {attack.damageCard && <DamageReasons title={`Damage ${damageText(attack.damageValues)}`} card={attack.damageCard} />}
      {attack.notes && <p>{attack.notes}</p>}
      {edit && pactMarkable && <WeaponMarkToggle attack={attack} field="pactWeaponId" label={pactWeaponName(!!pactWeapon.hexOffered)} />}
      {edit && dedicatable && <WeaponMarkToggle attack={attack} field="dedicatedWeaponId" label="Dedicated weapon" />}
      {feature && <FeatureDetail feature={feature} />}
      {(edit || (feature && onOpenInFeatures)) && (
        <footer className={styles.featurePreviewFooter}>
          {feature && onOpenInFeatures && (
            <Button size="sm" variant="ghost" onClick={() => { close(); onOpenInFeatures(feature.id); }}>Open in Features</Button>
          )}
          {edit && <Button size="sm" variant="ghost" onClick={() => { close(); edit(); }}>Edit attack</Button>}
        </footer>
      )}
    </article>
  );
}

function AttackRow({ onCast, rowKey, reaction, ...parts }: AttackParts & { onCast: OnCast; rowKey: string; reaction?: ActionEntry }) {
  const { attack, feature } = parts;
  const { sheet, context, reactions, ...adapter } = usePcSheetAdapter();
  const inGrave = adapter.inGrave || !!reaction && reactions?.barred;
  const blocked = useReactionBlock(!!reaction);
  const roll = attack.roll;
  const spell = roll.kind === "spell"
    ? sheet.calculated.spells.find(entry => entry.sourceId === roll.sourceId && entry.id === roll.spellId)
    : undefined;
  const castable = spell && spell.level > 0 && roll.kind === "spell";
  // Hand-written words ("Reduce damage") are a description; as a chip they look like a button.
  const written = roll.kind === "manual" && !/\d/.test(roll.text) ? roll.text : undefined;
  const gm = useContext(GmReaderContext);
  const player = useContext(PlayerReaderContext);
  const armor = spell && sheet.calculated.untrainedArmor;
  const spent = !armor && (gm || player) && !!castable && !spell.binding && !inGrave && pcCastChoices(sheet, spell.sourceId, spell.id).length === 0;
  const spentId = useId();
  const { pactWeapon, dedicatedWeapon } = sheet.calculated;
  const meta = [
    pactWeapon?.attackId === attack.id ? pactWeapon.attacks ? attacksText(pactWeapon.attacks) : pactWeaponName(!!pactWeapon.hexOffered) : undefined,
    dedicatedWeapon?.attackId === attack.id ? "Dedicated weapon" : undefined,
    armor ? "Untrained armor prevents casting" : undefined,
    roll.kind === "attack" && pcArmorDisadvantage(sheet.calculated, roll.ability) ? "Disadvantage · armor" : undefined,
    written,
    attack.range,
    spell && spell.level > 0 ? `Level ${spell.level} spell` : undefined,
    attack.mastery ? `Mastery: ${attack.mastery}` : undefined,
    attack.properties?.join(", "),
    attack.ammunition,
    reaction && !spell && reactions?.use ? reactionPrice(sheet, reaction) : undefined,
  ].filter(Boolean).join(" · ");
  const hitOrDc = written === undefined ? rollText(attack) : undefined;
  const damage = damageText(attack.damageValues);
  return (
    <li className={styles.actionRow}>
      <div className={styles.actionMain}>
        <strong className={styles.actionName}>
          {spell ? <SpellActionName spell={spell}>{attack.name}</SpellActionName> : (
            <SheetPreview label={attack.name} closeLabel={`Close ${attack.name}`} preview={<AttackPreview {...parts} />}>
              {attack.name}
            </SheetPreview>
          )}
        </strong>
        {meta && <span className={styles.actionMeta}>{meta}</span>}
      </div>
      <div className={styles.actionSide}>
        {(hitOrDc || damage) && (
          <div className={styles.actionPills}>
            {hitOrDc && <span className={styles.actionHitPill}>
              <ReasonValue name={attack.name} what="To hit" card={attack.attackCard && <AttackReasons card={attack.attackCard} />}>{hitOrDc}</ReasonValue>
            </span>}
            {damage && <span className={styles.actionDmgPill}>
              <ReasonValue name={attack.name} what="Damage" card={attack.damageCard && <DamageReasons title={`Damage ${damageText(attack.damageValues)}`} card={attack.damageCard} />}>{damage}</ReasonValue>
            </span>}
          </div>
        )}
        {feature && !spell?.binding && <FeaturePools feature={feature} rowKey={rowKey} />}
        {castable && !armor && (spent ? <NoSlots id={spentId} level={spell.level} />
          : player ? <SlotNote spell={spell} /> : <SpellSlotState spell={spell} name={attack.name} />)}
        {castable && !inGrave && (
          <Button
            size="sm"
            disabled={!!armor || !!blocked || spent || !canRun(context, "cast")}
            aria-description={armor?.reason ?? blocked}
            className={spent && !player ? "visually-hidden" : undefined}
            aria-describedby={spent ? spentId : undefined}
            aria-label={`Cast ${attack.name}`}
            aria-haspopup="dialog"
            onClick={event => onCast({ sourceId: roll.sourceId, spellId: roll.spellId, key: rowKey }, event.currentTarget)}
          >
            Cast
          </Button>
        )}
        {reaction && !spell && <UseReaction entry={reaction} />}
        {spell && <UseInEncounter pick={{ kind: "spell", sourceId: spell.sourceId, entryId: spell.id }} />}
      </div>
      {hitCallLines(attack).map(({ key, text }) => <span key={key} className={`${styles.actionMeta} ${styles.actionNotes}`}>{text}</span>)}
      {attack.notes && <span className={`${styles.actionMeta} ${styles.actionNotes}`}>{attack.notes}</span>}
    </li>
  );
}

/** A spell shown for its timing. Its slots are counted once, in Limited uses; a free cast is worth seeing beside Cast. */
function SpellRow({ spell, rowKey, reaction, onCast }: { spell: PcSpellView; rowKey: string; reaction: boolean; onCast: OnCast }) {
  const { sheet, context, reactions, ...adapter } = usePcSheetAdapter();
  const inGrave = adapter.inGrave || reaction && reactions?.barred;
  const blocked = useReactionBlock(reaction);
  const gm = useContext(GmReaderContext);
  const player = useContext(PlayerReaderContext);
  const short = gm || player;
  const meta = [
    // The GM reader and the player board write the study's short forms: "L1 · 30 ft.".
    spell.level > 0 ? short ? `L${spell.level}` : `Level ${spell.level}` : "Cantrip",
    short ? spell.details?.range?.replace(/(\d)[ -](?:feet|foot)\b/i, "$1 ft.") : spell.details?.range,
    spell.details?.concentration && !castTermsOf(spell)?.brief ? "Concentration" : undefined,
    !spell.level && sheet.calculated.untrainedArmor ? "Untrained armor prevents casting" : undefined,
  ].filter(Boolean).join(" · ");
  const pool = sheet.calculated.pools.find(entry => entry.id === castPoolId(spell));
  const payable = spell.level > 0 && pcCastChoices(sheet, spell.sourceId, spell.id).length > 0;
  // Only a slot cost reads "No slots"; a bound grant says what it lacks.
  const spent = short && !sheet.calculated.untrainedArmor && !payable && !spell.binding;
  const spentId = useId();
  return (
    <li className={styles.actionRow}>
      <div className={styles.actionMain}>
        <span className={styles.actionName}><SpellActionName spell={spell}>{spell.name}</SpellActionName></span>
        <span className={styles.actionMeta}>{meta}</span>
      </div>
      {spell.level === 0 && !inGrave && <UseInEncounter pick={{ kind: "spell", sourceId: spell.sourceId, entryId: spell.id }} />}
      {spell.level > 0 && !inGrave && (
        <div className={styles.actionSide}>
          {pool && pool.current > 0 && payable && <span className={`${styles.actionMeta} ${gm ? styles.freeUses : ""}`}>
            {spell.binding?.kind === "resource" ? `${pool.label} × ${spell.binding.amount} · ${pool.unlimited ? UNLIMITED_USES.toLowerCase() : `${pool.current} left`}`
              : `${pool.unlimited ? UNLIMITED_USES : pool.current} ${spell.binding?.kind === "pactSlot" ? "left" : "free"}`}
          </span>}
          {spent ? <NoSlots id={spentId} level={spell.level} />
            : !payable && <span className={styles.muted}>{castUnavailable(sheet, spell)}</span>}
          <Button
            size="sm"
            disabled={!!blocked || !payable || !canRun(context, "cast")}
            aria-description={blocked}
            className={spent && !player ? "visually-hidden" : undefined}
            aria-describedby={spent ? spentId : undefined}
            aria-label={`Cast ${spell.name}`}
            aria-haspopup="dialog"
            onClick={event => onCast({ sourceId: spell.sourceId, spellId: spell.id, key: rowKey }, event.currentTarget)}
          >
            Cast
          </Button>
          <UseInEncounter pick={{ kind: "spell", sourceId: spell.sourceId, entryId: spell.id }} />
        </div>
      )}
    </li>
  );
}

/**
 * Which action row (by entry key) counts each shared pool, when the list draws one counter per pool (the GM reader):
 * the first drawn row, in the order the list draws them. Spell-bound attacks draw none.
 */
export function renderedPoolOwners(sheet: PcSheet, entries: ActionEntry[]): Map<PcPoolId, string> {
  const owners = new Map<PcPoolId, string>();
  for (const { timing } of TIMINGS) {
    for (const entry of entries) {
      if (entry.timing !== timing || entry.kind === "spell" || !entry.feature) continue;
      if (entry.kind === "attack" && entry.attack.roll.kind === "spell") {
        const roll = entry.attack.roll;
        if (sheet.calculated.spells.find(spell => spell.sourceId === roll.sourceId && spell.id === roll.spellId)?.binding) continue;
      }
      for (const id of entry.feature.poolIds ?? []) if (!owners.has(id)) owners.set(id, entry.key);
    }
  }
  return owners;
}

const PoolOwnersContext = createContext<ReadonlyMap<PcPoolId, string> | undefined>(undefined);

/** A feature's uses, counted on its action row. */
function FeaturePools({ feature, rowKey }: { feature: PcFeature; rowKey: string }) {
  const { sheet } = usePcSheetAdapter();
  const owners = useContext(PoolOwnersContext);
  return (feature.poolIds ?? [])
    .filter(id => !owners || owners.get(id) === rowKey)
    .flatMap(id => sheet.calculated.pools.filter(pool => pool.id === id))
    .map(pool => <Fragment key={pool.id}><PipCounter label={pool.label} hideLabel {...poolCounter(pool.id)} /><ConvertSlots pool={pool} /><PoolActions poolId={pool.id} /></Fragment>);
}

function FeatureActionRow({ feature, rowKey, reaction, onOpenInFeatures }: { feature: PcFeature; rowKey: string; reaction?: ActionEntry; onOpenInFeatures?: (id: PcFeatureId) => void }) {
  const { sheet, reactions, inGrave, useInEncounter: launch } = usePcSheetAdapter();
  const price = reaction && reactions?.use && !inGrave ? reactionPrice(sheet, reaction) : undefined;
  const label = feature.actionLabel !== feature.timing ? feature.actionLabel : undefined;
  return (
    <li className={styles.actionRow}>
      <div className={styles.actionMain}>
        <span className={styles.actionName}>
          <SheetPreview
            label={feature.name}
            closeLabel={`Close ${feature.name}`}
            preview={<FeaturePreview feature={feature} onOpenInFeatures={onOpenInFeatures} />}
          >
            {feature.name}
          </SheetPreview>
        </span>
        {(label || price) && <span className={styles.actionMeta}>{[label, price].filter(Boolean).join(" · ")}</span>}
      </div>
      {((feature.poolIds ?? []).length > 0 || reaction || launch) && <div className={styles.actionSide}>
        <FeaturePools feature={feature} rowKey={rowKey} />
        {reaction && <UseReaction entry={reaction} />}
        <UseFeatureInEncounter feature={feature} />
      </div>}
    </li>
  );
}

const spellHint = (spell: PcSpellView) => spell.level > 0 ? `level ${spell.level} spell` : "cantrip";

/** Picks which attacks, spells and timed features Actions shows. */
export function ChooseActions({ entries }: { entries: ActionEntry[] }) {
  return (
    <PlayChooser
      noun="actions"
      note="Prepared spells can join your actions here."
      empty="No attacks, spells or timed features yet."
      groups={TIMINGS.map(({ timing, label }) => ({
        label,
        entries: entries.filter(entry => entry.timing === timing).map(entry => ({
          key: entry.key, label: entry.label, suggested: entry.suggested, shown: entry.shown,
          hint: entry.kind === "spell" ? spellHint(entry.spell) : entry.kind === "feature" ? "feature" : "attack",
        })),
      }))}
      apply={(build, shown) => withModuleChoices(build, "actions", entries, shown)}
    />
  );
}

type ActionListProps = {
  /** The rows to draw; the caller has already applied the player's choices. */
  entries: ActionEntry[];
  onOpenInFeatures?: (featureId: PcFeatureId) => void;
  /** One counter per shared pool: the owning row draws it, other rows leave it out. */
  poolOwners?: ReadonlyMap<PcPoolId, string>;
  /** A reader that can show hidden reactions keeps their heading, also when every one of them is hidden. */
  reactions?: { ref: Ref<HTMLDivElement>; toggle: ReactNode };
};

/** Attacks, spells and timed features grouped by timing (surfaces U4 item 3). */
export function ActionList({ entries, onOpenInFeatures, poolOwners, reactions: look }: ActionListProps) {
  const { sheet, reactions } = usePcSheetAdapter();
  const blocked = useReactionBlock();
  const [casting, setCasting] = useState<(CastTarget & { anchor: HTMLElement }) | null>(null);
  const [editing, setEditing] = useState<PcAttack | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  // Pressing the same Cast button again closes its popup.
  const onCast: OnCast = (target, anchor) => setCasting(current => (current?.anchor === anchor ? null : { ...target, anchor }));

  const row = (entry: ActionEntry) => {
    const reaction = reactions && isNamedReaction(entry) ? entry : undefined;
    switch (entry.kind) {
      case "attack": {
        const own = sheet.build.attacks.find(attack => attack.id === entry.attack.id);
        return (
          <AttackRow
            key={entry.key}
            rowKey={entry.key}
            attack={entry.attack}
            feature={entry.feature}
            onOpenInFeatures={onOpenInFeatures}
            reaction={reaction}
            onCast={onCast}
            onEdit={own && (() => setEditing(own))}
          />
        );
      }
      case "spell":
        return <SpellRow key={entry.key} rowKey={entry.key} reaction={!!reaction} spell={entry.spell} onCast={onCast} />;
      case "feature":
        return <FeatureActionRow key={entry.key} rowKey={entry.key} reaction={reaction} feature={entry.feature} onOpenInFeatures={onOpenInFeatures} />;
    }
  };

  return (
    <PoolOwnersContext.Provider value={poolOwners}>
    <div ref={listRef} tabIndex={-1} className={styles.actionGroups}>
      <PaladinActions />
      {entries.length === 0 && <p className={styles.muted}>No actions shown.</p>}
      {TIMINGS.map(({ timing, label }) => {
        const group = entries.filter(entry => entry.timing === timing);
        const kept = timing === "reaction" ? look : undefined;
        const mark = timing === "reaction" ? reactions?.mark : undefined;
        if (group.length === 0 && !kept && !mark) return null;
        const attacks = timing === "action" && sheet.calculated.attacksPerAction > 1 ? attacksText(sheet.calculated.attacksPerAction) : undefined;
        return (
          <div key={timing} className={styles.actionGroup} data-timing={timing} data-attacks={attacks && ""}
            {...kept && { ref: kept.ref, tabIndex: -1, role: "group", "aria-label": "Reaction actions" }}>
            <h4 className={styles.timingHeading}>{label}{attacks && <> <span className={styles.attackCount}>{attacks}</span></>}{mark && <span className={styles.reactionMark}>{mark}</span>}{kept?.toggle}</h4>
            {timing === "reaction" && blocked && group.length > 0 && <p role="status" className={styles.muted}>{blocked}</p>}
            {group.length > 0 && <ul className={styles.actionList}>{group.map(row)}</ul>}
          </div>
        );
      })}
      {casting && (
        <CastPopover
          key={casting.key}
          anchor={casting.anchor}
          sourceId={casting.sourceId}
          spellId={casting.spellId}
          entryKey={casting.key}
          onClose={() => setCasting(null)}
        />
      )}
      <Dialog isOpen={editing !== null} title={editing ? `Edit ${editing.name}` : "Edit attack"} onClose={() => setEditing(null)} returnFocusRef={listRef}>
        {editing && <AttackForm attack={editing} onDone={() => setEditing(null)} />}
      </Dialog>
    </div>
    </PoolOwnersContext.Provider>
  );
}
