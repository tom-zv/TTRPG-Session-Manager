import { createContext, useContext, useRef, useState } from "react";
import type { PcAttack, PcFeature, PcFeatureId, PcPoolId, PcSheet, PcSpellId, PcSpellSourceId, PcSpellView, PcTiming } from "shared/DTO/pcSheets/types.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { AttackForm } from "../features/AttackForm.js";
import { PipCounter } from "../ui/PipCounter.js";
import { SheetPreview, useCloseSheetPreview } from "./SheetPreview.js";
import { canRun, usePcSheetAdapter } from "../adapter.js";
import { formatModifier } from "./AbilitiesAndSkills.js";
import { CastPopover, castPoolId, castUnavailable, pcCastChoices } from "./CastPopover.js";
import { FeatureDetail, FeaturePreview } from "./FeaturePreview.js";
import { PlayChooser } from "./PlayChooser.js";
import { withModuleChoices, type ActionEntry, type Attack } from "./playEntries.js";
import { poolCounter } from "./ResourceCounter.js";
import { SpellActionName } from "./SpellActionPreview.js";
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
      return formatModifier(rollValue);
    case "save":
      // `roll.ability` sets the DC; naming it here would read as the ability the target saves with.
      return `DC ${rollValue}`;
    case "spell":
      return roll.roll === "attack" ? formatModifier(rollValue) : `DC ${rollValue}`;
    case "manual":
      return String(rollValue);
  }
}

function damageText(attack: Attack): string {
  return attack.damageValues
    .map(damage => `${damage.expression} ${damage.type}${damage.beams && damage.beams > 1 ? ` × ${damage.beams}` : ""}`)
    .join(" + ");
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
            <span>{choice.label}</span>{pool && <> <span className={styles.slotCount}>{pool.current} / {pool.capacity}</span></>}
          </li>
        );
      })}
    </ul>
  );
}

type CastTarget = { sourceId: PcSpellSourceId; spellId: PcSpellId };

type OnCast = (target: CastTarget, trigger: HTMLButtonElement) => void;

type AttackParts = {
  attack: Attack;
  /** The feature this attack belongs to. */
  feature?: PcFeature;
  onEdit: () => void;
  onOpenInFeatures?: (id: PcFeatureId) => void;
};

/** What a weapon or other attack rolls, then its feature's text, with its editor one press away. */
function AttackPreview({ attack, feature, onEdit, onOpenInFeatures }: AttackParts) {
  const { context } = usePcSheetAdapter();
  const close = useCloseSheetPreview();
  const facts = [
    ["Roll", rollText(attack)],
    ["Damage", damageText(attack)],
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
      {attack.notes && <p>{attack.notes}</p>}
      {feature && <FeatureDetail feature={feature} />}
      {(context.capabilities.editBuild || (feature && onOpenInFeatures)) && (
        <footer className={styles.featurePreviewFooter}>
          {feature && onOpenInFeatures && (
            <Button size="sm" variant="ghost" onClick={() => { close(); onOpenInFeatures(feature.id); }}>Open in Features</Button>
          )}
          {context.capabilities.editBuild && <Button size="sm" variant="ghost" onClick={() => { close(); onEdit(); }}>Edit attack</Button>}
        </footer>
      )}
    </article>
  );
}

function AttackRow({ onCast, rowKey, ...parts }: AttackParts & { onCast: OnCast; rowKey: string }) {
  const { attack, feature } = parts;
  const { sheet, context, inGrave } = usePcSheetAdapter();
  const roll = attack.roll;
  const spell = roll.kind === "spell"
    ? sheet.calculated.spells.find(entry => entry.sourceId === roll.sourceId && entry.id === roll.spellId)
    : undefined;
  const castable = spell && spell.level > 0 && roll.kind === "spell";
  // Hand-written words ("Reduce damage") are a description; as a chip they look like a button.
  const written = roll.kind === "manual" && !/\d/.test(roll.text) ? roll.text : undefined;
  const meta = [
    written,
    attack.range,
    spell && spell.level > 0 ? `Level ${spell.level} spell` : undefined,
    attack.mastery ? `Mastery: ${attack.mastery}` : undefined,
    attack.properties?.join(", "),
    attack.ammunition,
  ].filter(Boolean).join(" · ");
  const hitOrDc = written === undefined ? rollText(attack) : undefined;
  const damage = damageText(attack);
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
            {hitOrDc && <span className={styles.actionHitPill}>{hitOrDc}</span>}
            {damage && <span className={styles.actionDmgPill}>{damage}</span>}
          </div>
        )}
        {feature && !spell?.binding && <FeaturePools feature={feature} rowKey={rowKey} />}
        {castable && <SpellSlotState spell={spell} name={attack.name} />}
        {castable && !inGrave && (
          <Button
            size="sm"
            disabled={!canRun(context, "cast")}
            aria-label={`Cast ${attack.name}`}
            aria-haspopup="dialog"
            onClick={event => onCast({ sourceId: roll.sourceId, spellId: roll.spellId }, event.currentTarget)}
          >
            Cast
          </Button>
        )}
      </div>
      {attack.notes && <span className={`${styles.actionMeta} ${styles.actionNotes}`}>{attack.notes}</span>}
    </li>
  );
}

/** A spell shown for its timing. Its slots are counted once, in Limited uses; a free cast is worth seeing beside Cast. */
function SpellRow({ spell, onCast }: { spell: PcSpellView; onCast: OnCast }) {
  const { sheet, context, inGrave } = usePcSheetAdapter();
  const meta = [
    spell.level > 0 ? `Level ${spell.level}` : "Cantrip",
    spell.details?.range,
    spell.details?.concentration ? "Concentration" : undefined,
  ].filter(Boolean).join(" · ");
  const pool = sheet.calculated.pools.find(entry => entry.id === castPoolId(spell));
  const payable = spell.level > 0 && pcCastChoices(sheet, spell.sourceId, spell.id).length > 0;
  return (
    <li className={styles.actionRow}>
      <div className={styles.actionMain}>
        <span className={styles.actionName}><SpellActionName spell={spell}>{spell.name}</SpellActionName></span>
        <span className={styles.actionMeta}>{meta}</span>
      </div>
      {spell.level > 0 && !inGrave && (
        <div className={styles.actionSide}>
          {pool && pool.current > 0 && payable && <span className={styles.actionMeta}>
            {spell.binding?.kind === "resource" ? `${pool.label} × ${spell.binding.amount} · ${pool.current} left` : `${pool.current} free`}
          </span>}
          {!payable && <span className={styles.muted}>{castUnavailable(sheet, spell)}</span>}
          <Button
            size="sm"
            disabled={!payable || !canRun(context, "cast")}
            aria-label={`Cast ${spell.name}`}
            aria-haspopup="dialog"
            onClick={event => onCast({ sourceId: spell.sourceId, spellId: spell.id }, event.currentTarget)}
          >
            Cast
          </Button>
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
    .map(pool => <PipCounter key={pool.id} label={pool.label} hideLabel {...poolCounter(pool.id)} />);
}

function FeatureActionRow({ feature, rowKey, onOpenInFeatures }: { feature: PcFeature; rowKey: string; onOpenInFeatures?: (id: PcFeatureId) => void }) {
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
        {feature.actionLabel && feature.actionLabel !== feature.timing && <span className={styles.actionMeta}>{feature.actionLabel}</span>}
      </div>
      {(feature.poolIds ?? []).length > 0 && <div className={styles.actionSide}><FeaturePools feature={feature} rowKey={rowKey} /></div>}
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
};

/** Attacks, spells and timed features grouped by timing (surfaces U4 item 3). */
export function ActionList({ entries, onOpenInFeatures, poolOwners }: ActionListProps) {
  const { sheet } = usePcSheetAdapter();
  const [casting, setCasting] = useState<(CastTarget & { anchor: HTMLElement }) | null>(null);
  const [editing, setEditing] = useState<PcAttack | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  // Pressing the same Cast button again closes its popup.
  const onCast: OnCast = (target, anchor) => setCasting(current => (current?.anchor === anchor ? null : { ...target, anchor }));

  const row = (entry: ActionEntry) => {
    switch (entry.kind) {
      case "attack":
        return (
          <AttackRow
            key={entry.key}
            rowKey={entry.key}
            attack={entry.attack}
            feature={entry.feature}
            onOpenInFeatures={onOpenInFeatures}
            onCast={onCast}
            onEdit={() => setEditing(sheet.build.attacks.find(attack => attack.id === entry.attack.id) ?? null)}
          />
        );
      case "spell":
        return <SpellRow key={entry.key} spell={entry.spell} onCast={onCast} />;
      case "feature":
        return <FeatureActionRow key={entry.key} rowKey={entry.key} feature={entry.feature} onOpenInFeatures={onOpenInFeatures} />;
    }
  };

  return (
    <PoolOwnersContext.Provider value={poolOwners}>
    <div ref={listRef} tabIndex={-1} className={styles.actionGroups}>
      {entries.length === 0 && <p className={styles.muted}>No actions shown.</p>}
      {TIMINGS.map(({ timing, label }) => {
        const group = entries.filter(entry => entry.timing === timing);
        if (group.length === 0) return null;
        return (
          <div key={timing} className={styles.actionGroup} data-timing={timing}>
            <h4 className={styles.timingHeading}>{label}</h4>
            <ul className={styles.actionList}>{group.map(row)}</ul>
          </div>
        );
      })}
      {casting && (
        <CastPopover
          key={`${casting.sourceId}:${casting.spellId}`}
          anchor={casting.anchor}
          sourceId={casting.sourceId}
          spellId={casting.spellId}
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
