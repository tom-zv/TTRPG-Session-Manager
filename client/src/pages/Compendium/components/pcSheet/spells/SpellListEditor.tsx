import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { MdAdd, MdDeleteOutline, MdEdit } from "react-icons/md";
import type { PcAbility, PcClassId, PcSpell, PcSpellId, PcSpellSource, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import type { Spell, SpellSummary } from "shared/domain/dnd5e/spell.js";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { sameJson } from "shared/domain/sameJson.js";
import { Button } from "src/components/Button/Button.js";
import { ComboboxInput } from "src/components/FormControls/ComboboxInput.js";
import { useDraftSubmission } from "../useDraftSubmission.js";
import { usePcSheetAdapter } from "../adapter.js";
import { classSpellList, usePcCatalogAdapter } from "../catalogAdapter.js";
import { CommandNote } from "../CommandNote.js";
import { newLocalId, useBuildSave } from "../features/buildChanges.js";
import { SchoolMark } from "../build/classSpells.js";
import { textParagraphs } from "../features/LocalFeatureForm.js";
import { MicroBadge } from "../ui/MicroBadge.js";
import styles from "./SpellsTab.module.css";

const ABILITIES: PcAbility[] = ["int", "wis", "cha", "str", "dex", "con"];
const AVAILABILITY_LABELS: Record<PcSpell["availability"], string> = {
  learned: "Known",
  preparable: "Can be prepared",
  alwaysPrepared: "Always prepared",
};

type SpellDetails = NonNullable<PcSpell["details"]>;
type AddMode = "catalog" | "custom";

type SpellDraft = {
  name: string;
  source: string;
  level: string;
  availability: PcSpell["availability"];
  inSpellbook: boolean;
  ritual: boolean;
  freeUsePoolId: string;
  castingTime: string;
  text: string;
  /** The visible catalog spell this entry starts from; its casting details are copied when added. */
  catalogSpellId?: number;
};

const emptyDraft = (): SpellDraft => ({
  name: "", source: "", level: "1", availability: "learned", inSpellbook: false, ritual: false, freeUsePoolId: "", castingTime: "", text: "",
});

/** Smart defaults for a new spell under an existing source. */
function draftForSource(source?: PcSpellSource): SpellDraft {
  if (!source) return emptyDraft();
  const usesSpellbook = source.ritualFromSpellbook === true || source.spells.some(spell => spell.inSpellbook);
  if (usesSpellbook) return { ...emptyDraft(), availability: "preparable", inSpellbook: true };
  const prepares = source.preparedLimit !== undefined || source.spells.some(spell => spell.availability === "preparable");
  if (prepares) return { ...emptyDraft(), availability: "preparable" };
  return emptyDraft();
}

const textOf = (spell: PcSpell | undefined) => spell?.details?.paragraphs.join("\n\n") ?? "";

const draftFromSpell = (spell: PcSpell): SpellDraft => ({
  name: spell.name,
  source: spell.source ?? "",
  level: String(spell.level),
  availability: spell.availability,
  inSpellbook: spell.inSpellbook === true,
  ritual: spell.ritual === true,
  freeUsePoolId: spell.freeUsePoolId ?? "",
  castingTime: spell.details?.castingTime ?? "",
  text: textOf(spell),
});

const clip = (text: string) => text.slice(0, PC_LIMITS.label);
const richParagraphs = (text: string) => text.split(/\n\s*\n/).map(entry => entry.trim()).filter(entry => entry.length > 0);

/** A catalog price in its largest whole coin: 30000 → "300 GP", 50 → "5 SP". */
const coinPrice = (copper: number) =>
  copper % 100 === 0 ? `${copper / 100} GP` : copper % 10 === 0 ? `${copper / 10} SP` : `${copper} CP`;

/**
 * The material cost a sheet entry shows when casting: the structured price (kept even when the
 * description is blank or names no amount) and whether it is consumed come first, then the
 * description, which alone is shortened so the whole text fits the field.
 */
function materialCostOf(spell: Spell): string | undefined {
  const costly = spell.materialCostCp !== undefined || (!!spell.material && spell.materialConsumed);
  if (!costly) return undefined;
  const notice = [
    spell.materialCostCp !== undefined ? `worth ${coinPrice(spell.materialCostCp)}` : undefined,
    spell.materialConsumed ? "consumed" : undefined,
  ].filter(Boolean).join(", ");
  const description = spell.material?.trim() ?? "";
  if (!description) return notice;
  if (!notice) return clip(description);
  const prefix = `${notice} — `;
  return prefix + description.slice(0, Math.max(0, PC_LIMITS.label - prefix.length));
}

/**
 * The sheet's own copy of a catalog spell's casting information and rules text, so casting shows
 * concentration and a costly material, and the sheet text works without the index.
 */
export function detailsFromCatalogSpell(spell: Spell): SpellDetails {
  const { v, s, m } = spell.components;
  const components = [v ? "V" : undefined, s ? "S" : undefined, m ? (spell.material ? `M (${spell.material})` : "M") : undefined]
    .filter(Boolean).join(", ");
  const materialCost = materialCostOf(spell);
  return {
    castingTime: clip(spell.castingTime),
    range: clip(spell.range),
    duration: clip(spell.duration),
    ...(spell.concentration ? { concentration: true } : {}),
    components: clip(components),
    ...(materialCost ? { materialCost } : {}),
    paragraphs: richParagraphs(spell.description),
    ...(spell.higherLevels ? { higherLevels: richParagraphs(spell.higherLevels) } : {}),
  };
}

/**
 * The entry for a draft. Fields this form does not edit (ability, overrides, note, range/duration,
 * material cost, higher-level text) are kept from `base`; casting time and rules text update only
 * when changed.
 */
function spellFromDraft(draft: SpellDraft, base?: PcSpell, catalog?: SpellDetails): PcSpell | { error: string } {
  const level = Number(draft.level);
  if (!draft.name.trim()) return { error: "Enter the spell's name." };
  if (!Number.isInteger(level) || level < 0 || level > 9) return { error: "Spell level must be 0 to 9." };
  const kept: Partial<PcSpell> = { ...base };
  for (const key of ["source", "inSpellbook", "ritual", "freeUsePoolId", "details"] as const) delete kept[key];
  const start = base?.details ?? catalog;
  const paragraphs = textParagraphs(draft.text);
  const castingTime = clip(draft.castingTime.trim());
  const textChanged = draft.text !== textOf(base);
  const castingTimeChanged = castingTime !== (start?.castingTime ?? "");
  const details = !textChanged && !castingTimeChanged ? start
    : start ? { ...start, ...(castingTimeChanged ? { castingTime } : {}), ...(textChanged ? { paragraphs } : {}) }
      : (paragraphs.length > 0 || castingTime) ? { castingTime, range: "", duration: "", components: "", paragraphs } : undefined;
  return {
    ...kept,
    id: base?.id ?? (newLocalId("spell") as PcSpellId),
    name: draft.name.trim(),
    level,
    availability: level === 0 ? "learned" : draft.availability,
    ...(draft.source.trim() ? { source: draft.source.trim() } : {}),
    ...(level > 0 && draft.inSpellbook ? { inSpellbook: true } : {}),
    ...(draft.ritual ? { ritual: true } : {}),
    ...(draft.freeUsePoolId ? { freeUsePoolId: draft.freeUsePoolId as PcSpell["freeUsePoolId"] } : {}),
    ...(details ? { details } : {}),
    // The save would link it by name; linking it here lets the draft's school mark count it.
    ...(draft.catalogSpellId !== undefined ? { spellId: draft.catalogSpellId } : {}),
  };
}

// ─── Rebasing the draft onto the latest sheet ─────────────────────────────────

type Resolution = "mine" | "theirs";

/** An entry or source both this draft and another save changed differently. */
export type SpellListConflict = { id: string; label: string; mine: string; theirs: string };

const changeOf = (base: unknown, side: unknown) => (side === undefined ? "removed it" : base === undefined ? "added it" : "changed it");
const sourceMeta = (source: PcSpellSource) => ({ ...source, spells: undefined });

/** A build save can link a spell by name and book, or drop stale magic on a rename.
 * Carry just those server changes into both sides of the draft before the three-way merge. */
function savedSpellLinks(sent: PcSpellSource[], saved: PcSpellSource[]) {
  const byId = new Map(saved.flatMap(source => source.spells.map(spell => [spell.id, spell] as const)));
  const links = new Map<PcSpellId, PcSpell>();
  for (const source of sent) {
    for (const spell of source.spells) {
      const next = byId.get(spell.id);
      if (!next || (spell.spellId === next.spellId && spell.magic === next.magic)) continue;
      if (sameJson({ ...spell, spellId: next.spellId, magic: next.magic }, next)) links.set(spell.id, next);
    }
  }
  const update = (spell: PcSpell) => {
    const linked = links.get(spell.id);
    return linked ? { ...spell, spellId: linked.spellId, magic: linked.magic } : spell;
  };
  const updateSources = (list: PcSpellSource[]) => list.map(source => ({ ...source, spells: source.spells.map(update) }));
  return { update, updateSources };
}

/**
 * A three-way merge of the spell lists: `base` is the list the draft was made from, `mine` the draft
 * and `theirs` the latest sheet's. Each side's edits apply per source and per spell entry; where both
 * changed the same one differently, `resolutions` (by conflict id) decides, or it is reported.
 */
function rebaseSpellSources(
  base: PcSpellSource[], mine: PcSpellSource[], theirs: PcSpellSource[], resolutions: Record<string, Resolution> = {},
): { merged: PcSpellSource[]; conflicts: SpellListConflict[] } {
  const conflicts: SpellListConflict[] = [];
  const pick = <T,>(id: string, label: string, b: T | undefined, m: T | undefined, t: T | undefined): T | undefined => {
    if (sameJson(m, b)) return t;
    if (sameJson(t, b) || sameJson(m, t)) return m;
    if (resolutions[id]) return resolutions[id] === "mine" ? m : t;
    conflicts.push({ id, label, mine: changeOf(b, m), theirs: changeOf(b, t) });
    return m;
  };
  const byId = <T extends { id: string }>(list: T[], id: string) => list.find(entry => entry.id === id);
  const order = <T extends { id: string }>(first: T[], second: T[]) =>
    [...first.map(entry => entry.id), ...second.map(entry => entry.id).filter(id => !first.some(entry => entry.id === id))];

  const merged = order(theirs, mine).flatMap((id): PcSpellSource[] => {
    const b = byId(base, id);
    const m = byId(mine, id);
    const t = byId(theirs, id);
    const name = (m ?? t ?? b)!.origin.name;
    if (!m || !t || !b) return [pick(`source:${id}`, name, b, m, t)].filter((entry): entry is PcSpellSource => entry !== undefined);
    const meta = pick(`source:${id}`, name, sourceMeta(b), sourceMeta(m), sourceMeta(t))!;
    const spells = order(t.spells, m.spells).flatMap(spellId => {
      const entry = (list: PcSpell[]) => list.find(spell => spell.id === spellId);
      const label = `${(entry(m.spells) ?? entry(t.spells) ?? entry(b.spells))!.name} (${name})`;
      const kept = pick(`spell:${id}:${spellId}`, label, entry(b.spells), entry(m.spells), entry(t.spells));
      return kept ? [kept] : [];
    });
    return [{ ...meta, spells }];
  });
  return { merged, conflicts };
}

/** Explicit choices for entries both sides changed: nothing is applied until each one has an answer. */
function ConflictResolver({ conflicts, onResolve }: { conflicts: SpellListConflict[]; onResolve: (choices: Record<string, Resolution>) => void }) {
  const [choices, setChoices] = useState<Record<string, Resolution>>({});
  const baseId = useId();
  const decided = conflicts.every(conflict => choices[conflict.id]);
  return (
    <fieldset className={styles.fieldset}>
      <legend>Changed elsewhere too</legend>
      <p className={styles.muted}>Another save changed these entries after you started. Choose which version to keep; your other edits are kept.</p>
      {conflicts.map((conflict, index) => (
        <div key={conflict.id} role="radiogroup" aria-label={conflict.label} className={styles.field}>
          <strong>{conflict.label}</strong>
          <label className={styles.checkRow}>
            <input type="radio" name={`${baseId}-${index}`} checked={choices[conflict.id] === "mine"} onChange={() => setChoices({ ...choices, [conflict.id]: "mine" })} />
            Keep my version (you {conflict.mine})
          </label>
          <label className={styles.checkRow}>
            <input type="radio" name={`${baseId}-${index}`} checked={choices[conflict.id] === "theirs"} onChange={() => setChoices({ ...choices, [conflict.id]: "theirs" })} />
            Keep the sheet&apos;s version (it {conflict.theirs})
          </label>
        </div>
      ))}
      <Button size="sm" variant="primary" disabled={!decided} onClick={() => onResolve(choices)}>Apply these choices</Button>
    </fieldset>
  );
}

const spellOptionLabel = (spell: SpellSummary) =>
  `${spell.name} (${spell.level === 0 ? "cantrip" : `level ${spell.level}`}, ${spell.source})`;

/**
 * Quick search over the visible catalog spells, through the catalog seam (never the global spell
 * index, so a spell hidden from this viewer is not offered). Picking one fills the draft.
 */
function CatalogSpellLookup({ onChoose, focusOnMount, list }: {
  onChoose: (spell: SpellSummary) => void;
  focusOnMount?: boolean;
  /** The class list the search starts on, with "All spells" to leave it. */
  list?: ReturnType<typeof classSpellList>;
}) {
  const catalog = usePcCatalogAdapter();
  const [q, setQ] = useState("");
  const [allSpells, setAllSpells] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const result = catalog?.useSpellSearch(
    { q: q.trim(), limit: 10, ...(allSpells ? {} : list) },
    { enabled: !!catalog && q.trim().length > 0 },
  );
  useEffect(() => {
    if (focusOnMount) inputRef.current?.focus();
  }, [focusOnMount]);
  if (!catalog || !result) return null;
  const spells = result.status === "ready" ? result.data ?? [] : [];
  const options = spells.map(spell => ({ value: String(spell.id), label: spellOptionLabel(spell) }));
  return (
    <div className={styles.lookup}>
      <ComboboxInput
        aria-label="Find a catalog spell"
        placeholder="Search the catalog by spell name…"
        inputRef={inputRef}
        value={q}
        options={options}
        onChange={setQ}
        onPick={value => {
          const chosen = spells.find(spell => String(spell.id) === value);
          if (!chosen) return;
          onChoose(chosen);
          setQ("");
        }}
      />
      {list && (
        <label className={styles.inlineCheck}>
          <input type="checkbox" checked={allSpells} onChange={event => setAllSpells(event.target.checked)} />
          All spells, not only the class's list
        </label>
      )}
      {q.trim() && result.status === "error" && <p className={styles.error}>Could not search spells. <button type="button" className={styles.linkButton} onClick={result.retry}>Retry</button></p>}
      {q.trim() && result.status === "ready" && spells.length === 0 && <p className={styles.muted}>No visible spell matches. Switch to Custom to add a homebrew spell.</p>}
    </div>
  );
}

/** Compact options for a catalog spell pick (availability, spellbook, ritual, free casts). */
function CatalogOptionsFields({ draft, onChange, pools }: {
  draft: SpellDraft; onChange: (draft: SpellDraft) => void; pools: { id: string; label: string }[];
}) {
  const ids = { availability: useId(), free: useId() };
  const set = (patch: Partial<SpellDraft>) => onChange({ ...draft, ...patch });
  return (
    <div className={styles.fieldRow}>
      <div className={styles.field}>
        <label htmlFor={ids.availability}>Availability</label>
        <select id={ids.availability} value={draft.availability} onChange={event => set({ availability: event.target.value as PcSpell["availability"] })}>
          {(Object.keys(AVAILABILITY_LABELS) as PcSpell["availability"][]).map(entry => (
            <option key={entry} value={entry}>{AVAILABILITY_LABELS[entry]}</option>
          ))}
        </select>
      </div>
      <div className={styles.field}>
        <label htmlFor={ids.free}>Free casts from</label>
        <select id={ids.free} value={draft.freeUsePoolId} onChange={event => set({ freeUsePoolId: event.target.value })}>
          <option value="">No free casts</option>
          {pools.map(pool => <option key={pool.id} value={pool.id}>{pool.label}</option>)}
        </select>
      </div>
      <div className={styles.checks}>
        <label className={styles.checkRow}>
          <input type="checkbox" checked={draft.inSpellbook} onChange={event => set({ inSpellbook: event.target.checked })} />
          In spellbook
        </label>
        <label className={styles.checkRow}>
          <input type="checkbox" checked={draft.ritual} onChange={event => set({ ritual: event.target.checked })} />
          Ritual
        </label>
      </div>
    </div>
  );
}

/** Structured fields for adding a custom spell or editing an existing entry directly (no hidden disclosure). */
function CustomSpellFields({ draft, onChange, pools, focusName }: {
  draft: SpellDraft; onChange: (draft: SpellDraft) => void; pools: { id: string; label: string }[]; focusName?: boolean;
}) {
  const ids = { name: useId(), source: useId(), level: useId(), availability: useId(), castingTime: useId(), free: useId(), text: useId() };
  const nameRef = useRef<HTMLInputElement>(null);
  const set = (patch: Partial<SpellDraft>) => onChange({ ...draft, ...patch });
  useEffect(() => {
    if (focusName) nameRef.current?.focus();
  }, [focusName]);
  return (
    <>
      <div className={styles.fieldRow}>
        <div className={styles.field}>
          <label htmlFor={ids.name}>Spell name</label>
          <input ref={nameRef} id={ids.name} value={draft.name} onChange={event => set({ name: event.target.value })} />
        </div>
        <div className={`${styles.field} ${styles.narrowField}`}>
          <label htmlFor={ids.level}>Spell level</label>
          <input id={ids.level} type="number" min={0} max={9} step={1} value={draft.level} onChange={event => set({ level: event.target.value })} />
        </div>
        <div className={styles.field}>
          <label htmlFor={ids.castingTime}>Casting time</label>
          <input id={ids.castingTime} placeholder="e.g. 1 action, 1 bonus action" value={draft.castingTime} onChange={event => set({ castingTime: event.target.value })} />
        </div>
        <div className={styles.field}>
          <label htmlFor={ids.availability}>Availability</label>
          <select id={ids.availability} value={draft.availability} onChange={event => set({ availability: event.target.value as PcSpell["availability"] })}>
            {(Object.keys(AVAILABILITY_LABELS) as PcSpell["availability"][]).map(entry => (
              <option key={entry} value={entry}>{AVAILABILITY_LABELS[entry]}</option>
            ))}
          </select>
        </div>
      </div>
      <div className={styles.fieldRow}>
        <div className={styles.field}>
          <label htmlFor={ids.source}>Book</label>
          <input id={ids.source} placeholder="Optional" value={draft.source} onChange={event => set({ source: event.target.value })} />
        </div>
        <div className={styles.field}>
          <label htmlFor={ids.free}>Free casts from</label>
          <select id={ids.free} value={draft.freeUsePoolId} onChange={event => set({ freeUsePoolId: event.target.value })}>
            <option value="">No free casts</option>
            {pools.map(pool => <option key={pool.id} value={pool.id}>{pool.label}</option>)}
          </select>
        </div>
        <div className={styles.checks}>
          <label className={styles.checkRow}>
            <input type="checkbox" checked={draft.inSpellbook} onChange={event => set({ inSpellbook: event.target.checked })} />
            In spellbook
          </label>
          <label className={styles.checkRow}>
            <input type="checkbox" checked={draft.ritual} onChange={event => set({ ritual: event.target.checked })} />
            Ritual
          </label>
        </div>
      </div>
      <div className={styles.field}>
        <label htmlFor={ids.text}>Rules text</label>
        <textarea id={ids.text} rows={3} value={draft.text} onChange={event => set({ text: event.target.value })} />
      </div>
    </>
  );
}

const CUSTOM_SOURCE = "__custom__";

/**
 * The inline form for one entry. `original` is the entry it was opened from (its comparison base when
 * the list changes underneath it) and `sourceMeta` that entry's source, so a kept draft can be put
 * back if another save removed it.
 */
type InlineEdit = {
  sourceId: PcSpellSourceId;
  spellId: PcSpellId;
  draft: SpellDraft;
  original: PcSpell;
  sourceMeta: Omit<PcSpellSource, "spells">;
};

type AddPanelState = {
  target: string;
  mode: AddMode;
};

const INLINE_CONFLICT = "inline-edit";

/**
 * Adds, edits and removes spell entries per granting source, or under a new custom source with its
 * casting ability (surfaces U10), saved as one revisioned build change. Add panels open right at
 * the top of their source (never jumping to the bottom), with separate Catalog and Custom flows.
 */
export function SpellListEditor({ onClose }: { onClose: () => void }) {
  const { sheet } = usePcSheetAdapter();
  const catalog = usePcCatalogAdapter();
  const save = useBuildSave();
  const submission = useDraftSubmission();
  const [saving, setSaving] = useState(false);
  const ids = { customName: useId(), customAbility: useId(), customClass: useId(), schools: useId() };
  const saveRef = useRef<HTMLButtonElement>(null);
  const [base, setBase] = useState(() => ({ revision: sheet.revisions.build, sources: sheet.build.spellSources }));
  const [sources, setSources] = useState<PcSpellSource[]>(() => sheet.build.spellSources);
  const [resolutions, setResolutions] = useState<Record<string, Resolution>>({});
  const [rebased, setRebased] = useState(false);
  /** Which source has its top-mounted add panel open, and whether it is in Catalog or Custom flow. */
  const [addPanel, setAddPanel] = useState<AddPanelState | null>(null);
  const [customName, setCustomName] = useState("");
  const [customAbility, setCustomAbility] = useState<PcAbility>("int");
  /** A new source for a class casts with the class's ability and slots (design §6). */
  const [customClassId, setCustomClassId] = useState<PcClassId | "">("");
  const classListOf = (classId: PcClassId | undefined) =>
    classId === undefined ? undefined : classSpellList(sheet.build, sheet.build.classes.find(entry => entry.id === classId));
  const [adding, setAdding] = useState<SpellDraft>(emptyDraft);
  const [editing, setEditing] = useState<InlineEdit | null>(null);
  const [filterQuery, setFilterQuery] = useState("");
  const [error, setError] = useState<string>();
  const pools = sheet.build.pools.filter(pool => !sheet.ranger?.reserved.includes(pool.id)).map(pool => ({ id: pool.id, label: pool.label }));
  const picked = catalog?.useSpellDetail(adding.catalogSpellId ?? null);
  const needle = filterQuery.trim().toLowerCase();

  // The sheet moved on: carry the draft's edits over to the latest list once every overlap is decided.
  const stale = sheet.revisions.build !== base.revision;
  // A watch can arrive before this opening's reply. Wait to learn which base to merge
  // against: the submitted list on success, or the original list on rejection.
  const rebase = stale && !saving ? rebaseSpellSources(base.sources, sources, sheet.build.spellSources, resolutions) : null;
  if (rebase && rebase.conflicts.length === 0) {
    setBase({ revision: sheet.revisions.build, sources: sheet.build.spellSources });
    setSources(rebase.merged);
    setResolutions({});
    setRebased(rebased || !sameJson(base.sources, sheet.build.spellSources));
  }
  const inlineEntry = editing ? sources.find(source => source.id === editing.sourceId)?.spells.find(spell => spell.id === editing.spellId) : undefined;
  const inlineMoved = !!editing && !stale && !sameJson(inlineEntry, editing.original);
  const inlineTouched = !!editing && !sameJson(editing.draft, draftFromSpell(editing.original));
  if (editing && inlineMoved && !inlineTouched) {
    setEditing(inlineEntry ? { ...editing, original: inlineEntry, draft: draftFromSpell(inlineEntry) } : null);
  }
  const inlineConflict: SpellListConflict | null = editing && inlineMoved && inlineTouched
    ? { id: INLINE_CONFLICT, label: `${editing.original.name} (${editing.sourceMeta.origin.name})`, mine: "changed it", theirs: inlineEntry ? "changed it" : "removed it" }
    : null;
  const conflicts = rebase?.conflicts ?? (inlineConflict ? [inlineConflict] : []);

  const resolveInline = (choice: Resolution) => {
    if (!editing) return;
    if (choice === "theirs") {
      setEditing(inlineEntry ? { ...editing, original: inlineEntry, draft: draftFromSpell(inlineEntry) } : null);
      return;
    }
    if (inlineEntry) {
      setEditing({ ...editing, original: inlineEntry });
      return;
    }
    const restored = sources.some(source => source.id === editing.sourceId)
      ? sources.map(source => (source.id === editing.sourceId ? { ...source, spells: [...source.spells, editing.original] } : source))
      : [...sources, { ...editing.sourceMeta, spells: [editing.original] }];
    setSources(restored);
  };

  const focusSave = useRef(false);
  useEffect(() => {
    if (!focusSave.current || stale) return;
    focusSave.current = false;
    saveRef.current?.focus();
  });

  const changeSources = (next: PcSpellSource[]) => {
    submission.changed();
    setSources(next);
  };

  const openAddPanel = (target: string, mode: AddMode, source?: PcSpellSource) => {
    submission.changed();
    if (addPanel?.target === target && addPanel.mode === mode) {
      setAddPanel(null);
      setAdding(emptyDraft());
      setCustomName("");
      setError(undefined);
      return;
    }
    setAddPanel({ target, mode });
    setAdding(draftForSource(source));
    setError(undefined);
  };

  const closeAddPanel = () => {
    setAddPanel(null);
    setAdding(emptyDraft());
    setCustomName("");
    setError(undefined);
  };

  const addSpell = () => {
    if (!addPanel) return;
    if (addPanel.mode === "catalog" && adding.catalogSpellId === undefined) {
      setError("Pick a spell from the catalog first, or switch to Custom.");
      return;
    }
    if (adding.catalogSpellId !== undefined && picked?.status !== "ready") {
      setError(picked?.status === "error" ? "Could not load the catalog spell's details." : "Still loading the catalog spell's details.");
      return;
    }
    const spell = spellFromDraft(adding, undefined, picked?.data ? detailsFromCatalogSpell(picked.data) : undefined);
    if ("error" in spell) {
      setError(spell.error);
      return;
    }
    if (addPanel.target === CUSTOM_SOURCE) {
      if (!customName.trim()) {
        setError("Name the custom source.");
        return;
      }
      const source: PcSpellSource = {
        id: newLocalId("source") as PcSpellSourceId, origin: { name: customName.trim() },
        ...(customClassId ? { classId: customClassId } : { ability: customAbility }), spells: [spell],
      };
      changeSources([...sources, source]);
      setAddPanel({ target: source.id, mode: addPanel.mode });
      setCustomName("");
      setAdding(draftForSource(source));
    } else {
      const targetSource = sources.find(source => source.id === addPanel.target);
      changeSources(sources.map(source => (source.id === addPanel.target ? { ...source, spells: [...source.spells, spell] } : source)));
      setAdding(draftForSource(targetSource));
    }
    setError(undefined);
  };

  const saveEdit = () => {
    if (!editing || inlineConflict) return;
    const spell = spellFromDraft(editing.draft, inlineEntry ?? editing.original);
    if ("error" in spell) {
      setError(spell.error);
      return;
    }
    changeSources(sources.map(source => (source.id === editing.sourceId
      ? { ...source, spells: source.spells.map(entry => (entry.id === editing.spellId ? spell : entry)) }
      : source)));
    setEditing(null);
    setError(undefined);
  };

  const remove = (sourceId: PcSpellSourceId, spellId: PcSpellId) =>
    changeSources(sources.map(source => (source.id === sourceId ? { ...source, spells: source.spells.filter(spell => spell.id !== spellId) } : source)));

  const submit = async () => {
    if (save.command.locked || stale || inlineConflict) return;
    const isCurrent = submission.begin();
    setSaving(true);
    const kept = new Set(sources.flatMap(source => source.spells.map(spell => `${source.id}:${spell.id}`)));
    const outcome = await save.save(build => ({
      ...build,
      spellSources: sources,
      // An attack that casts a removed spell goes with it.
      attacks: build.attacks.filter(attack => attack.roll.kind !== "spell" || kept.has(`${attack.roll.sourceId}:${attack.roll.spellId}`)),
    }), { describe: () => "Spell list saved." });
    setSaving(false);
    if (outcome?.kind !== "ok") return;
    if (isCurrent()) {
      onClose();
      return;
    }
    // An undo made during the save is a change relative to what we sent, even when
    // it matches the original list. A closed editor's local state is gone already.
    const { update, updateSources } = savedSpellLinks(sources, outcome.sheet.build.spellSources);
    setBase({ revision: base.revision, sources: updateSources(sources) });
    setSources(updateSources);
    setEditing(edit => edit && { ...edit, original: update(edit.original) });
  };

  const renderAddPanel = (name: string, mode: AddMode, headerExtra?: ReactNode) => (
    <fieldset className={styles.addDrawer}>
      <legend className="visually-hidden">{mode === "catalog" ? `Add a catalog spell to ${name}` : `Add a custom spell to ${name}`}</legend>
      <div className={styles.addDrawerHeader}>
        <strong className={styles.addDrawerTitle}>
          {mode === "catalog" ? `Add from catalog · ${name}` : `Add custom spell · ${name}`}
        </strong>
        {addPanel && (
          <div className={styles.segmented} role="group" aria-label="Add mode">
            {catalog && (
              <button
                type="button"
                className={styles.segment}
                aria-pressed={mode === "catalog"}
                onClick={() => {
                  submission.changed();
                  const targetSource = sources.find(source => source.id === addPanel.target);
                  setAddPanel({ ...addPanel, mode: "catalog" });
                  setAdding(draftForSource(targetSource));
                  setError(undefined);
                }}
              >
                Catalog
              </button>
            )}
            <button
              type="button"
              className={styles.segment}
              aria-pressed={mode === "custom"}
              onClick={() => {
                submission.changed();
                const targetSource = sources.find(source => source.id === addPanel.target);
                setAddPanel({ ...addPanel, mode: "custom" });
                setAdding(draftForSource(targetSource));
                setError(undefined);
              }}
            >
              Custom
            </button>
          </div>
        )}
      </div>
      {headerExtra}
      {mode === "catalog" ? (
        <>
          <CatalogSpellLookup
            focusOnMount={addPanel?.target !== CUSTOM_SOURCE}
            list={classListOf(addPanel?.target === CUSTOM_SOURCE
              ? customClassId || undefined : sources.find(source => source.id === addPanel?.target)?.classId)}
            onChoose={spell => {
              submission.changed();
              setAdding({
                ...adding,
                name: spell.name,
                source: spell.source,
                level: String(spell.level),
                ritual: spell.ritual,
                castingTime: spell.castingTime,
                catalogSpellId: spell.id,
              });
            }}
          />
          {adding.catalogSpellId !== undefined && (
            <p className={styles.picked}>
              <MicroBadge tone="accent">Catalog</MicroBadge>
              <span>{adding.name}</span>
              <span className={styles.muted}>{adding.level === "0" ? "Cantrip" : `Level ${adding.level}`}{adding.source ? ` · ${adding.source}` : ""}</span>
            </p>
          )}
          <CatalogOptionsFields draft={adding} onChange={setAdding} pools={pools} />
          {adding.catalogSpellId !== undefined && picked?.status === "error" && (
            <p className={styles.error}>Could not load the catalog spell&apos;s details. <button type="button" className={styles.linkButton} onClick={picked.retry}>Retry</button></p>
          )}
        </>
      ) : (
        <CustomSpellFields
          draft={adding}
          onChange={setAdding}
          pools={pools}
          focusName={addPanel?.target !== CUSTOM_SOURCE}
        />
      )}
      <div className={styles.actions}>
        <Button size="sm" variant="primary" onClick={addSpell}>
          {mode === "catalog" ? "Add to list" : "Add custom spell"}
        </Button>
        <Button size="sm" variant="ghost" onClick={closeAddPanel}>Done adding</Button>
      </div>
    </fieldset>
  );

  return (
    <section className={styles.editor} aria-label="Edit spell list" onChangeCapture={submission.changed}>
      <div className={styles.editorTopBar}>
        <input
          type="search"
          className={styles.editorSearch}
          aria-label="Filter spells in editor"
          placeholder="Filter spells to edit or remove…"
          value={filterQuery}
          onChange={event => setFilterQuery(event.target.value)}
        />
        <Button
          size="sm"
          variant="ghost"
          aria-pressed={addPanel?.target === CUSTOM_SOURCE}
          onClick={() => openAddPanel(CUSTOM_SOURCE, catalog ? "catalog" : "custom")}
        >
          + Add custom source
        </Button>
      </div>
      <div className={styles.editorBody}>
        {addPanel?.target === CUSTOM_SOURCE && renderAddPanel("a new custom source", addPanel.mode, (
          <div className={styles.fieldRow}>
            <div className={styles.field}>
              <label htmlFor={ids.customName}>Custom source name</label>
              <input id={ids.customName} value={customName} onChange={event => setCustomName(event.target.value)} />
            </div>
            {sheet.build.classes.length > 0 && (
              <div className={styles.field}>
                <label htmlFor={ids.customClass}>For class</label>
                <select id={ids.customClass} value={customClassId} onChange={event => setCustomClassId(event.target.value as PcClassId | "")}>
                  <option value="">None</option>
                  {sheet.build.classes.map(entry => <option key={entry.id} value={entry.id}>{entry.origin.name}</option>)}
                </select>
              </div>
            )}
            {!customClassId && (
              <div className={`${styles.field} ${styles.narrowField}`}>
                <label htmlFor={ids.customAbility}>Casting ability</label>
                <select id={ids.customAbility} value={customAbility} onChange={event => setCustomAbility(event.target.value as PcAbility)}>
                  {ABILITIES.map(entry => <option key={entry} value={entry}>{entry.toUpperCase()}</option>)}
                </select>
              </div>
            )}
          </div>
        ))}
        {sources.map(source => {
          const matching = source.spells.filter(spell =>
            !needle
            || spell.name.toLowerCase().includes(needle)
            || (editing?.sourceId === source.id && editing.spellId === spell.id),
          );
          const levels = [...new Set(matching.map(spell => spell.level))].sort((a, b) => a - b);
          const catalogOpen = addPanel?.target === source.id && addPanel.mode === "catalog";
          const customOpen = addPanel?.target === source.id && addPanel.mode === "custom";
          const schoolMarkId = `${ids.schools}-${source.id}`;
          return (
            <div key={source.id} className={styles.editorSource}>
              <div className={styles.editorHeading}>
                <div className={styles.sourceTitleRow}>
                  <h4 className={styles.editorSourceName}>{source.origin.name}</h4>
                  <span className={styles.count}>{source.spells.length}</span>
                </div>
                <div className={styles.editorSourceActions}>
                  {catalog && (
                    <Button
                      size="sm"
                      variant={catalogOpen ? "secondary" : "ghost"}
                      aria-label={`Add catalog spell to ${source.origin.name}`}
                      aria-describedby={schoolMarkId}
                      aria-pressed={catalogOpen}
                      icon={<MdAdd aria-hidden="true" />}
                      onClick={() => openAddPanel(source.id, "catalog", source)}
                    >
                      Catalog
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant={customOpen ? "secondary" : "ghost"}
                    aria-label={`Add custom spell to ${source.origin.name}`}
                    aria-describedby={schoolMarkId}
                    aria-pressed={customOpen}
                    icon={<MdAdd aria-hidden="true" />}
                    onClick={() => openAddPanel(source.id, "custom", source)}
                  >
                    Custom
                  </Button>
                </div>
              </div>
              <SchoolMark id={schoolMarkId} build={{ ...sheet.build, spellSources: sources }} source={source} className={styles.schoolMark} />
              {addPanel?.target === source.id && renderAddPanel(source.origin.name, addPanel.mode)}
              {source.spells.length === 0 ? <p className={styles.muted}>No spells.</p> : matching.length === 0 ? <p className={styles.muted}>No matching spells.</p> : (
                <div className={styles.editorLevels}>
                  {levels.map(level => {
                    const groupSpells = matching.filter(spell => spell.level === level);
                    return (
                      <div key={level} className={styles.editorLevelGroup}>
                        <h5 className={styles.subheading}>{level === 0 ? "Cantrips" : `Level ${level}`}</h5>
                        <ul className={styles.plainList}>
                          {groupSpells.map(spell => (
                            <li key={spell.id} className={styles.editorRow}>
                              {spell.binding ? (
                                <span className={styles.entry}>
                                  <span className={styles.entryName}>{spell.name}</span>
                                  <span className={styles.muted}>Granted by {source.origin.name}</span>
                                </span>
                              ) : editing?.sourceId === source.id && editing.spellId === spell.id ? (
                                <div className={styles.editorForm}>
                                  <CustomSpellFields draft={editing.draft} onChange={draft => setEditing({ ...editing, draft })} pools={pools} />
                                  <div className={styles.actions}>
                                    <Button size="sm" variant="primary" disabled={!!inlineConflict} onClick={saveEdit}>Apply</Button>
                                    <Button size="sm" onClick={() => setEditing(null)}>Cancel</Button>
                                  </div>
                                </div>
                              ) : (
                                <>
                                  <span className={styles.entry}>
                                    <span className={styles.entryName}>{spell.name}</span>
                                    <span className={styles.muted}>
                                      {AVAILABILITY_LABELS[spell.availability]}
                                      {spell.inSpellbook ? " · Spellbook" : ""}
                                      {spell.ritual ? " · Ritual" : ""}
                                    </span>
                                  </span>
                                  <span className={styles.actions}>
                                    <Button
                                      size="sm"
                                      variant="ghost"
                                      iconOnly
                                      icon={<MdEdit aria-hidden="true" />}
                                      aria-label={`Edit ${spell.name}`}
                                      title={`Edit ${spell.name}`}
                                      onClick={() => {
                                        submission.changed();
                                        setEditing({ sourceId: source.id, spellId: spell.id, draft: draftFromSpell(spell), original: spell, sourceMeta: sourceMeta(source) });
                                      }}
                                    />
                                    <Button
                                      size="sm"
                                      variant="danger-ghost"
                                      iconOnly
                                      icon={<MdDeleteOutline aria-hidden="true" />}
                                      aria-label={`Remove ${spell.name}`}
                                      title={`Remove ${spell.name}`}
                                      onClick={() => remove(source.id, spell.id)}
                                    />
                                  </span>
                                </>
                              )}
                            </li>
                          ))}
                        </ul>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div className={styles.editorFooter}>
        {error && <p className={styles.error} role="alert">{error}</p>}
        {conflicts.length > 0 && (
          <ConflictResolver
            key={conflicts.map(conflict => conflict.id).join(" ")}
            conflicts={conflicts}
            onResolve={({ [INLINE_CONFLICT]: inline, ...choices }) => {
              if (inline) {
                resolveInline(inline);
                return;
              }
              setResolutions({ ...resolutions, ...choices });
              focusSave.current = true;
            }}
          />
        )}
        {rebased && conflicts.length === 0 && (
          <p className={styles.muted} role="status">The spell list changed elsewhere. Your edits now apply to the latest list.</p>
        )}
        <CommandNote command={save.command} />
        {save.localIssues.length > 0 && (
          <ul className={styles.error} role="alert">{save.localIssues.map((issue, index) => <li key={index}>{issue.message}</li>)}</ul>
        )}
        <div className={styles.actions}>
          <Button ref={saveRef} variant="primary" disabled={save.command.locked || stale || !!inlineConflict} loading={save.command.pending} onClick={() => void submit()}>Save spell list</Button>
          <Button onClick={onClose}>Close editor</Button>
        </div>
      </div>
    </section>
  );
}
