import { FiSearch } from "react-icons/fi";
import { useContext, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { MdChevronRight, MdExpandMore } from "react-icons/md";
import type { PcSheet, PcSheetCommand, PcSpellSource, PcSpellView } from "shared/DTO/pcSheets/types.js";
import { pcRitualAvailable } from "shared/domain/encounters/dnd5e/pcResources.js";
import { isCaster } from "shared/domain/encounters/dnd5e/pcAcquire/casting.js";
import { pcCastingRows } from "shared/domain/encounters/dnd5e/pcClassPreparations.js";
import { castTermsOf, listedCastingTime } from "shared/domain/encounters/dnd5e/pcCastingTime.js";
import { entrySpell } from "shared/domain/encounters/dnd5e/pcPlayEntries.js";
import { sourceDc } from "shared/domain/encounters/dnd5e/pcDc.js";
import { pcIsSaveDcSource } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { paladinPreparation } from "shared/domain/encounters/dnd5e/pcPaladin/choices.js";
import { PaladinPreparationLink } from "../play/paladin/Choices.js";
import { Button } from "src/components/Button/Button.js";
import { CauldronButton } from "./BubblingCauldron.js";
import { isToolCantrip } from "shared/domain/encounters/dnd5e/artificer/rules.js";
import { ArtificerButton } from "../artificer/Workshop.js";
import { SpellCard } from "../../spells/SpellCard.js";
import { canRun, usePcSheetAdapter } from "../adapter.js";
import { useSpellChanges } from "../build/classSpells.js";
import { usePcCatalogAdapter } from "../catalogAdapter.js";
import { CommandNote } from "../CommandNote.js";
import { usePcSheetFrameState } from "../PcSheetFrame.js";
import { attackText } from "../../ArmorCard/HitCard.js";
import { ArmorTrainingNotice } from "../ArmorTraining.js";
import { CastPopover, castUnavailable, pcCastChoices } from "../play/CastPopover.js";
import { GmSlotBand, poolRecoveryLabel } from "../play/PlayTab.js";
import { poolCounter } from "../play/ResourceCounter.js";
import { useNamedReaction, useReactionBlock } from "../play/ReactionUse.js";
import { SheetSpellText, SpellActionName, useCatalogCastingTime } from "../play/SpellActionPreview.js";
import { MicroBadge } from "../ui/MicroBadge.js";
import { PipCounter } from "../ui/PipCounter.js";
import { GmReaderContext, PlayerReaderContext } from "../ui/gmReader.js";
import { PlayerSlotRecovery, PlayerSlots } from "../ui/PlayerSlots.js";
import { InnervateSummary, ReceivedInnervate } from "../druid/Innervate.js";
import { itemSpellGroups, ItemSpellList } from "../gear/ItemSpells.js";
import { useCommand } from "../useCommand.js";
import type { PcSheetLayout } from "../usePcSheetLayout.js";
import { wizardClass } from "shared/domain/encounters/dnd5e/pcWizard/features.js";
import { wizardState } from "shared/domain/encounters/dnd5e/pcWizard/state.js";
import { MageFeats } from "../warcraft/MageFeats.js";
import { SpellRecall } from "../play/SpellRecall.js";
import { WizardDialog, WizardTools } from "../wizard/WizardTools.js";
import { QuickAddSpell } from "./QuickAddSpell.js";
import { SpellListEditor } from "./SpellListEditor.js";
import { castPoolId } from "shared/domain/encounters/dnd5e/pcCastCandidates.js";
import { UseInEncounter } from "../ui/UseInEncounter.js";
import rows from "../ui/playerRows.module.css";
import styles from "./SpellsTab.module.css";

/** "status" splits ready vs Spellbook/Unprepared; "level" groups by collapsible spell levels. */
export type SpellViewMode = "status" | "level";
/** Ordering within status groups: by spell level (A–Z within) or strictly A–Z. */
export type SpellSortMode = "level" | "name";

export type SpellsTabProps = {
  layout: PcSheetLayout;
  /** Scrolls to this spell's row and opens its preview popover; the key is `<sourceId>:<spellId>`. */
  focus?: { spellKey: string };
};

const spellKey = (spell: Pick<PcSpellView, "sourceId" | "id">) => `${spell.sourceId}:${spell.id}`;

const matchesSearch = (spell: PcSpellView, needle: string) => !needle || spell.name.toLowerCase().includes(needle);

const compareSpells = (sort: SpellSortMode) => (a: PcSpellView, b: PcSpellView) => {
  if (sort === "level" && a.level !== b.level) return a.level - b.level;
  return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
};

const levelHeading = (level: number) => (level === 0 ? "Cantrips" : `Level ${level}`);

/** The GM reader's line under a name: "L1 · Reaction · Self", or "Action · 90 ft." for a cantrip. */
function timingLine(spell: PcSpellView, castingTime: string | undefined, withRange = true) {
  const time = castingTime?.split(",")[0].trim().replace(/^1\s+/, "");
  const range = spell.details?.range?.replace(/(\d)[ -](?:feet|foot)\b/i, "$1 ft.");
  const line = [spell.level > 0 ? `L${spell.level}` : undefined, time && time[0].toUpperCase() + time.slice(1), withRange && range].filter(Boolean).join(" · ");
  return line || "Cantrip";
}

/** A short marker; the full word stays in the accessible text and the tooltip. */
function SpellMarker({ short, full, tone }: { short: string; full: string; tone?: "accent" | "info" | "success" }) {
  return (
    <span title={full}>
      <MicroBadge tone={tone}><span aria-hidden="true">{short}</span><span className="visually-hidden">{full}</span></MicroBadge>
    </span>
  );
}

/** Fallback preview when rendered without `CatalogSpellPreviews`: queries the catalog seam, else shows sheet text. */
function SpellDetailFallback({ spell }: { spell: PcSpellView }) {
  const catalog = usePcCatalogAdapter();
  const search = catalog?.useSpellSearch({ q: spell.name, limit: 10 }, { enabled: !!catalog });
  const match = search?.data?.find(entry => entry.name.toLowerCase() === spell.name.toLowerCase() && (!spell.source || entry.source === spell.source));
  const detail = catalog?.useSpellDetail(match?.id ?? null);
  if (match) return <SpellCard summary={match} spell={detail?.data} error={detail?.status === "error" ? detail.error ?? "Could not load the spell." : undefined} variant="compact" />;
  return <SheetSpellText spell={spell} />;
}

/**
 * Quiet circular dot toggle (filled = prepared, hollow ring = unprepared) backed by a real
 * checkbox for native keyboard and assistive-tech semantics without repeating "Prep" on every row.
 */
function PrepareToggle({ spell, full, limitId, limitText }: {
  spell: PcSpellView; full: boolean; limitId?: string; limitText: string;
}) {
  const { sheet, context } = usePcSheetAdapter();
  const command = useCommand();
  const [wizardExchange, setExchange] = useState(false);
  if (!spell.canPrepare || !canRun(context, "setPrepared")) return null;
  const source = sheet.build.spellSources.find(row => row.id === spell.sourceId);
  const wizard = source && !source.featureId && wizardClass(sheet.build, source.classId);
  if (wizard && (spell.prepared || full)) {
    const enabled = !!wizardState(sheet.play, wizard).prepare && canRun(context, "wizard");
    const title = enabled ? "Exchange " + spell.name + " in your spellbook" : "Exchange prepared spells after a rest";
    return <>
      <Button iconOnly size="sm" variant="ghost" className={styles.prepDot} data-prepared={spell.prepared || undefined}
        disabled={!enabled || command.locked} title={title} aria-label={title} aria-haspopup="dialog"
        icon={<span className={styles.prepCircle} aria-hidden="true" />} onClick={() => setExchange(true)} />
      {enabled && wizardExchange && <WizardDialog classId={wizard.id} initial="prepare" exchange={spell.id} onClose={() => setExchange(false)} />}
    </>;
  }
  const exchange = paladinPreparation(sheet, spell);
  const blocked = exchange || (!spell.prepared && full);
  const toggle = (from: PcSheet): PcSheetCommand => ({
    kind: "setPrepared", sourceId: spell.sourceId, spellId: spell.id, prepared: !spell.prepared,
    expected: { build: from.revisions.build, play: from.revisions.play },
  });
  const tooltip = exchange ? "Exchange one Paladin spell after a Long Rest." : spell.prepared
    ? `Unprepare ${spell.name}`
    : blocked
      ? `Limit reached (${limitText})`
      : `Prepare ${spell.name}`;
  return (
    <span className={styles.prepare}>
      <label className={styles.prepDot} data-prepared={spell.prepared || undefined} data-blocked={blocked || undefined} title={tooltip}>
        <input
          type="checkbox"
          className={styles.prepInput}
          checked={spell.prepared}
          disabled={blocked || command.blocked}
          aria-describedby={blocked && !exchange ? limitId : undefined}
          onChange={() => void command.submit(
            toggle(sheet),
            {
              rebuild: toggle,
              describe: next => `${spell.name} ${next.calculated.spells.find(entry => spellKey(entry) === spellKey(spell))?.prepared ? "prepared" : "unprepared"}.`,
              current: next => `${spell.name} is ${next.calculated.spells.find(entry => spellKey(entry) === spellKey(spell))?.prepared ? "prepared" : "not prepared"}.`,
            },
          )}
        />
        <span className={styles.prepCircle} aria-hidden="true" />
        <span className="visually-hidden">Prepare {spell.name}{exchange && ` · ${tooltip}`}</span>
      </label>
      <CommandNote command={command} />
    </span>
  );
}

function FreeCastInline({ spell }: { spell: PcSpellView }) {
  const { sheet } = usePcSheetAdapter();
  const poolId = castPoolId(spell);
  if (!poolId || spell.binding?.kind === "resource") return null;
  const pool = sheet.calculated.pools.find(entry => entry.id === poolId);
  const available = (pool?.current ?? 0) > 0;
  // This use takes a slot with it, so it is no free cast.
  const paid = spell.binding?.kind === "pactSlot";
  return (
    <span className={styles.freeCast} data-available={available || undefined}>
      <span className={styles.freeLabel} aria-hidden="true">{paid ? "Use" : "Free"}</span>
      <PipCounter label={`${spell.name} ${paid ? "uses" : "free casts"}`} hideLabel {...poolCounter(poolId)} />
    </span>
  );
}

function SpellRow({ spell, full, limitId, limitText, showPrepColumn, showLevelTag, muteUnprepared }: {
  spell: PcSpellView;
  full: boolean;
  limitId?: string;
  limitText: string;
  showPrepColumn: boolean;
  showLevelTag: boolean;
  muteUnprepared: boolean;
}) {
  const { sheet, context, reactions } = usePcSheetAdapter();
  // In the Grave a reaction is not cast, by the GM either.
  const issue = useReactionBlock();
  const named = useNamedReaction(reactions?.barred || issue ? (entry, from) => {
    const own = entrySpell(from, entry);
    return own?.sourceId === spell.sourceId && own.id === spell.id;
  } : undefined);
  const barred = named && reactions?.barred;
  const blocked = named && issue;
  /** The pressed Cast button while its popup is open. */
  const [castAnchor, setCastAnchor] = useState<HTMLElement | null>(null);
  // Offered when step 01's planner accepts some payment now (slot, Pact, free use, ritual or at will).
  const choices = useMemo(
    () => (canRun(context, "cast") ? pcCastChoices(sheet, spell.sourceId, spell.id) : []),
    [context, sheet, spell.sourceId, spell.id],
  );
  const canCast = choices.length > 0;
  const ritualOnly = canCast && (!spell.prepared || spell.binding?.kind === "ritual") && choices.every(choice => choice.payment.kind === "ritual");
  const unprepared = spell.level > 0 && spell.availability === "preparable" && !spell.prepared;
  const uncastableKnown = spell.level > 0 && spell.availability === "learned" && canRun(context, "cast") && !canCast;
  const uncastableLabel = !spell.eligible ? "Reference" : "No slot";
  const uncastableTitle = !spell.eligible
    ? "Reference only — no casting resource on this source"
    : `No level ${spell.level}+ spell slot remaining`;
  const gm = useContext(GmReaderContext);
  const player = useContext(PlayerReaderContext);
  const { inGrave } = usePcSheetAdapter();
  const catalogTime = useCatalogCastingTime();
  // Asked apart from `choices`, which is also empty while the reader may not cast (reconnecting).
  const ritual = (unprepared || spell.binding?.kind === "ritual") && pcRitualAvailable(spell, sheet.build.spellSources.find(row => row.id === spell.sourceId));
  const armor = spell.eligible && !inGrave && (!unprepared || ritual) ? sheet.calculated.untrainedArmor : undefined;
  const spent = !armor && (gm || player && !inGrave) && spell.level > 0 && spell.eligible && !unprepared && !spell.binding
    && pcCastChoices(sheet, spell.sourceId, spell.id).length === 0;
  // The player's row keeps its Cast in place, disabled, while commands are paused.
  const paused = player && !inGrave && !canCast && !spent && !spell.binding && !unprepared && spell.eligible
    && !canRun(context, "cast") && pcCastChoices(sheet, spell.sourceId, spell.id).length > 0;
  const spentId = useId();
  return (
    <li
      className={styles.spellRow}
      data-spell={spellKey(spell)}
      data-unprepared={(muteUnprepared && unprepared) || uncastableKnown || undefined}
    >
      <div className={styles.spellLine}>
        <span className={styles.spellName}>
          <SpellActionName spell={spell} fallback={<SpellDetailFallback spell={spell} />}>
            {spell.name}
          </SpellActionName>
          {blocked && <small className={styles.timing}>{blocked}</small>}
          {isToolCantrip(spell.id) && <small className={styles.timing}>All-Purpose Tool</small>}
          {gm && <small className={styles.timing}>{timingLine(spell, listedCastingTime(spell, catalogTime?.(spell)))}</small>}
        </span>
        {player && <small className={styles.playerNote} data-spent={spent || undefined}>
          {spent ? <span id={spentId} title={uncastableTitle}><span aria-hidden="true">No slots</span><span className="visually-hidden">{uncastableTitle}</span></span>
            : timingLine(spell, listedCastingTime(spell, catalogTime?.(spell)), false)}
        </small>}
        <span className={styles.markers}>
          {!gm && !player && showLevelTag && spell.level > 0 && <span className={styles.levelTag}>L{spell.level}</span>}
          {spell.details?.concentration && !castTermsOf(spell)?.brief && <SpellMarker short="C" full="Concentration" tone="info" />}
          {spell.ritual && <SpellMarker short="R" full="Ritual" />}
        </span>
        <span className={styles.spellActions}>
          {!spell.starMapStowed && <FreeCastInline spell={spell} />}
          {showPrepColumn && !spell.starMapStowed && (
            <span className={styles.prepSlot}>
              {spell.canPrepare && canRun(context, "setPrepared") ? (
                <PrepareToggle spell={spell} full={full} limitId={limitId} limitText={limitText} />
              ) : spell.availability === "alwaysPrepared" ? (
                <span className={styles.alwaysDot} title="Always prepared" aria-label="Always prepared" />
              ) : null}
            </span>
          )}
          <span className={styles.castSlot}>
            {spell.starMapStowed ? <span className={styles.freeLabel}>Hold your Star Map first</span> : barred ? null : armor ? (
              <button type="button" className={styles.castAction} disabled title={armor.reason}
                aria-label={ritual ? `Cast ${spell.name} as ritual` : `Cast ${spell.name}`} aria-description={armor.reason}
                data-ritual={ritual || undefined}>{ritual ? "Ritual" : "Cast"}</button>
            ) : blocked || player && (spent || paused) ? (
              <button type="button" className={styles.castAction} disabled aria-description={blocked} aria-describedby={spent ? spentId : undefined} aria-label={`Cast ${spell.name}`}>Cast</button>
            ) : spent ? (
              <>
                <span id={spentId} className={styles.noSlots} title={uncastableTitle}>
                  <span aria-hidden="true">No slots</span><span className="visually-hidden">{uncastableTitle}</span>
                </span>
                {/* The study shows the word alone; the disabled Cast stays for assistive tech, with its reason. */}
                <button type="button" className="visually-hidden" disabled aria-describedby={spentId} aria-label={`Cast ${spell.name}`}>Cast</button>
              </>
            ) : canCast ? (
              <button
                type="button"
                className={styles.castAction}
                data-ritual={ritualOnly || undefined}
                aria-label={ritualOnly ? `Cast ${spell.name} as ritual` : `Cast ${spell.name}`}
                aria-haspopup="dialog"
                aria-expanded={castAnchor !== null}
                onClick={event => setCastAnchor(castAnchor ? null : event.currentTarget)}
              >
                {ritualOnly ? "Ritual" : "Cast"}
              </button>
            ) : spell.binding && canRun(context, "cast") ? (
              <span className={styles.freeLabel}>{castUnavailable(sheet, spell)}</span>
            ) : uncastableKnown ? (
              <span className={styles.uncastableCue} title={uncastableTitle}>{uncastableLabel}</span>
            ) : null}
          </span>
        </span>
      </div>
      <UseInEncounter pick={{ kind: "spell", sourceId: spell.sourceId, entryId: spell.id }} />
      {castAnchor && <CastPopover anchor={castAnchor} sourceId={spell.sourceId} spellId={spell.id} onClose={() => setCastAnchor(null)} />}
    </li>
  );
}

const READY_GROUPS: { label: string; test: (spell: PcSpellView) => boolean }[] = [
  { label: "Cantrips", test: spell => spell.level === 0 },
  { label: "Always prepared", test: spell => spell.level > 0 && spell.availability === "alwaysPrepared" },
  { label: "Known", test: spell => spell.level > 0 && spell.availability === "learned" },
  { label: "Prepared", test: spell => spell.level > 0 && spell.availability === "preparable" && spell.prepared },
];

const isUnprepared = (spell: PcSpellView) => spell.level > 0 && spell.availability === "preparable" && !spell.prepared;

function SpellGroup({ label, entries, full, limitId, limitText, showPrepColumn, showLevelTag, muteUnprepared, collapsible, collapsed, onToggleCollapse }: {
  label: string;
  entries: PcSpellView[];
  full: boolean;
  limitId?: string;
  limitText: string;
  showPrepColumn: boolean;
  showLevelTag: boolean;
  muteUnprepared: boolean;
  collapsible?: boolean;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
}) {
  const listId = useId();
  if (entries.length === 0) return null;
  const Chevron = collapsed ? MdChevronRight : MdExpandMore;
  return (
    <div className={styles.group}>
      {collapsible ? (
        <h4 className={styles.subheading}>
          <button
            type="button"
            className={styles.collapseHeading}
            aria-expanded={!collapsed}
            aria-controls={listId}
            onClick={onToggleCollapse}
          >
            <Chevron className={styles.chevron} aria-hidden="true" />
            <span>{label}</span>
            <span className={styles.count}>{entries.length}</span>
          </button>
        </h4>
      ) : (
        <h4 className={styles.subheading}>{label}</h4>
      )}
      {!collapsed && (
        <ul id={listId} className={styles.plainList}>
          {entries.map(spell => (
            <SpellRow
              key={spellKey(spell)}
              spell={spell}
              full={full}
              limitId={limitId}
              limitText={limitText}
              showPrepColumn={showPrepColumn}
              showLevelTag={showLevelTag}
              muteUnprepared={muteUnprepared}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

/** Splits level groups into a monotonic left prefix and right suffix minimizing height difference. */
function splitGroupsMonotonic<T extends { entries: readonly unknown[] }>(groups: T[]): [T[], T[]] {
  if (groups.length < 2) return [groups, []];
  const weights = groups.map(group => group.entries.length + 1);
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  let bestIndex = 1;
  let bestDiff = Infinity;
  let prefix = 0;
  for (let index = 1; index < groups.length; index++) {
    prefix += weights[index - 1];
    const diff = Math.abs(prefix - (total - prefix));
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIndex = index;
    }
  }
  return [groups.slice(0, bestIndex), groups.slice(bestIndex)];
}

/** A source's casting numbers as the GM reader writes them: "INT · DC 15 · +7 to hit". */
function castingSummary(source: PcSpellSource, sample: PcSpellView | undefined, dc = sample?.dc) {
  const ability = source.ability ?? sample?.ability;
  return [
    ability?.toUpperCase(),
    dc !== undefined ? `DC ${dc}` : undefined,
    sample?.attack !== undefined ? `${attackText(sample.attack, sample.attackCard)} to hit` : undefined,
  ].filter(Boolean).join(" · ");
}

function SourceBlock({ source, spells, layout, view, sort, collapsedLevels, onToggleLevel, onOpenEditor, headed = false }: {
  source: PcSpellSource;
  spells: PcSpellView[];
  layout: PcSheetLayout;
  view: SpellViewMode;
  sort: SpellSortMode;
  collapsedLevels: Record<string, boolean>;
  onToggleLevel: (sectionKey: string) => void;
  onOpenEditor: () => void;
  /** The slot heading above already names this source and its numbers (the GM reader with one source). */
  headed?: boolean;
}) {
  const { sheet } = usePcSheetAdapter();
  const gm = useContext(GmReaderContext);
  const player = useContext(PlayerReaderContext);
  const headingId = useId();
  const limitId = useId();
  const all = sheet.calculated.spells.filter(spell => spell.sourceId === source.id);
  const sample = all[0];
  const ability = source.ability ?? sample?.ability;
  const dc = sample || source.classId || source.dcOverride !== undefined || pcIsSaveDcSource(sheet.build, source)
    ? sourceDc(sheet.build, sheet.calculated, source, ability)?.total : undefined;
  const preparation = sheet.calculated.spellPreparation.find(entry => entry.sourceId === source.id);
  const preparable = all.some(spell => spell.canPrepare);
  const owner = source.classId && !source.featureId ? sheet.build.classes.find(entry => entry.id === source.classId) : undefined;
  const changes = useSpellChanges(owner);
  const missingRules = owner && !owner.rules?.spellcasting && !owner.rules?.subclassSpellcasting && !isCaster(owner);
  const limitText = preparation
    ? `${preparation.count}${preparation.limit !== undefined ? ` / ${preparation.limit}` : ""} ${preparation.known ? "known" : "prepared"}` : "";
  const full = preparation?.limit !== undefined && preparation.count >= preparation.limit;
  const comparator = compareSpells(sort);

  const readyGroups = READY_GROUPS
    .map(group => ({ label: group.label, entries: spells.filter(spell => !spell.starMapStowed && group.test(spell)).sort(comparator) }))
    .filter(group => group.entries.length > 0);
  const stowed = spells.filter(spell => spell.starMapStowed);
  if (stowed.length) readyGroups.push({ label: "Star Map stowed", entries: stowed.sort(comparator) });
  const unprepared = spells.filter(isUnprepared).sort(comparator);
  const unpreparedLabel = unprepared.some(spell => spell.inSpellbook) ? "Unprepared (Spellbook)" : "Unprepared";

  const levelGroups = useMemo(() => {
    const levels = [...new Set(spells.map(spell => spell.level))].sort((a, b) => a - b);
    const byName = compareSpells("name");
    return levels.map(level => ({
      level,
      sectionKey: `${source.id}:${level}`,
      label: levelHeading(level),
      entries: spells.filter(spell => spell.level === level).sort(byName),
    }));
  }, [source.id, spells]);

  const splitStatus = view === "status" && layout === "wide" && readyGroups.length > 0 && unprepared.length > 0;
  const splitLevels = view === "level" && layout === "wide" && levelGroups.length >= 2 && spells.length >= 8;
  const split = splitStatus || splitLevels;
  const [leftLevels, rightLevels] = splitLevels ? splitGroupsMonotonic(levelGroups) : [levelGroups, []];

  return (
    <section className={styles.source} data-split={split || undefined} data-headed={headed || undefined} aria-labelledby={headingId}>
      <header className={styles.sourceHeader}>
        <div className={styles.sourceTitleRow}>
          <h3 id={headingId} className={headed ? "visually-hidden" : styles.sourceName}>{source.origin.name}</h3>
          <QuickAddSpell source={source} onOpenEditor={onOpenEditor} />
        </div>
        <WizardTools source={source} />
        {!gm && !player ? <dl className={styles.casting}>
          {ability && <div><dt>Ability</dt><dd>{ability.toUpperCase()}</dd></div>}
          {dc !== undefined && <div><dt>Save DC</dt><dd>{dc}</dd></div>}
          {sample?.attack !== undefined && <div><dt>Spell attack</dt><dd>{attackText(sample.attack, sample.attackCard)}</dd></div>}
        </dl> : !headed && <p className={styles.castingLine}>{castingSummary(source, sample, dc)}</p>}
        {preparable && preparation && (
          <p className={styles.prepSummary} data-full={full || undefined}>
            <span>{limitText}</span>
            {full && <span id={limitId} className="visually-hidden">Limit reached ({limitText})</span>}
          </p>
        )}
      </header>
      {missingRules && <p className={styles.changes}>No spellcasting rules recorded for this class.</p>}
      {changes && <p className={styles.changes}>{changes}</p>}
      <PaladinPreparationLink source={source} />
      {spells.length === 0 ? <p className={styles.muted}>{all.length === 0 && pcIsSaveDcSource(sheet.build, source) ? "No spells." : "No spells in this view."}</p> : view === "level" ? (
        <div className={styles.sourceBody} data-split={splitLevels || undefined}>
          <div className={styles.sourceColumn}>
            {leftLevels.map(group => (
              <SpellGroup
                key={group.sectionKey}
                label={group.label}
                entries={group.entries}
                full={full}
                limitId={full ? limitId : undefined}
                limitText={limitText}
                showPrepColumn={preparable}
                showLevelTag={false}
                muteUnprepared
                collapsible
                collapsed={Boolean(collapsedLevels[group.sectionKey])}
                onToggleCollapse={() => onToggleLevel(group.sectionKey)}
              />
            ))}
          </div>
          {rightLevels.length > 0 && (
            <div className={styles.sourceColumn}>
              {rightLevels.map(group => (
                <SpellGroup
                  key={group.sectionKey}
                  label={group.label}
                  entries={group.entries}
                  full={full}
                  limitId={full ? limitId : undefined}
                  limitText={limitText}
                  showPrepColumn={preparable}
                  showLevelTag={false}
                  muteUnprepared
                  collapsible
                  collapsed={Boolean(collapsedLevels[group.sectionKey])}
                  onToggleCollapse={() => onToggleLevel(group.sectionKey)}
                />
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className={styles.sourceBody} data-split={splitStatus || undefined}>
          <div className={styles.sourceColumn}>
            {readyGroups.map(group => (
              <SpellGroup
                key={group.label}
                label={group.label}
                entries={group.entries}
                full={full}
                limitId={full ? limitId : undefined}
                limitText={limitText}
                showPrepColumn={preparable}
                showLevelTag
                muteUnprepared={false}
              />
            ))}
          </div>
          {unprepared.length > 0 && (
            <div className={styles.sourceColumn}>
              <SpellGroup
                label={unpreparedLabel}
                entries={unprepared}
                full={full}
                limitId={full ? limitId : undefined}
                limitText={limitText}
                showPrepColumn={preparable}
                showLevelTag
                muteUnprepared={false}
              />
            </div>
          )}
        </div>
      )}
    </section>
  );
}

/** Spells: casting per source, slots and Pact Magic, preparation and casting (surfaces U10). */
export function SpellsTab({ layout, focus }: SpellsTabProps) {
  const { sheet, context } = usePcSheetAdapter();
  const rootRef = useRef<HTMLDivElement>(null);
  const [view, setView] = usePcSheetFrameState<SpellViewMode>("spells.view", "status");
  const [sort, setSort] = usePcSheetFrameState<SpellSortMode>("spells.sort", "level");
  const [q, setQ] = usePcSheetFrameState("spells.q", "");
  const [collapsedLevels, setCollapsedLevels] = usePcSheetFrameState<Record<string, boolean>>("spells.collapsed", {});
  const [editing, setEditing] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const editRef = useRef<HTMLButtonElement>(null);
  /** A requested spell to scroll to and preview once its row is rendered (after search/collapse reset). */
  const pendingScroll = useRef<string | null>(null);
  /** Return focus to Edit spells after the editor closes. */
  const restoreEditFocus = useRef(false);
  const slots = sheet.calculated.pools.filter(pool => pool.kind === "slot" || pool.kind === "pact");
  const gm = useContext(GmReaderContext);
  const player = useContext(PlayerReaderContext);
  const casting = sheet.build.spellSources.filter(source => !pcIsSaveDcSource(sheet.build, source));
  const sole = (gm || player) && slots.length > 0 && casting.length === 1 ? casting[0] : undefined;
  const castingRows = pcCastingRows(sheet.calculated.spells);
  const soleSample = sole && sheet.calculated.spells.find(spell => spell.sourceId === sole.id);
  const soleDc = sole && sourceDc(sheet.build, sheet.calculated, sole, soleSample?.ability)?.total;
  const needle = q.trim().toLowerCase();
  // On the player's sheet the slot heading opens search and sort, so the first spells show without scrolling.
  const findable = player && slots.length > 0;
  const finding = !findable || findOpen || needle !== "" || view !== "status" || sort !== "level";
  const closeFind = () => {
    setFindOpen(false);
    setQ("");
    setView("status");
    setSort("level");
  };

  useLayoutEffect(() => {
    if (!focus?.spellKey) return;
    setQ("");
    const target = sheet.calculated.spells.find(spell => spellKey(spell) === focus.spellKey);
    if (target) {
      const sectionKey = `${target.sourceId}:${target.level}`;
      if (collapsedLevels[sectionKey]) setCollapsedLevels({ ...collapsedLevels, [sectionKey]: false });
    }
    pendingScroll.current = focus.spellKey;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per requested spell
  }, [focus?.spellKey]);

  // Runs after every render: the row may mount only once the search/collapse change has rendered.
  useLayoutEffect(() => {
    if (pendingScroll.current) {
      const row = rootRef.current?.querySelector<HTMLElement>(`[data-spell="${CSS.escape(pendingScroll.current)}"]`);
      if (row) {
        pendingScroll.current = null;
        row.scrollIntoView?.({ block: "nearest" });
        const trigger = row.querySelector<HTMLButtonElement>("button[aria-haspopup='dialog']");
        if (trigger && trigger.getAttribute("aria-expanded") !== "true") trigger.click();
      }
    }
    if (restoreEditFocus.current && !editing) {
      restoreEditFocus.current = false;
      editRef.current?.focus();
    }
  });

  const closeEditor = () => {
    restoreEditFocus.current = true;
    setEditing(false);
  };

  const toggleLevel = (sectionKey: string) =>
    setCollapsedLevels({ ...collapsedLevels, [sectionKey]: !collapsedLevels[sectionKey] });

  const itemHeadingId = useId();
  const itemGroups = itemSpellGroups(sheet);
  const itemSources = itemGroups
    .map(group => ({ ...group, spells: group.spells.filter(({ spell }) => !needle || spell.name.toLowerCase().includes(needle)) }))
    .filter(group => group.spells.length > 0);

  return (
    <div ref={rootRef} className={styles.spells} data-layout={layout}>
      <ArmorTrainingNotice />
      {gm && slots.length > 0 && (
        <section className={styles.slots}>
          <div className={styles.slotHeading}>
            <h3>Spell slots</h3>
            {sole && <small>{`${sole.origin.name} · ${castingSummary(sole, soleSample, soleDc)}`}</small>}
          </div>
          <GmSlotBand pools={slots} />
        </section>
      )}
      {player && slots.length > 0 && (
        <section className={styles.slots} aria-label="Spell slots">
          <div className={rows.group}>
            <span>Spell slots</span>
            {soleSample && <small>{[soleDc !== undefined && `Save DC ${soleDc}`, soleSample.attack !== undefined && `Attack ${attackText(soleSample.attack, soleSample.attackCard)}`].filter(Boolean).join(" · ")}</small>}
            <button type="button" className={rows.find} aria-label="Search and sort spells" title="Search and sort spells" aria-expanded={finding}
              onClick={() => { if (finding) closeFind(); else setFindOpen(true); }}><FiSearch aria-hidden="true" /></button>
          </div>
          <PlayerSlots pools={slots} />
        </section>
      )}
      {!gm && !player && slots.length > 0 && (
        <section className={styles.slots} aria-label="Spell slots">
          <ul className={styles.slotList}>
            {slots.map(pool => (
              <li key={pool.id} className={styles.slotCard}>
                <PipCounter inline label={pool.label} detail={poolRecoveryLabel(pool)} {...poolCounter(pool.id)} />
              </li>
            ))}
          </ul>
        </section>
      )}
      <SpellRecall sheet={sheet} />
      <MageFeats />
      {!editing && <InnervateSummary />}
      {!editing && finding && (
        <div className={styles.toolbar}>
          <input
            type="search"
            className={styles.search}
            aria-label="Search spells"
            placeholder="Search spells"
            value={q}
            onChange={event => setQ(event.target.value)}
          />
          {gm || player ? (
            <>
              <select className={styles.gmSelect} aria-label="Spell view" value={view} onChange={event => setView(event.target.value as SpellViewMode)}>
                <option value="status">By status</option>
                <option value="level">By level</option>
              </select>
              {view === "status" && (
                <select className={styles.gmSelect} aria-label="Spell sort" value={sort} onChange={event => setSort(event.target.value as SpellSortMode)}>
                  <option value="level">Level</option>
                  <option value="name">A–Z</option>
                </select>
              )}
            </>
          ) : <div className={styles.viewControls}>
            <div className={styles.segmented} role="group" aria-label="Spell view">
              <button type="button" className={styles.segment} aria-pressed={view === "status"} onClick={() => setView("status")}>
                By status
              </button>
              <button type="button" className={styles.segment} aria-pressed={view === "level"} onClick={() => setView("level")}>
                By level
              </button>
            </div>
            {view === "status" && (
              <div className={styles.sortGroup}>
                <span className={styles.controlLabel} aria-hidden="true">Sort</span>
                <div className={styles.segmented} role="group" aria-label="Spell sort">
                  <button type="button" className={styles.segment} aria-pressed={sort === "level"} onClick={() => setSort("level")}>
                    Level
                  </button>
                  <button type="button" className={styles.segment} aria-pressed={sort === "name"} onClick={() => setSort("name")}>
                    A–Z
                  </button>
                </div>
              </div>
            )}
          </div>}
          <CauldronButton icon />
          <ArtificerButton start="spells" icon quick={gm || player} />
          {context.capabilities.editBuild && (
            <Button ref={editRef} size="sm" variant="ghost" className={styles.editSpells} onClick={() => setEditing(true)}>Edit spells</Button>
          )}
        </div>
      )}
      {sheet.build.spellSources.length === 0 && itemGroups.length === 0 && !editing && (
        <p className={styles.muted}>No spellcasting recorded.</p>
      )}
      {editing ? <SpellListEditor onClose={closeEditor} /> : (
        <div className={styles.sources}>
          {sheet.build.spellSources.map(source => (
            <SourceBlock
              key={source.id}
              source={source}
              spells={castingRows.filter(spell => spell.sourceId === source.id && matchesSearch(spell, needle))}
              layout={layout}
              view={view}
              sort={sort}
              collapsedLevels={collapsedLevels}
              onToggleLevel={toggleLevel}
              onOpenEditor={() => setEditing(true)}
              headed={source.id === sole?.id}
            />
          ))}
          {/* Spells of carried items, under each item's name; casting pays the item's cost (Gear shows the same). */}
          {itemSources.length > 0 && (
            <section className={styles.source} aria-labelledby={itemHeadingId}>
              <header className={styles.sourceHeader}>
                <h3 id={itemHeadingId} className={styles.sourceName}>From items</h3>
              </header>
              {itemSources.map(group => <ItemSpellList key={group.rowId} group={group} showItem />)}
            </section>
          )}
        </div>
      )}
      {player && !editing && slots.length > 0 && <PlayerSlotRecovery pools={slots} />}
      {!editing && <ReceivedInnervate />}
    </div>
  );
}
