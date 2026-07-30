import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { MdChevronRight, MdExpandMore } from "react-icons/md";
import type { PcSpellSource, PcSpellView } from "shared/DTO/pcSheets/types.js";
import { Button } from "src/components/Button/Button.js";
import { SpellCard } from "../../spells/SpellCard.js";
import { canRun, usePcSheetAdapter } from "../adapter.js";
import { usePcCatalogAdapter } from "../catalogAdapter.js";
import { CommandNote } from "../CommandNote.js";
import { usePcSheetFrameState } from "../PcSheetFrame.js";
import { formatModifier } from "../play/AbilitiesAndSkills.js";
import { recoveryLabel } from "../play/PlayTab.js";
import { poolCounter } from "../play/ResourceCounter.js";
import { SheetSpellText } from "../play/SpellActionPreview.js";
import { MicroBadge } from "../ui/MicroBadge.js";
import { PipCounter } from "../ui/PipCounter.js";
import { useCommand } from "../useCommand.js";
import type { PcSheetLayout } from "../usePcSheetLayout.js";
import { CastDialog, pcCastChoices } from "./CastDialog.js";
import { SpellListEditor } from "./SpellListEditor.js";
import styles from "./SpellsTab.module.css";

/** "All", "prepared", "ritual" or a spell level ("0" = cantrips). */
export type SpellFilter = "all" | "prepared" | "ritual" | `${number}`;

export type SpellsTabProps = {
  layout: PcSheetLayout;
  /** Opens this spell's detail; the key is `<sourceId>:<spellId>`. */
  focus?: { spellKey: string };
};

export const spellKey = (spell: Pick<PcSpellView, "sourceId" | "id">) => `${spell.sourceId}:${spell.id}`;

const matchesFilter = (spell: PcSpellView, filter: SpellFilter) => {
  if (filter === "all") return true;
  if (filter === "prepared") return spell.prepared;
  if (filter === "ritual") return spell.ritual === true;
  return spell.level === Number(filter);
};

const matchesSearch = (spell: PcSpellView, needle: string) => !needle || spell.name.toLowerCase().includes(needle);

/** A short marker; the full word stays in the accessible text and the tooltip. */
function SpellMarker({ short, full, tone }: { short: string; full: string; tone?: "accent" | "info" | "success" }) {
  return (
    <span title={full}>
      <MicroBadge tone={tone}><span aria-hidden="true">{short}</span><span className="visually-hidden">{full}</span></MicroBadge>
    </span>
  );
}

/** The catalog spell card when the visible index has this name (and book), else the sheet's own text. */
function SpellDetail({ spell }: { spell: PcSpellView }) {
  const catalog = usePcCatalogAdapter();
  const search = catalog?.useSpellSearch({ q: spell.name, limit: 10 }, { enabled: !!catalog });
  const match = search?.data?.find(entry => entry.name.toLowerCase() === spell.name.toLowerCase() && (!spell.source || entry.source === spell.source));
  const detail = catalog?.useSpellDetail(match?.id ?? null);
  if (match) return <SpellCard summary={match} spell={detail?.data} error={detail?.status === "error" ? detail.error ?? "Could not load the spell." : undefined} variant="compact" />;
  return <SheetSpellText spell={spell} />;
}

function PrepareToggle({ spell, full, limitText }: { spell: PcSpellView; full: boolean; limitText: string }) {
  const { sheet, context } = usePcSheetAdapter();
  const command = useCommand();
  const reasonId = useId();
  if (!spell.canPrepare || !canRun(context, "setPrepared")) return null;
  const blocked = !spell.prepared && full;
  return (
    <span className={styles.prepare}>
      <label className={styles.checkRow}>
        <input
          type="checkbox"
          checked={spell.prepared}
          disabled={blocked || command.locked}
          aria-describedby={blocked ? reasonId : undefined}
          onChange={event => void command.submit(
            { kind: "setPrepared", sourceId: spell.sourceId, spellId: spell.id, prepared: event.target.checked, expected: { build: sheet.revisions.build, play: sheet.revisions.play } },
            {
              describe: next => `${spell.name} ${next.calculated.spells.find(entry => spellKey(entry) === spellKey(spell))?.prepared ? "prepared" : "unprepared"}.`,
              current: next => `${spell.name} is ${next.calculated.spells.find(entry => spellKey(entry) === spellKey(spell))?.prepared ? "prepared" : "not prepared"}.`,
            },
          )}
        />
        <span className="visually-hidden">Prepare {spell.name}</span>
        <span aria-hidden="true" className={styles.prepareLabel}>Prepared</span>
      </label>
      {blocked && <span id={reasonId} className={styles.muted}>Limit reached ({limitText})</span>}
      <CommandNote command={command} />
    </span>
  );
}

function SpellRow({ spell, open, onToggle, full, limitText }: {
  spell: PcSpellView; open: boolean; onToggle: () => void; full: boolean; limitText: string;
}) {
  const { sheet, context } = usePcSheetAdapter();
  const castRef = useRef<HTMLButtonElement>(null);
  const [casting, setCasting] = useState(false);
  const detailId = useId();
  // Offered when step 01's planner accepts some payment now (slot, Pact, free use, ritual or at will).
  const canCast = useMemo(
    () => canRun(context, "cast") && pcCastChoices(sheet, spell.sourceId, spell.id).length > 0,
    [context, sheet, spell.sourceId, spell.id],
  );
  const Chevron = open ? MdExpandMore : MdChevronRight;
  return (
    <li className={styles.spellRow} data-spell={spellKey(spell)}>
      <div className={styles.spellLine}>
        <button type="button" className={styles.spellName} aria-expanded={open} aria-controls={detailId} onClick={onToggle}>
          <Chevron className={styles.chevron} aria-hidden="true" />
          <span>{spell.name}</span>
        </button>
        <span className={styles.markers}>
          <span className={styles.muted}>{spell.level === 0 ? "Cantrip" : `Level ${spell.level}`}</span>
          {spell.details?.concentration && <SpellMarker short="C" full="Concentration" tone="info" />}
          {spell.ritual && <SpellMarker short="R" full="Ritual" tone="accent" />}
          {spell.availability === "alwaysPrepared" && <SpellMarker short="Always" full="Always prepared" tone="success" />}
          {spell.inSpellbook && <SpellMarker short="Book" full="Spellbook" />}
        </span>
        <span className={styles.spellActions}>
          <PrepareToggle spell={spell} full={full} limitText={limitText} />
          {canCast && (
            <Button ref={castRef} size="sm" variant="primary" aria-label={`Cast ${spell.name}`} onClick={() => setCasting(true)}>Cast</Button>
          )}
        </span>
      </div>
      {spell.freeUsePoolId && (
        <PipCounter label={`${spell.name} free casts`} {...poolCounter(spell.freeUsePoolId)} />
      )}
      <div id={detailId} hidden={!open}>{open && <SpellDetail spell={spell} />}</div>
      {canCast && (
        <CastDialog open={casting} sourceId={spell.sourceId} spellId={spell.id} onClose={() => setCasting(false)} returnFocusRef={castRef} />
      )}
    </li>
  );
}

const GROUPS: { label: string; test: (spell: PcSpellView) => boolean }[] = [
  { label: "Cantrips", test: spell => spell.level === 0 },
  { label: "Always prepared", test: spell => spell.level > 0 && spell.availability === "alwaysPrepared" },
  { label: "Known", test: spell => spell.level > 0 && spell.availability === "learned" },
  { label: "Prepared", test: spell => spell.level > 0 && spell.availability === "preparable" && spell.prepared },
  { label: "Spellbook", test: spell => spell.level > 0 && spell.availability === "preparable" && !spell.prepared },
];

function SourceBlock({ source, spells, openKey, setOpenKey }: {
  source: PcSpellSource; spells: PcSpellView[]; openKey: string | null; setOpenKey: (key: string | null) => void;
}) {
  const { sheet } = usePcSheetAdapter();
  const headingId = useId();
  const all = sheet.calculated.spells.filter(spell => spell.sourceId === source.id);
  const sample = all[0];
  const ability = sample?.ability ?? source.ability;
  const preparation = sheet.calculated.spellPreparation.find(entry => entry.sourceId === source.id);
  const preparable = all.some(spell => spell.canPrepare);
  const limitText = preparation ? `${preparation.count}${preparation.limit !== undefined ? ` / ${preparation.limit}` : ""} prepared` : "";
  const full = preparation?.limit !== undefined && preparation.count >= preparation.limit;
  return (
    <section className={styles.source} aria-labelledby={headingId}>
      <header className={styles.sourceHeader}>
        <h3 id={headingId} className={styles.sourceName}>{source.origin.name}</h3>
        <dl className={styles.casting}>
          {ability && <div><dt>Ability</dt><dd>{ability.toUpperCase()}</dd></div>}
          {sample?.dc !== undefined && <div><dt>Save DC</dt><dd>{sample.dc}</dd></div>}
          {sample?.attack !== undefined && <div><dt>Spell attack</dt><dd>{formatModifier(sample.attack)}</dd></div>}
        </dl>
        {preparable && preparation && <p className={styles.muted}>{limitText}</p>}
      </header>
      {spells.length === 0 ? <p className={styles.muted}>No spells in this view.</p> : GROUPS.map(group => {
        const entries = spells.filter(group.test);
        if (entries.length === 0) return null;
        return (
          <div key={group.label} className={styles.group}>
            <h4 className={styles.subheading}>{group.label}</h4>
            <ul className={styles.plainList}>
              {entries.map(spell => (
                <SpellRow
                  key={spellKey(spell)}
                  spell={spell}
                  open={openKey === spellKey(spell)}
                  onToggle={() => setOpenKey(openKey === spellKey(spell) ? null : spellKey(spell))}
                  full={full}
                  limitText={limitText}
                />
              ))}
            </ul>
          </div>
        );
      })}
    </section>
  );
}

/** Spells: casting per source, slots and Pact Magic, preparation and casting (surfaces U10). */
export function SpellsTab({ layout, focus }: SpellsTabProps) {
  const { sheet, context } = usePcSheetAdapter();
  const rootRef = useRef<HTMLDivElement>(null);
  const [filter, setFilter] = usePcSheetFrameState<SpellFilter>("spells.filter", "all");
  const [q, setQ] = usePcSheetFrameState("spells.q", "");
  const [openKey, setOpenKey] = usePcSheetFrameState<string | null>("spells.open", null);
  const [editing, setEditing] = useState(false);
  const editRef = useRef<HTMLButtonElement>(null);
  /** A requested spell to scroll to once its row is rendered (after the filter is reset). */
  const pendingScroll = useRef<string | null>(null);
  /** Return focus to Edit spells after the editor closes. */
  const restoreEditFocus = useRef(false);
  const slots = sheet.calculated.pools.filter(pool => pool.kind === "slot" || pool.kind === "pact");
  const levels = [...new Set(sheet.calculated.spells.map(spell => spell.level))].sort((a, b) => a - b);
  const needle = q.trim().toLowerCase();
  const chips: { value: SpellFilter; label: string }[] = [
    { value: "all", label: "All" },
    { value: "prepared", label: "Prepared" },
    { value: "ritual", label: "Ritual" },
    ...levels.map(level => ({ value: String(level) as SpellFilter, label: level === 0 ? "Cantrips" : `Level ${level}` })),
  ];

  // The active level chip vanishes with its last spell: show everything rather than an empty, unpressed view.
  const activeFilter = chips.some(chip => chip.value === filter) ? filter : "all";

  useLayoutEffect(() => {
    if (!focus?.spellKey) return;
    setFilter("all");
    setQ("");
    setOpenKey(focus.spellKey);
    pendingScroll.current = focus.spellKey;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per requested spell
  }, [focus?.spellKey]);

  // Runs after every render: the row may mount only once the filter change has rendered.
  useLayoutEffect(() => {
    if (pendingScroll.current) {
      const row = rootRef.current?.querySelector(`[data-spell="${CSS.escape(pendingScroll.current)}"]`);
      if (row) {
        pendingScroll.current = null;
        row.scrollIntoView?.({ block: "nearest" });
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

  return (
    <div ref={rootRef} className={styles.spells} data-layout={layout}>
      {slots.length > 0 && (
        <section className={styles.slots} aria-label="Spell slots">
          <ul className={styles.slotList}>
            {slots.map(pool => (
              <li key={pool.id} className={styles.slotCard}>
                <PipCounter label={pool.label} detail={recoveryLabel(pool.recovery)} {...poolCounter(pool.id)} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {!editing && (
        <div className={styles.toolbar}>
          <input
            type="search"
            className={styles.search}
            aria-label="Search spells"
            placeholder="Search spells"
            value={q}
            onChange={event => setQ(event.target.value)}
          />
          <div className={styles.chips} role="group" aria-label="Spell filters">
            {chips.map(chip => (
              <button
                key={chip.value}
                type="button"
                className={styles.chip}
                aria-pressed={activeFilter === chip.value}
                onClick={() => setFilter(chip.value)}
              >
                {chip.label}
              </button>
            ))}
          </div>
          {context.capabilities.editBuild && (
            <Button ref={editRef} size="sm" className={styles.editSpells} onClick={() => setEditing(true)}>Edit spells</Button>
          )}
        </div>
      )}
      {sheet.build.spellSources.length === 0 && !editing && <p className={styles.muted}>No spellcasting recorded.</p>}
      {editing ? <SpellListEditor onClose={closeEditor} /> : (
        <div className={styles.sources}>
          {sheet.build.spellSources.map(source => (
            <SourceBlock
              key={source.id}
              source={source}
              spells={sheet.calculated.spells.filter(spell => spell.sourceId === source.id && matchesFilter(spell, activeFilter) && matchesSearch(spell, needle))}
              openKey={openKey}
              setOpenKey={setOpenKey}
            />
          ))}
        </div>
      )}
    </div>
  );
}
