import { useId, useState } from "react";
import type { PcAbility, PcSpellGrant, PcSpellGrantId, PcSpellSource, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import type { SpellSummary } from "shared/domain/dnd5e/spell.js";
import { Button } from "src/components/Button/Button.js";
import { usePcSheetAdapter } from "../adapter.js";
import { usePcCatalogAdapter } from "../catalogAdapter.js";
import { CommandNote } from "../CommandNote.js";
import { newLocalId, useBuildSave } from "../features/buildChanges.js";
import { textParagraphs } from "../features/LocalFeatureForm.js";
import styles from "./SpellsTab.module.css";

const ABILITIES: PcAbility[] = ["int", "wis", "cha", "str", "dex", "con"];
const AVAILABILITY_LABELS: Record<PcSpellGrant["availability"], string> = {
  learned: "Known",
  preparable: "Can be prepared",
  alwaysPrepared: "Always prepared",
};

type SpellDraft = {
  name: string;
  source: string;
  level: string;
  availability: PcSpellGrant["availability"];
  inSpellbook: boolean;
  ritual: boolean;
  freeUsePoolId: string;
  text: string;
};

const emptyDraft = (): SpellDraft => ({
  name: "", source: "", level: "1", availability: "learned", inSpellbook: false, ritual: false, freeUsePoolId: "", text: "",
});

const draftFromSpell = (spell: PcSpellGrant): SpellDraft => ({
  name: spell.name,
  source: spell.source ?? "",
  level: String(spell.level),
  availability: spell.availability,
  inSpellbook: spell.inSpellbook === true,
  ritual: spell.ritual === true,
  freeUsePoolId: spell.freeUsePoolId ?? "",
  text: spell.details?.paragraphs.join("\n\n") ?? "",
});

function spellFromDraft(draft: SpellDraft, base?: PcSpellGrant): PcSpellGrant | { error: string } {
  const level = Number(draft.level);
  if (!draft.name.trim()) return { error: "Enter the spell's name." };
  if (!Number.isInteger(level) || level < 0 || level > 9) return { error: "Spell level must be 0 to 9." };
  const paragraphs = textParagraphs(draft.text);
  // Fields this form owns are rebuilt from the draft; others (ability, overrides, note) are kept.
  const kept: Partial<PcSpellGrant> = { ...base };
  for (const key of ["source", "inSpellbook", "ritual", "freeUsePoolId", "details"] as const) delete kept[key];
  return {
    ...kept,
    id: base?.id ?? (newLocalId("spell") as PcSpellGrantId),
    name: draft.name.trim(),
    level,
    availability: draft.availability,
    ...(draft.source.trim() ? { source: draft.source.trim() } : {}),
    ...(draft.inSpellbook ? { inSpellbook: true } : {}),
    ...(draft.ritual ? { ritual: true } : {}),
    ...(draft.freeUsePoolId ? { freeUsePoolId: draft.freeUsePoolId as PcSpellGrant["freeUsePoolId"] } : {}),
    // Manual rules text is the sheet's own copy; catalog spells read their card from the index.
    ...(paragraphs.length > 0
      ? { details: { castingTime: base?.details?.castingTime ?? "", range: base?.details?.range ?? "", duration: base?.details?.duration ?? "", components: base?.details?.components ?? "", ...(base?.details?.concentration ? { concentration: true } : {}), paragraphs } }
      : {}),
  };
}

/** Visible catalog spells by name, through the catalog seam. */
function CatalogSpellLookup({ onChoose }: { onChoose: (spell: SpellSummary) => void }) {
  const catalog = usePcCatalogAdapter();
  const [q, setQ] = useState("");
  const inputId = useId();
  const result = catalog?.useSpellSearch({ q: q.trim(), limit: 10 }, { enabled: !!catalog && q.trim().length > 0 });
  if (!catalog || !result) return null;
  return (
    <div className={styles.lookup}>
      <label htmlFor={inputId}>Find a catalog spell</label>
      <input id={inputId} type="search" value={q} onChange={event => setQ(event.target.value)} />
      {q.trim() && result.status === "error" && <p className={styles.error}>Could not search spells. <button type="button" className={styles.linkButton} onClick={result.retry}>Retry</button></p>}
      {q.trim() && result.status === "ready" && (
        <ul className={styles.lookupResults} aria-label="Catalog spells">
          {(result.data ?? []).map(spell => (
            <li key={spell.id}>
              <button type="button" className={styles.linkButton} onClick={() => { onChoose(spell); setQ(""); }}>
                Use {spell.name} <span className={styles.muted}>({spell.level === 0 ? "cantrip" : `level ${spell.level}`}, {spell.source})</span>
              </button>
            </li>
          ))}
          {(result.data ?? []).length === 0 && <li className={styles.muted}>No visible spell matches.</li>}
        </ul>
      )}
    </div>
  );
}

function SpellFields({ draft, onChange, pools }: { draft: SpellDraft; onChange: (draft: SpellDraft) => void; pools: { id: string; label: string }[] }) {
  const ids = { name: useId(), source: useId(), level: useId(), availability: useId(), free: useId(), text: useId() };
  const set = (patch: Partial<SpellDraft>) => onChange({ ...draft, ...patch });
  return (
    <>
      <div className={styles.fieldRow}>
        <div className={styles.field}>
          <label htmlFor={ids.name}>Spell name</label>
          <input id={ids.name} value={draft.name} onChange={event => set({ name: event.target.value })} />
        </div>
        <div className={styles.field}>
          <label htmlFor={ids.level}>Spell level</label>
          <input id={ids.level} type="number" min={0} max={9} step={1} value={draft.level} onChange={event => set({ level: event.target.value })} />
        </div>
        <div className={styles.field}>
          <label htmlFor={ids.source}>Book</label>
          <input id={ids.source} value={draft.source} onChange={event => set({ source: event.target.value })} />
        </div>
        <div className={styles.field}>
          <label htmlFor={ids.availability}>Availability</label>
          <select id={ids.availability} value={draft.availability} onChange={event => set({ availability: event.target.value as PcSpellGrant["availability"] })}>
            {(Object.keys(AVAILABILITY_LABELS) as PcSpellGrant["availability"][]).map(entry => (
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
      <div className={styles.field}>
        <label htmlFor={ids.text}>Rules text (optional for catalog spells)</label>
        <textarea id={ids.text} rows={3} value={draft.text} onChange={event => set({ text: event.target.value })} />
      </div>
    </>
  );
}

const CUSTOM_SOURCE = "__custom__";

/**
 * Adds, edits and removes spell entries per granting source, or under a new custom source with its
 * casting ability (surfaces U10). The whole list is saved as one revisioned build change; the draft
 * stays after a rejection or conflict so nothing typed is lost.
 */
export function SpellListEditor({ onClose }: { onClose: () => void }) {
  const { sheet } = usePcSheetAdapter();
  const save = useBuildSave();
  const ids = { source: useId(), customName: useId(), customAbility: useId() };
  const [sources, setSources] = useState<PcSpellSource[]>(() => sheet.build.spellSources);
  const [target, setTarget] = useState<string>(() => sheet.build.spellSources[0]?.id ?? CUSTOM_SOURCE);
  const [customName, setCustomName] = useState("");
  const [customAbility, setCustomAbility] = useState<PcAbility>("int");
  const [adding, setAdding] = useState<SpellDraft>(emptyDraft);
  const [editing, setEditing] = useState<{ sourceId: PcSpellSourceId; spellId: PcSpellGrantId; draft: SpellDraft } | null>(null);
  const [error, setError] = useState<string>();
  const pools = sheet.build.pools.map(pool => ({ id: pool.id, label: pool.label }));

  const addSpell = () => {
    const spell = spellFromDraft(adding);
    if ("error" in spell) {
      setError(spell.error);
      return;
    }
    if (target === CUSTOM_SOURCE) {
      if (!customName.trim()) {
        setError("Name the custom source.");
        return;
      }
      const source: PcSpellSource = { id: newLocalId("source") as PcSpellSourceId, origin: { name: customName.trim() }, ability: customAbility, spells: [spell] };
      setSources([...sources, source]);
      setTarget(source.id);
      setCustomName("");
    } else {
      setSources(sources.map(source => (source.id === target ? { ...source, spells: [...source.spells, spell] } : source)));
    }
    setError(undefined);
    setAdding(emptyDraft());
  };

  const saveEdit = () => {
    if (!editing) return;
    const base = sources.find(source => source.id === editing.sourceId)?.spells.find(spell => spell.id === editing.spellId);
    const spell = spellFromDraft(editing.draft, base);
    if ("error" in spell) {
      setError(spell.error);
      return;
    }
    setSources(sources.map(source => (source.id === editing.sourceId
      ? { ...source, spells: source.spells.map(entry => (entry.id === editing.spellId ? spell : entry)) }
      : source)));
    setEditing(null);
    setError(undefined);
  };

  const remove = (sourceId: PcSpellSourceId, spellId: PcSpellGrantId) =>
    setSources(sources.map(source => (source.id === sourceId ? { ...source, spells: source.spells.filter(spell => spell.id !== spellId) } : source)));

  const submit = async () => {
    const kept = new Set(sources.flatMap(source => source.spells.map(spell => `${source.id}:${spell.id}`)));
    const outcome = await save.save(build => ({
      ...build,
      spellSources: sources,
      // An attack that casts a removed spell goes with it.
      attacks: build.attacks.filter(attack => attack.roll.kind !== "spell" || kept.has(`${attack.roll.sourceId}:${attack.roll.spellId}`)),
    }), { describe: () => "Spell list saved." });
    if (outcome?.kind === "ok") onClose();
  };

  return (
    <section className={styles.editor} aria-label="Edit spell list">
      {sources.map(source => (
        <div key={source.id} className={styles.editorSource}>
          <h4 className={styles.subheading}>{source.origin.name}</h4>
          {source.spells.length === 0 ? <p className={styles.muted}>No spells.</p> : (
            <ul className={styles.plainList}>
              {source.spells.map(spell => (
                <li key={spell.id} className={styles.editorRow}>
                  {editing?.sourceId === source.id && editing.spellId === spell.id ? (
                    <div className={styles.editorForm}>
                      <SpellFields draft={editing.draft} onChange={draft => setEditing({ ...editing, draft })} pools={pools} />
                      <div className={styles.actions}>
                        <Button size="sm" variant="primary" onClick={saveEdit}>Apply</Button>
                        <Button size="sm" onClick={() => setEditing(null)}>Cancel</Button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <span>{spell.name} <span className={styles.muted}>{spell.level === 0 ? "Cantrip" : `Level ${spell.level}`} · {AVAILABILITY_LABELS[spell.availability]}</span></span>
                      <span className={styles.actions}>
                        <Button size="sm" onClick={() => setEditing({ sourceId: source.id, spellId: spell.id, draft: draftFromSpell(spell) })}>Edit {spell.name}</Button>
                        <Button size="sm" variant="danger-ghost" onClick={() => remove(source.id, spell.id)}>Remove {spell.name}</Button>
                      </span>
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      ))}
      <fieldset className={styles.fieldset}>
        <legend>Add a spell</legend>
        <div className={styles.fieldRow}>
          <div className={styles.field}>
            <label htmlFor={ids.source}>Granted by</label>
            <select id={ids.source} value={target} onChange={event => setTarget(event.target.value)}>
              {sources.map(source => <option key={source.id} value={source.id}>{source.origin.name}</option>)}
              <option value={CUSTOM_SOURCE}>New custom source…</option>
            </select>
          </div>
          {target === CUSTOM_SOURCE && (
            <>
              <div className={styles.field}>
                <label htmlFor={ids.customName}>Custom source name</label>
                <input id={ids.customName} value={customName} onChange={event => setCustomName(event.target.value)} />
              </div>
              <div className={styles.field}>
                <label htmlFor={ids.customAbility}>Casting ability</label>
                <select id={ids.customAbility} value={customAbility} onChange={event => setCustomAbility(event.target.value as PcAbility)}>
                  {ABILITIES.map(entry => <option key={entry} value={entry}>{entry.toUpperCase()}</option>)}
                </select>
              </div>
            </>
          )}
        </div>
        <CatalogSpellLookup
          onChoose={spell => setAdding({ ...adding, name: spell.name, source: spell.source, level: String(spell.level), ritual: spell.ritual })}
        />
        <SpellFields draft={adding} onChange={setAdding} pools={pools} />
        <Button size="sm" onClick={addSpell}>Add to list</Button>
      </fieldset>
      {error && <p className={styles.error} role="alert">{error}</p>}
      <CommandNote command={save.command} />
      {save.localIssues.length > 0 && (
        <ul className={styles.error} role="alert">{save.localIssues.map((issue, index) => <li key={index}>{issue.message}</li>)}</ul>
      )}
      <div className={styles.actions}>
        <Button variant="primary" disabled={save.command.locked} loading={save.command.pending} onClick={() => void submit()}>Save spell list</Button>
        <Button onClick={onClose}>Close editor</Button>
      </div>
    </section>
  );
}
