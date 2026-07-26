import { useRef, useState } from "react";
import type { PcCalculatedSheet, PcFeatureGrant, PcGrantId, PcSpellGrantId, PcSpellSourceId, PcSpellView, PcTiming } from "shared/DTO/pcSheets/types.js";
import { Button } from "src/components/Button/Button.js";
import { PipCounter } from "../ui/PipCounter.js";
import { SheetPreview } from "./SheetPreview.js";
import { canRun, usePcSheetAdapter } from "../adapter.js";
import { formatModifier, ABILITY_NAMES } from "./AbilitiesAndSkills.js";
import { CastPoolDialog, pcCastChoices } from "./CastPoolDialog.js";
import { GrantPreview } from "./GrantPreview.js";
import { poolCounter } from "./ResourceCounter.js";
import { SpellActionName } from "./SpellActionPreview.js";
import styles from "./PlayTab.module.css";

const TIMINGS: { timing: PcTiming; label: string }[] = [
  { timing: "action", label: "Action" },
  { timing: "bonus action", label: "Bonus Action" },
  { timing: "reaction", label: "Reaction" },
  { timing: "other", label: "Other" },
];

type Attack = PcCalculatedSheet["attacks"][number];

function rollText(attack: Attack): string | undefined {
  const { roll, rollValue } = attack;
  if (rollValue === undefined) return undefined;
  if (typeof rollValue === "string") return rollValue;
  switch (roll.kind) {
    case "attack":
      return formatModifier(rollValue);
    case "save":
      return `DC ${rollValue} ${ABILITY_NAMES[roll.ability]}`;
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
 * slot cost shows its counter inline). The player still picks the payment in the cast dialog.
 */
function SpellSlotState({ spell, name }: { spell: PcSpellView; name: string }) {
  const { sheet } = usePcSheetAdapter();
  const choices = pcCastChoices(sheet, spell.sourceId, spell.id);
  if (choices.length === 0) return <span className={styles.muted}>No slot left</span>;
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

type CastTarget = { sourceId: PcSpellSourceId; spellId: PcSpellGrantId };

function AttackRow({ attack, onCast }: { attack: Attack; onCast: (target: CastTarget, trigger: HTMLButtonElement) => void }) {
  const { sheet, context } = usePcSheetAdapter();
  const roll = attack.roll;
  const spell = roll.kind === "spell"
    ? sheet.calculated.spells.find(entry => entry.sourceId === roll.sourceId && entry.id === roll.spellId)
    : undefined;
  const castable = spell && spell.level > 0 && roll.kind === "spell";
  const meta = [
    attack.range,
    spell && spell.level > 0 ? `Level ${spell.level} spell` : undefined,
    attack.mastery ? `Mastery: ${attack.mastery}` : undefined,
    attack.properties?.join(", "),
    attack.ammunition,
  ].filter(Boolean).join(" · ");
  const hitOrDc = rollText(attack);
  const damage = damageText(attack);
  return (
    <li className={styles.actionRow}>
      <div className={styles.actionMain}>
        <strong className={styles.actionName}>
          {spell ? <SpellActionName spell={spell}>{attack.name}</SpellActionName> : attack.name}
        </strong>
        {meta && <span className={styles.actionMeta}>{meta}</span>}
        {attack.notes && <span className={styles.actionMeta}>{attack.notes}</span>}
      </div>
      <div className={styles.actionSide}>
        {(hitOrDc || damage) && (
          <div className={styles.actionPills}>
            {hitOrDc && <span className={styles.actionHitPill}>{hitOrDc}</span>}
            {damage && <span className={styles.actionDmgPill}>{damage}</span>}
          </div>
        )}
        {castable && <SpellSlotState spell={spell} name={attack.name} />}
        {castable && (
          <Button
            size="sm"
            disabled={!canRun(context, "cast")}
            aria-label={`Cast ${attack.name}`}
            onClick={event => onCast({ sourceId: roll.sourceId, spellId: roll.spellId }, event.currentTarget)}
          >
            Cast
          </Button>
        )}
      </div>
    </li>
  );
}

function FeatureActionRow({ grant, onOpenInFeatures }: { grant: PcFeatureGrant; onOpenInFeatures?: (id: PcGrantId) => void }) {
  const { sheet } = usePcSheetAdapter();
  const pools = (grant.poolIds ?? []).flatMap(id => sheet.calculated.pools.filter(pool => pool.id === id));
  return (
    <li className={styles.actionRow}>
      <div className={styles.actionMain}>
        <span className={styles.actionName}>
          <SheetPreview
            label={grant.name}
            closeLabel={`Close ${grant.name}`}
            preview={<GrantPreview grant={grant} onOpenInFeatures={onOpenInFeatures} />}
          >
            {grant.name}
          </SheetPreview>
        </span>
        {grant.actionLabel && grant.actionLabel !== grant.timing && <span className={styles.actionMeta}>{grant.actionLabel}</span>}
      </div>
      {pools.length > 0 && (
        <div className={styles.actionSide}>
          {pools.map(pool => <PipCounter key={pool.id} label={pool.label} hideLabel {...poolCounter(pool.id)} />)}
        </div>
      )}
    </li>
  );
}

type ActionListProps = {
  /** Grants whose timing places them among actions (structured and legacy). */
  grants: PcFeatureGrant[];
  onOpenInFeatures?: (grantId: PcGrantId) => void;
};

/** Attacks, castable spells and timed features grouped by timing (surfaces U4 item 3). */
export function ActionList({ grants, onOpenInFeatures }: ActionListProps) {
  const { sheet } = usePcSheetAdapter();
  const [casting, setCasting] = useState<CastTarget | null>(null);
  const castTrigger = useRef<HTMLButtonElement | null>(null);
  const attacks = sheet.calculated.attacks;
  const timed = grants.filter(grant => grant.timing);

  if (attacks.length === 0 && timed.length === 0) return <p className={styles.muted}>No actions recorded.</p>;

  return (
    <>
      {TIMINGS.map(({ timing, label }) => {
        const groupAttacks = attacks.filter(attack => attack.timing === timing);
        const groupGrants = timed.filter(grant => grant.timing === timing);
        if (groupAttacks.length === 0 && groupGrants.length === 0) return null;
        return (
          <div key={timing} className={styles.actionGroup} data-timing={timing}>
            <h4 className={styles.timingHeading}>{label}</h4>
            <ul className={styles.actionList}>
              {groupAttacks.map(attack => (
                <AttackRow
                  key={attack.id}
                  attack={attack}
                  onCast={(target, trigger) => {
                    castTrigger.current = trigger;
                    setCasting(target);
                  }}
                />
              ))}
              {groupGrants.map(grant => <FeatureActionRow key={grant.id} grant={grant} onOpenInFeatures={onOpenInFeatures} />)}
            </ul>
          </div>
        );
      })}
      {casting && (
        <CastPoolDialog
          open
          sourceId={casting.sourceId}
          spellId={casting.spellId}
          returnFocusRef={castTrigger}
          onClose={() => setCasting(null)}
        />
      )}
    </>
  );
}
