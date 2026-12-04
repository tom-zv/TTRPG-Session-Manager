import { useRef, useState } from "react";
import type { PcCalculatedSheet, PcFeatureGrant, PcGrantId, PcSpellGrantId, PcSpellSourceId, PcTiming } from "shared/DTO/pcSheets/types.js";
import { Button } from "src/components/Button/Button.js";
import { ReferencePreview } from "../../RichText/ReferencePreview.js";
import { canRun, usePcSheetAdapter } from "../adapter.js";
import { formatModifier, ABILITY_NAMES } from "./AbilitiesAndSkills.js";
import { CastPoolDialog } from "./CastPoolDialog.js";
import { GrantPreview } from "./GrantPreview.js";
import { poolCounter, ResourceCounter } from "./ResourceCounter.js";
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
  const value = [rollText(attack), damageText(attack)].filter(Boolean).join(" · ");
  return (
    <li className={styles.actionRow}>
      <div className={styles.actionMain}>
        <strong className={styles.actionName}>{attack.name}</strong>
        {meta && <span className={styles.muted}>{meta}</span>}
        {attack.notes && <span className={styles.muted}>{attack.notes}</span>}
      </div>
      <div className={styles.actionSide}>
        <span className={styles.actionValue}>{value}</span>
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
          <ReferencePreview
            label={grant.name}
            closeLabel={`Close ${grant.name}`}
            prefetch={() => {}}
            preview={<GrantPreview grant={grant} onOpenInFeatures={onOpenInFeatures} />}
          >
            {grant.name}
          </ReferencePreview>
        </span>
        {grant.actionLabel && grant.actionLabel !== grant.timing && <span className={styles.muted}>{grant.actionLabel}</span>}
      </div>
      {pools.length > 0 && (
        <div className={styles.actionSide}>
          {pools.map(pool => <ResourceCounter key={pool.id} label={pool.label} hideLabel {...poolCounter(pool.id)} />)}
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
          <div key={timing} className={styles.actionGroup}>
            <h4 className={styles.subheading}>{label}</h4>
            <ul className={styles.plainList}>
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
