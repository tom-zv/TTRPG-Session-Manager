import { useQuery } from "@tanstack/react-query";
import { useId, useRef, useState, type FC, type KeyboardEvent } from "react";
import { FiArrowDown, FiArrowUp, FiTrash2 } from "react-icons/fi";
import { validateAction } from "shared/domain/notes/actionMarker.js";
import type { NoteAction, NoteEffect, NoteEffectType } from "shared/domain/notes/types.js";
import { useCampaignScope } from "src/app/contexts/CampaignSelectionContext.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { ComboboxInput } from "src/components/FormControls/ComboboxInput.js";
import { useDnD5eEncounterSummaries } from "src/pages/EncounterManager/api/dnd5e/encounters/query/useDnD5eEncounterQueries.js";
import { useGetCollectionsOfType } from "src/pages/SoundManager/api/collections/useCollectionQueries.js";
import { getAllAudioFiles } from "src/pages/SoundManager/api/files/fileApi.js";
import { NOTE_KEYS } from "../../api/query/keys.js";
import styles from "./ActionDialog.module.css";

interface ActionDialogProps {
  isOpen: boolean;
  initial?: NoteAction;
  labelOptional?: boolean;
  onSave: (action: NoteAction) => void;
  onClose: () => void;
}

const EFFECT_TYPES: Record<NoteEffectType, { name: string; plural: string }> = {
  playlist: { name: "Playlist", plural: "playlists" },
  ambience: { name: "Ambience", plural: "ambiences" },
  sfx: { name: "Sound", plural: "sounds" },
  macro: { name: "Macro", plural: "macros" },
  encounter: { name: "Encounter", plural: "encounters" },
};

const isEffectType = (value: string): value is NoteEffectType => Object.hasOwn(EFFECT_TYPES, value);

interface EffectRow {
  key: number;
  type: NoteEffectType;
  /** The picked target; null until one is picked. */
  effect: NoteEffect | null;
  /** Playlist only: the 1-based track to start at, as typed. */
  track: string;
}

const emptyRow = (key: number, type: NoteEffectType): EffectRow => ({ key, type, effect: null, track: "" });

function rowOf(effect: NoteEffect, key: number): EffectRow {
  const track = effect.type === "playlist" && effect.trackIndex !== undefined ? String(effect.trackIndex + 1) : "";
  return { key, type: effect.type, effect, track };
}

function effectFor(type: NoteEffectType, id: number): NoteEffect {
  // `dnd5e` is the only system with encounters.
  return type === "encounter" ? { type, system: "dnd5e", id } : { type, id };
}

const isTrack = (track: string) => track === "" || (/^[0-9]+$/.test(track) && Number(track) >= 1);

function withTrack(effect: NoteEffect, track: string): NoteEffect {
  if (effect.type !== "playlist") return effect;
  const { id, type } = effect;
  return track !== "" && isTrack(track) ? { type, id, trackIndex: Number(track) - 1 } : { type, id };
}

interface Catalog {
  /** Undefined until loaded, and while it cannot be read. */
  items?: { id: number; name: string }[];
  loading: boolean;
  error: Error | null;
  unavailable?: string;
}

interface PickerProps {
  type: NoteEffectType;
  selectedId: number | null;
  onPick: (id: number) => void;
}

/** One target field. What is typed only searches; a pick from the list commits an id. */
const Picker: FC<PickerProps & { catalog: Catalog }> = ({ type, selectedId, onPick, catalog }) => {
  const id = useId();
  const container = useRef<HTMLDivElement>(null);
  // Null while no search is under way: the field then shows the selection.
  const [search, setSearch] = useState<string | null>(null);
  const { plural } = EFFECT_TYPES[type];
  const label = "Search " + plural;
  const items = catalog.items ?? [];

  const optionLabel = (item: { id: number; name: string }) =>
    items.filter(other => other.name === item.name).length > 1 ? `${item.name} (#${item.id})` : item.name;
  const selected = items.find(item => item.id === selectedId);
  const current =
    selectedId === null
      ? ""
      : selected
        ? optionLabel(selected)
        : catalog.items ? `#${selectedId} (not found)` : `#${selectedId}`;

  const query = search?.trim().toLowerCase() ?? "";
  const matches = items.filter(item => item.name.toLowerCase().includes(query));

  const showList = () => {
    // The list takes room under its field; bring it into the dialog's visible area.
    requestAnimationFrame(() => {
      container.current?.querySelector('[role="listbox"]')?.scrollIntoView?.({ block: "nearest" });
    });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Escape" || search === null) return;
    // With no matches there is no list for the control to close, and the dialog would close instead.
    event.preventDefault();
    event.stopPropagation();
    setSearch(null);
  };

  const status = catalog.unavailable
    ?? (catalog.error
      ? `Could not load ${plural}: ${catalog.error.message}`
      : catalog.loading
        ? `Loading ${plural}…`
        : catalog.items && matches.length === 0 ? "No matches" : "");

  return (
    // The listeners watch the events of the combobox inside; the div itself is not a control.
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions
    <div
      ref={container}
      className={styles.picker}
      onClick={showList}
      onKeyUp={event => {
        if (event.key === "ArrowDown") showList();
      }}
      // Escape also ends the search when the control closes its list itself.
      onKeyDownCapture={event => {
        if (event.key === "Escape" && matches.length > 0) setSearch(null);
      }}
    >
      <label htmlFor={id}>{label}</label>
      <ComboboxInput
        id={id}
        aria-label={label}
        value={search ?? current}
        options={matches.map(item => ({ value: String(item.id), label: optionLabel(item) }))}
        onChange={value => {
          setSearch(value);
          showList();
        }}
        onPick={value => {
          onPick(Number(value));
          setSearch(null);
        }}
        onBlur={() => setSearch(null)}
        onKeyDown={handleKeyDown}
        clearLabel="Clear search"
      />
      <p role="status" className={styles.status}>{status}</p>
    </div>
  );
};

const CollectionPicker: FC<PickerProps & { type: "playlist" | "ambience" | "macro" }> = props => {
  const query = useGetCollectionsOfType(props.type);
  return (
    <Picker
      {...props}
      catalog={{ items: query.data?.items, loading: query.isLoading, error: query.error }}
    />
  );
};

const SoundPicker: FC<PickerProps> = props => {
  const query = useQuery({ queryKey: NOTE_KEYS.audioFiles(), queryFn: getAllAudioFiles });
  return <Picker {...props} catalog={{ items: query.data, loading: query.isLoading, error: query.error }} />;
};

const EncounterPicker: FC<PickerProps> = props => {
  const { ready, campaignId } = useCampaignScope();
  const query = useDnD5eEncounterSummaries(campaignId);
  const unavailable =
    ready && campaignId === null ? "Select a campaign to search its encounters" : undefined;
  return (
    <Picker
      {...props}
      catalog={{ items: query.data, loading: !ready || query.isLoading, error: query.error, unavailable }}
    />
  );
};

const TargetPicker: FC<PickerProps> = ({ type, ...props }) => {
  if (type === "sfx") return <SoundPicker type={type} {...props} />;
  if (type === "encounter") return <EncounterPicker type={type} {...props} />;
  return <CollectionPicker type={type} {...props} />;
};

const ActionForm: FC<Omit<ActionDialogProps, "isOpen">> = ({ initial, labelOptional = false, onSave, onClose }) => {
  const labelId = useId();
  const [label, setLabel] = useState(initial?.label ?? "");
  const [rows, setRows] = useState<EffectRow[]>(() =>
    initial?.effects.length ? initial.effects.map(rowOf) : [emptyRow(0, "playlist")],
  );
  const nextKey = useRef(rows.length);

  const action: NoteAction = {
    label: label.trim(),
    effects: rows.flatMap(row => (row.effect ? [withTrack(row.effect, row.track)] : [])),
  };
  // A row without a target still counts towards the rules about effect types.
  const draft: NoteAction = {
    label,
    effects: rows.map(row => (row.effect ? withTrack(row.effect, row.track) : effectFor(row.type, 1))),
  };
  const errors = validateAction(draft, { labelOptional });
  if (rows.some(row => !row.effect)) errors.push("Pick a target for every effect");
  if (rows.some(row => row.type === "playlist" && !isTrack(row.track))) {
    errors.push("Start at track must be a whole number, 1 or higher");
  }

  const update = (key: number, change: Partial<EffectRow>) =>
    setRows(current => current.map(row => (row.key === key ? { ...row, ...change } : row)));

  const move = (index: number, to: number) =>
    setRows(current => {
      const next = [...current];
      [next[index], next[to]] = [next[to], next[index]];
      return next;
    });

  // Not a form: Enter picks from a list and must never save the action by itself.
  return (
    <div className={styles.form}>
      <div className={styles.field}>
        <label htmlFor={labelId}>Label</label>
        <input id={labelId} type="text" value={label} onChange={event => setLabel(event.target.value)} />
        {labelOptional && <p className={styles.status}>Leave empty to use the linked text.</p>}
      </div>

      {rows.map((row, index) => (
        <fieldset key={row.key} className={styles.effect}>
          <legend>Effect {index + 1}</legend>
          <div className={styles.effectHeader}>
            <label className={styles.type}>
              Effect type
              <select
                value={row.type}
                onChange={event => {
                  const type = event.target.value;
                  if (isEffectType(type)) update(row.key, { type, effect: null, track: "" });
                }}
              >
                {Object.entries(EFFECT_TYPES).map(([type, { name }]) => (
                  <option key={type} value={type}>{name}</option>
                ))}
              </select>
            </label>
            <Button
              variant="ghost" size="sm" iconOnly icon={<FiArrowUp aria-hidden="true" />}
              aria-label={`Move effect ${index + 1} up`}
              disabled={index === 0}
              onClick={() => move(index, index - 1)}
            />
            <Button
              variant="ghost" size="sm" iconOnly icon={<FiArrowDown aria-hidden="true" />}
              aria-label={`Move effect ${index + 1} down`}
              disabled={index === rows.length - 1}
              onClick={() => move(index, index + 1)}
            />
            <Button
              variant="danger-ghost" size="sm" iconOnly icon={<FiTrash2 aria-hidden="true" />}
              aria-label={`Remove effect ${index + 1}`}
              onClick={() => setRows(current => current.filter(other => other.key !== row.key))}
            />
          </div>
          <TargetPicker
            key={row.type}
            type={row.type}
            selectedId={row.effect?.id ?? null}
            // A playlist keeps its typed start track; `withTrack` applies it on the way out.
            onPick={id =>
              // Choosing the collection an ambience mix already belongs to keeps that mix.
              update(row.key, { effect: row.effect?.type === "ambience" && row.effect.id === id ? row.effect : effectFor(row.type, id) })
            }
          />
          {row.type === "playlist" && (
            <label className={styles.field}>
              Start at track (optional)
              <input
                type="number"
                min={1}
                step={1}
                value={row.track}
                onChange={event => update(row.key, { track: event.target.value })}
              />
            </label>
          )}
        </fieldset>
      ))}

      <Button
        onClick={() => {
          const key = nextKey.current++;
          setRows(current => [...current, emptyRow(key, "sfx")]);
        }}
      >
        Add effect
      </Button>

      {errors.length > 0 && (
        <ul className={styles.errors} aria-label="Problems">
          {errors.map(error => <li key={error}>{error}</li>)}
        </ul>
      )}

      <div className="dialog-buttons">
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={errors.length > 0} onClick={() => onSave(action)}>Save</Button>
      </div>
    </div>
  );
};

export const ActionDialog: FC<ActionDialogProps> = ({ isOpen, onClose, ...form }) => (
  <Dialog
    isOpen={isOpen}
    onClose={onClose}
    title={form.initial ? "Edit action" : "Add action"}
    className={styles.dialog}
  >
    <ActionForm {...form} onClose={onClose} />
  </Dialog>
);
