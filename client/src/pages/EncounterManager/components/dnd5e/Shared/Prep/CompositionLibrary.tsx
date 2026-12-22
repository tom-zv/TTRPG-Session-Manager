import { createPortal } from "react-dom";
import { FiBook } from "react-icons/fi";
import { encounterNameError } from "src/pages/EncounterManager/encounterName.js";
import { useLayoutEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { CompositionDefinition, CompositionMember, EncounterComposition, StartingEffect } from "shared/DTO/encounterLibrary.js";
import type { LibraryEffect } from "shared/DTO/effects/library.js";
import type { EffectOverrides, EffectRules } from "shared/DTO/effects/types.js";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import { resolveEffectSnapshot } from "shared/domain/dnd5e/effects/spec.js";
import { rollNpcInitiative, rollPrepHp } from "shared/domain/encounters/dnd5e/combat/prep.js";
import { effectAnchors } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import { Button } from "src/components/Button/Button.js";
import { readAgain } from "src/api/query/useCampaignQueries.js";
import { ConfirmDialog } from "src/components/ConfirmDialog/ConfirmDialog.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { useEffects } from "src/pages/Compendium/api/query/useEffectQueries.js";
import { TrackingFields } from "src/pages/Compendium/components/effects/TrackingFields.js";
import { useLibrary, useLibraryWrite, usePendingComposition } from "src/pages/EncounterManager/api/dnd5e/encounters/libraryApi.js";
import { ENCOUNTER_KEYS } from "src/pages/EncounterManager/api/dnd5e/encounters/query/keys.js";
import { usePrepTemplates } from "src/pages/EncounterManager/api/dnd5e/encounters/prepApi.js";
import type { PrepActions } from "src/pages/EncounterManager/services/dnd5e/Actions/PrepActions.js";
import styles from "./CompositionLibrary.module.css";

interface Scope {
  campaignId: number;
  userId: number;
}
interface Board extends Scope {
  encounter: DnD5eEncounter;
  prep: Pick<PrepActions, "applyComposition">;
  disabled: boolean;
  afterApply?: () => void;
}

// The header stays mounted for one GM and board while a join or template read completes.
export function SetupLibrary({ encounter, ...props }: Omit<Board, "encounter"> & {
  encounter: DnD5eEncounter | null;
  /** Where the button goes when the host places it elsewhere; null while that place is not ready. */
  slot?: HTMLElement | null;
}) {
  const [held, setHeld] = useState(encounter);
  if (encounter && encounter !== held) setHeld(encounter);
  const board = encounter ?? held;
  return board && <BoardLibrary {...props} encounter={board} disabled={props.disabled || !encounter} />;
}

export function BoardLibrary(props: Board & { slot?: HTMLElement | null }) {
  const { pending, remember } = usePendingComposition(props.userId, props.campaignId);
  const resume = !props.afterApply && pending?.encounterId === props.encounter.id ? pending : null;
  const [open, setOpen] = useState(!!resume);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const client = useQueryClient();
  const untouched = props.encounter.version === 0 && !props.encounter.entities.length;

  async function apply() {
    if (!resume || busy || failed || props.disabled || !untouched) return;
    setBusy(true);
    try {
      if (await props.prep.applyComposition(0, { id: resume.id, revision: resume.revision })) {
        if (remember(null)) setOpen(false);
        void readAgain(client, { queryKey: ENCOUNTER_KEYS.campaignSummaries(props.userId, props.campaignId) });
      } else setFailed(true);
    } catch { setFailed(true); }
    finally { setBusy(false); }
  }

  // In the roster strip the study calls it Library, and on an empty board Open library.
  const place = props.slot?.dataset.slot;
  const button = <Button disabled={props.disabled} onClick={() => setOpen(true)}
    aria-label={place === "strip" && !resume ? "Encounter library" : undefined}>
    {resume ? "Resume creation" : place ? <><FiBook aria-hidden="true" /> {place === "strip" ? "Library" : "Open library"}</> : "Encounter library"}
  </Button>;

  // Only the button moves: the open dialog and its review stay here.
  return <>
    {props.slot === undefined ? button : props.slot && createPortal(button, props.slot)}
    {open && (resume
      ? <Dialog isOpen title="Finish encounter setup" onClose={() => !busy && setOpen(false)}>
        <p>{props.encounter.name} · encounter #{props.encounter.id} · version {props.encounter.version}</p>
        <p>Reviewed composition #{resume.id} · revision {resume.revision}</p>
        {!untouched ? <p role="status">This board has changed. Check the roster. Nothing will be applied again.</p>
          : failed ? <p role="alert">Application unconfirmed. Exit and rejoin this encounter before retrying. If the composition changed, keep this board and review the latest entry in the library.</p>
          : <Button variant="primary" disabled={props.disabled} loading={busy} onClick={() => void apply()}>
            Apply to empty encounter
          </Button>}
        <Button disabled={busy} onClick={() => { remember(null); setOpen(false); }}>Keep current board</Button>
      </Dialog>
      : <CompositionLibrary {...props} board={props} close={() => setOpen(false)} />)}
  </>;
}

interface Props extends Scope {
  close: () => void;
  board?: Board;
  create?: (row: EncounterComposition, name: string) => Promise<void>;
}

type Editor = { mode: "edit" | "duplicate" | "use"; row: EncounterComposition } | { mode: "save" };

export function CompositionLibrary({ campaignId, userId, close, board, create }: Props) {
  const [scope, setScope] = useState<number | null>(campaignId);
  const [editor, setEditor] = useState<Editor>();
  const [deleting, setDeleting] = useState<EncounterComposition>();
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const list = useLibrary(userId, scope);
  const write = useLibraryWrite();
  const client = useQueryClient();
  const locked = busy || write.isPending;
  // A join or board update can interrupt the library preflight before dispatch.
  const preflight = useRef(0);
  useLayoutEffect(() => () => { preflight.current++; }, [board?.disabled, board?.encounter.version]);
  function finish(message: string) {
    setEditor(undefined);
    setNotice(message);
    write.reset();
  }
  const selected = editor && "row" in editor ? editor.row : undefined;
  const current = list.data?.find(row => row.id === selected?.id);
  const stale = !!selected && (!current || current.revision !== selected.revision || (editor?.mode !== "edit" && current.changed !== selected.changed));

  async function apply(row: EncounterComposition, name: string, version?: number) {
    setBusy(true);
    try {
      const opening = preflight.current;
      const refreshed = await list.refetch();
      if (opening !== preflight.current) {
        setNotice("Board interrupted. Review the current board before applying.");
        return;
      }
      if (refreshed.isError || !refreshed.data?.some(r => r.id === row.id && r.revision === row.revision && !r.changed)) {
        setNotice("Unavailable or changed. Review the current library before use.");
      } else if (create) await create(row, name);
      else if (board && version !== undefined && await board.prep.applyComposition(version, { id: row.id, revision: row.revision })) {
        void readAgain(client, { queryKey: ENCOUNTER_KEYS.campaignSummaries(userId, campaignId) });
        close();
        board.afterApply?.();
      } else setNotice("Application unconfirmed. Check the roster and references before retrying.");
    } catch { setNotice("Application interrupted. Check the board before retrying."); }
    finally { setBusy(false); }
  }

  return <Dialog isOpen title="Encounter library" onClose={() => !locked && close()}>
    <div className={styles.library}>
      <div className={styles.row}>
        {editor ? <Button disabled={locked} onClick={() => finish("")}>Back to library</Button> : <>
          <label>Browse<select value={scope ?? ""} onChange={event => {
            setScope(Number(event.target.value) || null);
            finish("");
          }}>
            <option value={campaignId}>Campaign and global</option><option value="">Global only</option>
          </select></label>
          <Button disabled={list.isFetching} onClick={() => void list.refetch()}>Refresh</Button>
          {board && <Button variant="primary" disabled={board.disabled} onClick={() => {
            finish("");
            setEditor({ mode: "save" });
          }}>Save from roster</Button>}
        </>}
      </div>
      {board?.disabled && <p role="status">Waiting for the board. Your draft is still here.</p>}
      {notice && <p role="status">{notice}</p>}
      {write.error && <p role="alert">{write.error.message}</p>}
      {list.error && <p role="alert">{list.error.message} <Button onClick={() => void list.refetch()}>Retry</Button></p>}
      {editor ? <>
        {stale && !list.isFetching && <p role="alert">{current
          ? "This entry changed. Current revision " + current.revision + ". Review it before continuing."
          : "This entry is no longer available."}</p>}
        <EditorForm {...{ campaignId, userId, editor, board, apply }} disabled={locked || !!board?.disabled || list.isFetching || !!list.error || (stale && (!current || editor.mode !== "edit"))}
          fork={stale && !!current && editor.mode === "edit"}
          save={async command => {
            const saved = await write.mutateAsync(command);
            if (saved) {
              setScope(saved.campaignId ?? scope);
              finish("Saved " + saved.name + " · revision " + saved.revision);
            }
          }} />
      </> : list.isFetching ? <p role="status">Loading library…</p> : !list.error && <>
        {!list.data?.length && <p>No saved compositions. Open a board and save a squad or full encounter from its roster.</p>}
        {list.data?.map(row => <article key={row.id} className={styles.card}>
          <strong>{row.name}</strong>
          <span>{row.kind === "template" ? "Full encounter" : "Squad"} · {row.campaignId === null ? "Global" : "Campaign"}
            {" · "}revision {row.revision} · {row.members.length} members · {row.effects?.length ?? 0} effects</span>
          {!!row.tags?.length && <small>{row.tags.join(" · ")}</small>}
          {row.changed && <p>References changed. Review and save before use.</p>}
          <div className={styles.row}>
            {(["use", "edit", "duplicate"] as const).map(mode => <Button key={mode}
              disabled={locked || (mode !== "edit" && row.changed)}
              onClick={() => { finish(""); setEditor({ mode, row }); }}>
              {mode === "use" ? board ? "Add to board" : "Create encounter" : mode === "duplicate" ? "Duplicate"
                : row.changed ? "Review references" : "Edit"}
            </Button>)}
            <Button variant="danger-ghost" disabled={locked || board?.disabled} onClick={() => setDeleting(row)}>Delete</Button>
          </div>
        </article>)}
      </>}
      {deleting && !board?.disabled && <ConfirmDialog isOpen title="Delete composition?" message={deleting.name} danger confirmLabel="Delete"
        onCancel={() => setDeleting(undefined)} onConfirm={() => {
          setDeleting(undefined);
          write.mutate({ action: "delete", campaignId: deleting.campaignId, id: deleting.id,
            input: { revision: deleting.revision } }, { onSuccess: () => finish("Composition deleted.") });
        }} />}
    </div>
  </Dialog>;
}

type Member = { key: string; label: string };
interface EditorProps extends Scope {
  fork: boolean;
  editor: Editor;
  board?: Board;
  disabled: boolean;
  apply: (row: EncounterComposition, name: string, version?: number) => Promise<void>;
  save: (command: Parameters<ReturnType<typeof useLibraryWrite>["mutate"]>[0]) => Promise<void>;
}

function EditorForm({ fork, campaignId, userId, editor, board, disabled, save, apply }: EditorProps) {
  const { mode } = editor;
  const row = "row" in editor ? editor.row : undefined;
  const [name, setName] = useState((row?.name ?? board?.encounter.name ?? "") + (mode === "duplicate" ? " copy" : ""));
  const [kind, setKind] = useState<CompositionDefinition["kind"]>("template");
  const [destination, setDestination] = useState(row ? row.campaignId : campaignId);
  const [version, setVersion] = useState(board?.encounter.version);
  const [selected, setSelected] = useState<number[]>([]);
  const [initiative, setInitiative] = useState(false);
  const [members, setMembers] = useState(row?.members ?? []);
  const [groups, setGroups] = useState(row?.groups ?? []);
  const [effects, setEffects] = useState(row?.effects ?? []);
  const [error, setError] = useState("");
  const prep = usePrepTemplates(campaignId, userId);
  const presets = useEffects({ campaignId: destination, userId, isGm: true });
  const roster = board?.encounter.entities.filter(m => !m.inGrave) ?? [];
  const selection = roster.map((m, i) => ({
    instanceId: m.instanceId, key: "m" + m.instanceId, label: (i + 1) + " · " + (m.privateLabel || m.displayName || m.name),
  }));
  const chosen = selection.filter(m => kind === "template" || selected.includes(m.instanceId));
  const options = row ? members.map((m, i) => ({ key: m.key, label: (i + 1) + " · " + (m.privateLabel || m.displayName || m.templateName) })) : chosen;
  const stale = (mode === "save" || mode === "use") && version !== board?.encounter.version;
  // The preset list only checks references to presets. A composition without any never waits on it.
  const usesPresets = effects.some(e => e.type === "preset");
  const loading = prep.isFetching || (usesPresets && presets.isFetching);
  const readonly = mode === "duplicate" || mode === "use";
  const choices = members.map(m => {
    const current = prep.data?.find(t => t.templateId === m.templateId);
    const group = groups.find(g => g.key === m.groupKey);
    const canRollHp = current && rollPrepHp(current, () => 1) !== null;
    const canRollTurn = rollNpcInitiative(current, () => 1) !== null;
    const turn = group?.rollerKey === m.key ? group.initiative : m.initiative;
    const issue = m.hp === "roll" && !canRollHp ? "Unsupported formula. Edit this entry and choose average or fixed HP."
      : turn === "roll" && !canRollTurn ? "Initiative roll unavailable. Edit this entry and choose fixed or unset."
      : undefined;
    return { current, group, canRollHp, canRollTurn, issue };
  });
  const invalidPolicy = choices.some(choice => choice.issue);
  const drift = choices.some(({ current }, i) => !current || current.name !== members[i].templateName || current.role !== members[i].role)
    || effects.some(e => e.type === "preset" && !presets.data?.some(p => p.id === e.presetId && p.revision === e.revision));

  const creating = mode === "use" && !board;
  const nameError = creating ? encounterNameError(name) : "";

  async function submit() {
    setError("");
    if (nameError || disabled || stale || loading || drift || invalidPolicy) return;
    if (!options.length || options.length > 100) return setError("Choose between 1 and 100 members.");
    const issue = validateEffects(effects, options, presets.data ?? []);
    if (issue) return setError(issue);
    try {
      if (mode === "use" && row) await apply(row, name.trim(), version);
      if (mode === "duplicate" && row) await save({ action: "duplicate", campaignId: row.campaignId, id: row.id,
        input: { revision: row.revision, name: name.trim(), destinationCampaignId: destination } });
      if (mode === "save" && board && version !== undefined) await save({ action: "create", campaignId: destination,
        input: { name: name.trim(), kind, effects, selection: {
          encounterId: board.encounter.id, expectedVersion: version, includeInitiative: initiative,
          members: chosen.map(({ key, instanceId }) => ({ key, instanceId })),
        } } });
      if (mode === "edit" && row) {
        if (fork) {
          await save({ action: "create", campaignId: row.campaignId,
            input: { kind: row.kind, name: name.trim(), tags: row.tags, members, groups, effects } });
          return;
        }
        const patch: Partial<CompositionDefinition> = {};
        if (name.trim() !== row.name) patch.name = name.trim();
        if (members !== row.members) patch.members = members;
        if (groups !== row.groups && (row.groups || groups.length)) patch.groups = groups;
        if (effects !== row.effects && (row.effects || effects.length)) patch.effects = effects;
        if (!Object.keys(patch).length) return setError("No changes to save.");
        await save({ action: "edit", campaignId: row.campaignId, id: row.id, input: { revision: row.revision, patch } });
      }
    } catch {
      // A source may have changed while this draft was open.
      void prep.refetch();
      void presets.refetch();
    }
  }
  return <form onSubmit={event => { event.preventDefault(); void submit(); }}>
    <fieldset className={styles.stack} disabled={disabled || board?.disabled}>
      <div className={styles.row}>
        {mode === "use" && board ? <strong>{name}</strong> : <label>{mode === "use" ? "Encounter name" : "Composition name"}
          <input required maxLength={creating ? undefined : 128} value={name} onChange={e => setName(e.target.value)} /></label>}
        {creating && <small>Players see this name when you press Start.</small>}
        {nameError && <p role="alert">{nameError}</p>}
        {mode === "save" && <label>Save as<select value={kind} onChange={e => setKind(e.target.value === "template" ? "template" : "squad")}>
          <option value="template">Full encounter</option><option value="squad">Squad</option>
        </select></label>}
        {(mode === "save" || mode === "duplicate") && <label>Destination<select value={destination ?? ""}
          onChange={e => setDestination(Number(e.target.value) || null)}>
          <option value={campaignId}>This campaign</option><option value="">Global</option>
        </select></label>}
        {row && <small>#{row.id} · revision {row.revision}</small>}
      </div>
      {mode === "save" && <>
        <p>Save placement, groups and labels. Include entered initiative if needed. Live effects and damage stay behind.</p>
        {!selection.length && <p>Add members before saving a composition.</p>}
        {selection.map(({ instanceId, label }, i) => <label key={instanceId}>
          <input type="checkbox" disabled={kind === "template"} checked={kind === "template" || selected.includes(instanceId)}
            onChange={e => setSelected(e.target.checked ? [...selected, instanceId] : selected.filter(id => id !== instanceId))} />
          {label} · {roster[i].inReserve ? "Reserve" : "Active"} {roster[i].hidden && "· Hidden"}
        </label>)}
        <label><input type="checkbox" checked={initiative} onChange={e => setInitiative(e.target.checked)} /> Include entered initiative</label>
      </>}
      {loading && <p>Checking references…</p>}
      {(prep.error || (usesPresets && presets.error)) && <p role="alert">Could not check references.
        <Button onClick={() => { void prep.refetch(); if (usesPresets) void presets.refetch(); }}>Retry</Button></p>}
      {members.map((m, i) => {
        const { current, group, canRollHp, canRollTurn, issue } = choices[i];
        const change = (patch: Partial<CompositionMember>) => setMembers(members.map(item => item === m ? { ...item, ...patch } : item));
        return <div key={m.key} className={styles.card}>
          <strong>{i + 1} · {m.templateName} ({m.role}) {group && "· " + group.name + (group.rollerKey === m.key ? " · roller" : "")}</strong>
          {!loading && (!current ? <p role="alert">Template unavailable.</p>
            : (current.role !== m.role || current.name !== m.templateName) && <p>Now {current.name} ({current.role}){" "}
              {!readonly && <Button onClick={() => change({ templateName: current.name, role: current.role, hp: current.role === "pc" ? undefined : m.hp })}>Accept current template</Button>}
            </p>)}
          {!loading && issue && <p role="alert">{issue}</p>}
          {readonly ? <span>{m.displayName || "Automatic name"} {m.privateLabel} · {m.affiliation ?? "enemy"}
            {" · "}{m.inReserve ? "Reserve" : "Active"}{m.hidden && " · Hidden"} · HP {m.role === "pc" ? "carry" : m.hp ?? "average"}
            {" · Initiative "}{group?.initiative ?? m.initiative ?? "unset"}</span>
            : <>
              <div className={styles.row}>
                <label>Public name<input placeholder="Automatic" value={m.displayName ?? ""} onChange={e => change({ displayName: e.target.value || undefined })} /></label>
                <label>Private label<input value={m.privateLabel ?? ""} onChange={e => change({ privateLabel: e.target.value || undefined })} /></label>
                <label><input type="checkbox" checked={!!m.hidden} onChange={e => change({ hidden: e.target.checked })} /> Hidden</label>
                <label><input type="checkbox" checked={!!m.inReserve} onChange={e => setMembers(members.map(item =>
                  item === m || (group && item.groupKey === group.key) ? { ...item, inReserve: e.target.checked } : item))} />
                  {group ? "Reserve group" : "Reserve"}</label>
              </div>
              <div className={styles.row}>
                {m.role !== "pc" && <Policy rollable={!!canRollHp} label="HP" value={m.hp} change={hp => change({ hp })} />}
                {group ? group.rollerKey === m.key && <Policy rollable={canRollTurn} label="Group initiative" value={group.initiative}
                  change={value => setGroups(groups.map(g => g === group ? { ...g, initiative: value } : g))} />
                  : <Policy rollable={canRollTurn} label="Initiative" value={m.initiative} change={value => change({ initiative: value })} />}
              </div>
            </>}
        </div>;
      })}
      <strong>Starting effects</strong>
      {effects.map((effect, i) => <EffectEditor key={i} effect={effect} members={options} presets={presets.data ?? []}
        readonly={readonly} change={next => setEffects(effects.map(item => item === effect ? next : item))}
        remove={() => setEffects(effects.filter(item => item !== effect))} />)}
      {!readonly && <Button onClick={() => setEffects([...effects, { type: "manual", name: "", source: "manual", targets: [] }])}>
        Add starting effect
      </Button>}
      {stale && <Button onClick={() => setVersion(board?.encounter.version)}>Board changed · review current version</Button>}
      {drift && !loading && <p role="alert">Review changed references before continuing.</p>}
      {error && <p role="alert">{error}</p>}
      <Button variant="primary" type="submit" disabled={!!nameError || !name.trim() || stale || drift || invalidPolicy || loading || !!prep.error || (usesPresets && !!presets.error)}>
        {mode === "use" ? board ? "Apply composition" : "Create and review setup"
          : mode === "duplicate" ? "Save duplicate" : fork ? "Save draft as a new copy" : "Save composition"}
      </Button>
    </fieldset>
  </form>;
}

function Policy({ label, value, change, rollable }: {
  rollable: boolean;
  label: string; value: CompositionMember["hp"]; change: (value: CompositionMember["initiative"]) => void;
}) {
  const hp = label === "HP";
  return <>
    <label>{label}<select value={typeof value === "number" ? "fixed" : value === "roll" ? "roll" : ""}
      onChange={e => change(e.target.value === "fixed" ? hp ? 1 : 0 : e.target.value === "roll" ? "roll" : undefined)}>
      <option value="">{hp ? "Average" : "Unset"}</option><option value="roll" disabled={!rollable}>Roll</option><option value="fixed">Fixed</option>
    </select></label>
    {typeof value === "number" && <label>Fixed {label}<input type="number" required min={hp ? 1 : undefined}
      value={value} onChange={e => change(Number(e.target.value))} /></label>}
  </>;
}

function validateEffects(effects: StartingEffect[], members: Member[], presets: LibraryEffect[]) {
  const concentrating = new Set<string>();
  for (const effect of effects) {
    const source = typeof effect.source === "object" ? effect.source.key : undefined;
    if (source && !members.some(m => m.key === source)) return "Select an included member as the source.";
    if (!effect.targets.length || effect.targets.some(t => !members.some(m => m.key === t.key))) {
      return "Select included members for every effect target.";
    }
    const preset = effect.type === "manual" ? { name: effect.name } : presets.find(p => p.id === effect.presetId)?.preset;
    const variantKey = effect.type === "preset" ? effect.variantKey : undefined;
    let linked = false;
    // The shared clock exists even when every target replaces its duration.
    for (const target of [undefined, ...effect.targets]) {
      const overrides = { ...effect.overrides, ...target?.overrides };
      const result = resolveEffectSnapshot(preset, { variantKey, overrides });
      if (!result.ok) return result.issues[0].message;
      const { duration, conditions, saves, concentration } = result.value;
      if (effectAnchors(result.value).length) return "Choose only source or target turns.";
      if (conditions.some(c => c.name === "exhaustion")) return "Track exhaustion separately.";
      if (effect.type === "manual" && overrides.saves?.some(s => s.dc.kind !== "manual" && s.dc.kind !== "fixed")) {
        return "Use manual or fixed DCs for manual effects.";
      }
      if (!source && duration.kind !== "manual" && duration.anchor === "source") return "Choose a member for the source clock.";
      if (!target) continue;
      if (!source && (concentration || saves.some(s => s.anchor === "source"))) return "Choose a member for concentration or source saves.";
      linked ||= concentration;
    }
    if (source && linked) {
      if (concentrating.has(source)) return "A member can concentrate on only one starting effect.";
      concentrating.add(source);
    }
  }
}

function EffectEditor({ effect, members, presets, readonly, change, remove }: {
  effect: StartingEffect; members: Member[]; presets: LibraryEffect[]; readonly: boolean;
  change: (next: StartingEffect) => void; remove: () => void;
}) {
  const preset = effect.type === "preset" ? presets.find(p => p.id === effect.presetId) : undefined;
  const variant = effect.type === "preset" ? preset?.preset.variants?.find(v => v.key === effect.variantKey) : undefined;
  const base = { ...preset?.preset, ...variant?.rules };
  const { source, targets, overrides } = effect;
  const memberName = (key: string) => members.find(m => m.key === key)?.label ?? "Excluded member";
  const title = effect.type === "manual" ? effect.name : preset?.preset.name ?? "Unavailable preset";
  if (readonly) return <div className={styles.card}>
    <strong>{title} {variant?.name}</strong>
    <span>{typeof source === "object" ? memberName(source.key) : source} → {targets.map(t => memberName(t.key)).join(", ")}</span>
  </div>;
  return <fieldset className={styles.card}>
    <legend>{title || "New effect"}</legend>
    <div className={styles.row}>
      <label>Effect preset<select value={effect.type === "preset" ? effect.presetId : ""} onChange={e => {
        const row = presets.find(p => p.id === Number(e.target.value));
        change(row ? { type: "preset", presetId: row.id, revision: row.revision, source, targets, overrides }
          : { type: "manual", name: "", source, targets, overrides });
      }}>
        <option value="">Manual</option>
        {presets.map(p => <option key={p.id} value={p.id}>{p.preset.name} · #{p.id}</option>)}
      </select></label>
      {effect.type === "manual" ? <label>Effect name<input required maxLength={128} value={effect.name}
        onChange={e => change({ ...effect, name: e.target.value })} /></label> : <>
        {preset && effect.revision !== preset.revision && <Button onClick={() => change({ ...effect, revision: preset.revision })}>
          Accept revision {preset.revision} (was {effect.revision})
        </Button>}
        <label>Variant<select value={effect.variantKey ?? ""} onChange={e => change({ ...effect, variantKey: e.target.value || undefined })}>
          <option value="">Default</option>
          {effect.variantKey && !variant && <option disabled value={effect.variantKey}>Unavailable</option>}
          {preset?.preset.variants?.map(v => <option key={v.key} value={v.key}>{v.name}</option>)}
        </select></label>
      </>}
      <label>Effect source<select value={typeof source === "object" ? "member:" + source.key : source} onChange={e => {
        const value = e.target.value;
        change({ ...effect, source: value === "manual" || value === "environment" ? value : { key: value.slice(7) } });
      }}>
        <option value="manual">Manual</option><option value="environment">Environment</option>
        {typeof source === "object" && !members.some(m => m.key === source.key) &&
          <option disabled value={"member:" + source.key}>Excluded member</option>}
        {members.map(m => <option key={m.key} value={"member:" + m.key}>{m.label}</option>)}
      </select></label>
    </div>
    <details><summary>Shared tracking</summary>
      <Rules base={base} overrides={overrides} change={next => change({ ...effect, overrides: next })} />
    </details>
    <strong>Targets</strong>
    {members.map(member => {
      const target = targets.find(t => t.key === member.key);
      return <div key={member.key}>
        <label><input type="checkbox" checked={!!target} onChange={() => change({ ...effect, targets: target
          ? targets.filter(t => t !== target) : [...targets, { key: member.key }] })} />{member.label}</label>
        {target && <details><summary>Tracking for {member.label}</summary>
          <Rules base={{ ...base, ...overrides }} overrides={target.overrides} change={next =>
            change({ ...effect, targets: targets.map(t => t === target ? { ...t, overrides: next } : t) })} />
        </details>}
      </div>;
    })}
    {targets.some(t => !members.some(m => m.key === t.key)) && <Button onClick={() =>
      change({ ...effect, targets: targets.filter(t => members.some(m => m.key === t.key)) })}>Remove excluded targets</Button>}
    <Button variant="danger-ghost" onClick={remove}>Remove effect</Button>
  </fieldset>;
}

function Rules({ base, overrides = {}, change }: {
  base: EffectOverrides; overrides?: EffectOverrides; change: (next: EffectOverrides) => void;
}) {
  const suppressed = overrides.suppress ?? base.suppress ?? [];
  function update(delta: EffectRules) {
    const next = { ...overrides, ...delta };
    if ("conditions" in delta && suppressed.length) {
      const kept = suppressed.filter(name => (delta.conditions ?? base.conditions)?.some(c => c.name === name));
      if (kept.length !== suppressed.length) next.suppress = kept;
    }
    // Returning to base removes the override before shared and target rules merge.
    change(Object.fromEntries(Object.entries(next).filter(([, value]) => value !== undefined)));
  }
  return <>
    <TrackingFields base={{ ...base, reference: base.reference ?? undefined }}
      rules={{ ...overrides, reference: overrides.reference ?? undefined }} change={update} />
    {suppressed.length > 0 && <Button onClick={() => change({ ...overrides, suppress: [] })}>
      Clear condition suppression ({suppressed.join(", ")})
    </Button>}
  </>;
}
