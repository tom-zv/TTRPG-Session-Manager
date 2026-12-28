import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { MdAdd } from "react-icons/md";
import type { PcClass, PcSheet, PcSpell, PcSpellId, PcSpellSource } from "shared/DTO/pcSheets/types.js";
import { SPELL_SCHOOLS, type SpellSchool, type SpellSummary } from "shared/domain/dnd5e/spell.js";
import { Button } from "src/components/Button/Button.js";
import { modalContainer } from "src/components/Popover/modalContainer.js";
import { Popover } from "src/components/Popover/Popover.js";
import { usePcSheetAdapter } from "../adapter.js";
import { classSpellList, usePcCatalogAdapter } from "../catalogAdapter.js";
import { bySpellName, spellPrintingName } from "../spellPrintings.js";
import { CommandNote } from "../CommandNote.js";
import { newLocalId, useBuildSave } from "../features/buildChanges.js";
import { detailsFromCatalogSpell } from "./SpellListEditor.js";
import styles from "./QuickAddSpell.module.css";
import { capitalize } from "src/utils/text.js";

type AvailabilityChoice = "auto" | PcSpell["availability"];

const LEVELS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] as const;


type ClassPreparation = NonNullable<NonNullable<PcClass["rules"]>["spellcasting"]>["preparation"];

/**
 * How the class a source follows readies its spells: the sheet's resolved answer for the source (which
 * also covers classes known by name), else the class's own rules.
 */
function classPreparation(sheet: PcSheet, source: PcSpellSource, entry: PcClass | undefined): ClassPreparation | undefined {
  const resolved = sheet.calculated.spellPreparation.find(row => row.sourceId === source.id);
  if (resolved?.known) return "known";
  if (resolved?.limit !== undefined) return "prepared";
  const { spellcasting, subclassSpellcasting } = entry?.rules ?? {};
  const rules = spellcasting && spellcasting.progression !== "none" ? spellcasting : subclassSpellcasting ?? spellcasting;
  return rules?.preparation;
}

/**
 * Smart availability default for a source: cantrips are known; spellbook/preparable sources prepare leveled
 * spells, and so does a source whose class prepares, even before it holds a spell.
 */
function defaultSpellMode(source: PcSpellSource, level: number, preparation: ClassPreparation | undefined): { availability: PcSpell["availability"]; inSpellbook?: true } {
  if (level === 0) return { availability: "learned" };
  const usesSpellbook = source.ritualFromSpellbook === true || source.spells.some(spell => spell.inSpellbook);
  if (usesSpellbook) return { availability: "preparable", inSpellbook: true };
  if (preparation === "known") return { availability: "learned" };
  const prepares = preparation === "prepared" || source.preparedLimit !== undefined
    || source.spells.some(spell => spell.availability === "preparable");
  if (prepares) return { availability: "preparable" };
  return { availability: "learned" };
}

type QuickAddSpellProps = {
  source: PcSpellSource;
  /** Opens the full SpellListEditor (e.g. for custom/homebrew spells). */
  onOpenEditor: () => void;
};

/**
 * Lightweight non-modal search popover anchored to `+` beside a source heading (inspired by Notes'
 * Insert Action): type to filter the visible spell catalog, pick with Enter or click, and save in
 * one build write with source-appropriate defaults.
 */
export function QuickAddSpell({ source, onOpenEditor }: QuickAddSpellProps) {
  const { context, sheet } = usePcSheetAdapter();
  const catalog = usePcCatalogAdapter();
  // A class's own spells come from its list unless the player asks for every spell.
  const sourceClass = source.classId === undefined ? undefined : sheet.build.classes.find(entry => entry.id === source.classId);
  const list = classSpellList(sheet.build, sourceClass);
  const preparation = classPreparation(sheet, source, sourceClass);
  const [allSpells, setAllSpells] = useState(false);
  const save = useBuildSave();
  const [open, setOpen] = useState(false);
  // Inside the modal sheet the popover must render in the modal, or the modal's backdrop covers it.
  const [container, setContainer] = useState<HTMLElement>();
  const [q, setQ] = useState("");
  const [levelFilter, setLevelFilter] = useState<string>("");
  const [schoolFilter, setSchoolFilter] = useState<"" | SpellSchool>("");
  const [availability, setAvailability] = useState<AvailabilityChoice>("auto");
  const [activeIndex, setActiveIndex] = useState(0);
  const [pendingPick, setPendingPick] = useState<SpellSummary | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const popoverId = useId();
  const listId = useId();
  const levelId = useId();
  const schoolId = useId();
  const modeId = useId();

  const searchLevels = useMemo(() => (levelFilter === "" ? undefined : [Number(levelFilter)]), [levelFilter]);
  const search = catalog?.useSpellSearch(
    {
      q: q.trim(), ...(searchLevels ? { levels: searchLevels } : {}), limit: 2_000,
      ...(allSpells ? {} : list),
    },
    { enabled: !!catalog && open },
  );
  const pickedDetail = catalog?.useSpellDetail(pendingPick?.id ?? null);

  const searchStatus = search?.status;
  const searchData = search?.data;
  const results = useMemo(() => {
    const items = searchStatus === "ready" ? searchData ?? [] : [];
    return items.filter(spell => !schoolFilter || spell.school === schoolFilter).sort(bySpellName).slice(0, schoolFilter ? 50 : 25);
  }, [searchData, searchStatus, schoolFilter]);
  const displayName = spellPrintingName(searchData ?? []);
  const existingNames = useMemo(
    () => new Set(source.spells.map(spell => spell.name.trim().toLowerCase())),
    [source.spells],
  );
  const clampedActive = results.length > 0 ? Math.min(activeIndex, results.length - 1) : -1;

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  // Once the chosen catalog spell's full details finish loading, commit the build save immediately.
  const committingRef = useRef<number | null>(null);
  useEffect(() => {
    if (!pendingPick || !pickedDetail || pickedDetail.status !== "ready" || !pickedDetail.data) return;
    if (committingRef.current === pendingPick.id) return;
    committingRef.current = pendingPick.id;
    const summary = pendingPick;
    const detail = pickedDetail.data;
    const defaults = defaultSpellMode(source, summary.level, preparation);
    const chosenAvailability = summary.level === 0 ? "learned" : availability === "auto" ? defaults.availability : availability;
    const inSpellbook = summary.level > 0 && chosenAvailability === "preparable" && defaults.inSpellbook ? true : undefined;
    const feature: PcSpell = {
      id: newLocalId("spell") as PcSpellId,
      name: summary.name,
      source: summary.source,
      level: summary.level,
      availability: chosenAvailability,
      ...(inSpellbook ? { inSpellbook: true } : {}),
      ...(summary.ritual ? { ritual: true } : {}),
      details: detailsFromCatalogSpell(detail),
    };
    void save.save(
      build => ({
        ...build,
        spellSources: build.spellSources.map(entry => (entry.id === source.id ? { ...entry, spells: [...entry.spells, feature] } : entry)),
      }),
      { describe: () => `Added ${summary.name} to ${source.origin.name}.` },
    ).then(outcome => {
      committingRef.current = null;
      setPendingPick(null);
      if (outcome?.kind === "ok") {
        setStatus(`Added ${summary.name}`);
        setQ("");
        setActiveIndex(0);
        inputRef.current?.focus();
      }
    });
  }, [availability, pendingPick, pickedDetail, preparation, save, source]);

  if (!context.capabilities.editBuild || !catalog) return null;

  const close = (returnFocus: boolean) => {
    setOpen(false);
    setPendingPick(null);
    setStatus(null);
    committingRef.current = null;
    if (returnFocus) triggerRef.current?.focus();
  };

  const pick = (spell: SpellSummary) => {
    if (save.command.locked || pendingPick) return;
    setStatus(null);
    setPendingPick(spell);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (results.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex(index => (index + 1) % results.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex(index => (index - 1 + results.length) % results.length);
    } else if (event.key === "Enter" && clampedActive >= 0) {
      event.preventDefault();
      pick(results[clampedActive]);
    }
  };

  const busy = save.command.pending || pendingPick !== null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={styles.trigger}
        aria-label={`Quick add spell to ${source.origin.name}`}
        title={`Add spell to ${source.origin.name}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        onClick={() => {
          if (open) close(false);
          else {
            setContainer(modalContainer(triggerRef.current));
            setOpen(true);
          }
        }}
      >
        <MdAdd aria-hidden="true" />
      </button>
      {open && (
        <Popover
          id={popoverId}
          label={`Add spell to ${source.origin.name}`}
          anchorRef={triggerRef}
          portalContainer={container}
          className={styles.popover}
          onClose={returnFocus => close(returnFocus)}
        >
          <div className={styles.head}>
            <input
              ref={inputRef}
              type="search"
              className={styles.search}
              aria-label={`Search catalog to add to ${source.origin.name}`}
              aria-controls={listId}
              aria-activedescendant={clampedActive >= 0 ? `${listId}-${results[clampedActive].id}` : undefined}
              placeholder={`Add to ${source.origin.name}…`}
              value={q}
              onChange={event => {
                setQ(event.target.value);
                setActiveIndex(0);
                setStatus(null);
              }}
              onKeyDown={onKeyDown}
            />
            <div className={styles.filters}>
              <select
                id={levelId}
                aria-label="Filter catalog by spell level"
                className={styles.select}
                value={levelFilter}
                onChange={event => {
                  setLevelFilter(event.target.value);
                  setActiveIndex(0);
                }}
              >
                <option value="">All levels</option>
                {LEVELS.map(level => (
                  <option key={level} value={String(level)}>{level === 0 ? "Cantrip" : `Level ${level}`}</option>
                ))}
              </select>
              <select
                id={schoolId}
                aria-label="Filter catalog by school of magic"
                className={styles.select}
                value={schoolFilter}
                onChange={event => {
                  setSchoolFilter(event.target.value as "" | SpellSchool);
                  setActiveIndex(0);
                }}
              >
                <option value="">All schools</option>
                {SPELL_SCHOOLS.map(school => (
                  <option key={school} value={school}>{capitalize(school)}</option>
                ))}
              </select>
              {list && (
                <label className={styles.allSpells}>
                  <input type="checkbox" checked={allSpells} onChange={event => { setAllSpells(event.target.checked); setActiveIndex(0); }} />
                  All spells
                </label>
              )}
            </div>
          </div>
          <div ref={listRef} id={listId} role="listbox" aria-label="Catalog spells" className={styles.list}>
            {search?.status === "error" && (
              <p className={styles.error}>
                Could not load spells. <button type="button" className={styles.linkButton} onClick={search.retry}>Retry</button>
              </p>
            )}
            {search?.status === "loading" && <p className={styles.empty}>Searching…</p>}
            {search?.status === "ready" && results.length === 0 && (
              <p className={styles.empty}>No matching spells.</p>
            )}
            {results.map((spell, index) => {
              const inList = existingNames.has(spell.name.trim().toLowerCase());
              const isPicking = pendingPick?.id === spell.id;
              return (
                <button
                  key={spell.id}
                  id={`${listId}-${spell.id}`}
                  type="button"
                  role="option"
                  aria-selected={index === clampedActive}
                  className={styles.option}
                  data-active={index === clampedActive || undefined}
                  disabled={busy}
                  onMouseEnter={() => setActiveIndex(index)}
                  onClick={() => pick(spell)}
                >
                  <span className={styles.optionName}>{displayName(spell)}</span>
                  <span className={styles.optionMeta}>
                    {isPicking ? "Adding…" : (
                      <>
                        {spell.level === 0 ? "Cantrip" : `L${spell.level}`} · {capitalize(spell.school)}
                        {spell.ritual ? " · R" : ""}
                        {inList && <> · <span className={styles.inList}>In list</span></>}
                      </>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
          {pendingPick && pickedDetail?.status === "error" && (
            <p className={styles.error}>
              Could not load spell details. <button type="button" className={styles.linkButton} onClick={pickedDetail.retry}>Retry</button>
            </p>
          )}
          <CommandNote command={save.command} />
          {status && <p className={styles.status} role="status">{status}</p>}
          <footer className={styles.footer}>
            <select
              id={modeId}
              aria-label="Add as"
              className={styles.select}
              value={availability}
              onChange={event => setAvailability(event.target.value as AvailabilityChoice)}
            >
              <option value="auto">Default</option>
              <option value="preparable">Can be prepared</option>
              <option value="alwaysPrepared">Always prepared</option>
              <option value="learned">Known</option>
            </select>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                close(false);
                onOpenEditor();
              }}
            >
              Custom spell…
            </Button>
          </footer>
        </Popover>
      )}
    </>
  );
}
