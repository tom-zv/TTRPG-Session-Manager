import React, { useId, useState } from "react";
import type { PcCatalogKind, PcCatalogOptionSummary } from "shared/DTO/pcCatalog/types.js";
import type { Spell } from "shared/domain/dnd5e/spell.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { ComboboxInput } from "src/components/FormControls/ComboboxInput.js";
import {
  useDnD5eEntity, useUpdateDnD5eEntity,
} from "src/pages/EncounterManager/api/dnd5e/entities/query/useDnD5eEntityQueries.js";
import type { SpellMutationScope } from "../../api/query/spellCache.js";
import { useAddSpellToList } from "../../api/query/useSpellQueries.js";
import { useCreatureList } from "../../hooks/useCreatureResolver.js";
import { PcCatalogAdapterContext } from "../pcSheet/catalogAdapter.js";
import { OptionPicker } from "../pcSheet/features/OptionAuthoringForm.js";
import { useCompendiumPcCatalog } from "../pcSheet/host/compendiumBindings.js";
import { castsSpell, spellPlaces } from "./spellPlaces.js";
import browserStyles from "../browser/Browser.module.css";
import styles from "../provenance/Provenance.module.css";

type AddSpellDialogProps = { spell: Spell; scope: SpellMutationScope; onClose: () => void };

const LIST_KINDS: readonly PcCatalogKind[] = ["class", "subclass"];
/** Creatures offered at once; typing narrows them. */
const CREATURE_ROWS = 30;

const Actions: React.FC<{ onClose: () => void; disabled: boolean; pending: boolean; error: Error | null; label: string }> = ({
  onClose, disabled, pending, error, label,
}) => (
  <>
    {error && <p className={browserStyles.statusError} role="alert">{error.message}</p>}
    <div className={browserStyles.actionRow}>
      <button type="button" className={browserStyles.secondaryButton} onClick={onClose}>Cancel</button>
      <button type="submit" className={browserStyles.primaryButton} disabled={disabled || pending}>{pending ? "Adding…" : label}</button>
    </div>
  </>
);

/** "Add to class list…": puts the spell on one more class's or subclass's spell list. */
export const AddToClassListDialog: React.FC<AddSpellDialogProps> = ({ spell, scope, onClose }) => {
  const catalog = useCompendiumPcCatalog(scope);
  const [option, setOption] = useState<PcCatalogOptionSummary>();
  const add = useAddSpellToList();
  return (
    <Dialog isOpen onClose={onClose} title={`Add ${spell.name} to a class list`}>
      <form
        className={styles.dialog}
        onSubmit={event => {
          event.preventDefault();
          if (option) add.mutate({ id: spell.id, optionId: option.id, scope }, { onSuccess: onClose });
        }}
      >
        <PcCatalogAdapterContext.Provider value={catalog}>
          <OptionPicker label="Class" kinds={LIST_KINDS} value={option} onChange={setOption} />
        </PcCatalogAdapterContext.Provider>
        <Actions onClose={onClose} disabled={!option} pending={add.isPending} error={add.error} label="Add to list" />
      </form>
    </Dialog>
  );
};

/** "Add to creature…": adds the spell to one list of a creature's stat block. */
export const AddToCreatureDialog: React.FC<AddSpellDialogProps> = ({ spell, scope, onClose }) => {
  const ids = { creature: useId(), place: useId() };
  const { creatures, isError } = useCreatureList(true);
  const [text, setText] = useState("");
  const [creatureId, setCreatureId] = useState(0);
  const [place, setPlace] = useState(0);
  const { data: entity, error: loadError } = useDnD5eEntity(creatureId);
  const update = useUpdateDnD5eEntity();

  const wanted = text.trim().toLowerCase();
  const options = (creatures ?? [])
    .filter(creature => creature.name.toLowerCase().includes(wanted))
    .sort((left, right) => Number(right.name.toLowerCase().startsWith(wanted)) - Number(left.name.toLowerCase().startsWith(wanted)))
    .slice(0, CREATURE_ROWS)
    .map(creature => ({ value: String(creature.templateId), label: creature.source ? `${creature.name} (${creature.source})` : creature.name }));
  const blocks = entity?.spellcasting ?? [];
  const known = entity !== undefined && castsSpell(blocks, spell);
  const places = entity ? spellPlaces(blocks, spell) : [];
  const chosen = places[Math.min(place, places.length - 1)];

  return (
    <Dialog isOpen onClose={onClose} title={`Add ${spell.name} to a creature`}>
      <form
        className={styles.dialog}
        onSubmit={event => {
          event.preventDefault();
          if (!entity || known) return;
          update.mutate(
            { id: entity.templateId, data: { spellcasting: chosen.result }, campaignId: scope.viewer.campaignId },
            { onSuccess: onClose },
          );
        }}
      >
        {isError && <p className={browserStyles.statusError} role="alert">Could not load the creatures.</p>}
        <div className={styles.field}>
          <label htmlFor={ids.creature}>Creature</label>
          <ComboboxInput
            id={ids.creature}
            value={text}
            placeholder={creatures ? "Type a name" : "Loading creatures…"}
            options={options}
            onChange={next => { setText(next); setCreatureId(0); }}
            onPick={value => {
              setCreatureId(Number(value));
              setText(options.find(option => option.value === value)?.label ?? "");
              setPlace(0);
            }}
            onKeyDown={event => {
              // An unmatched search must not submit the form.
              if (event.key === "Enter") event.preventDefault();
            }}
          />
        </div>
        {loadError && <p className={browserStyles.statusError} role="alert">{loadError.message}</p>}
        {known ? <p role="status">{entity.name} already casts {spell.name}.</p> : entity && (
          <div className={styles.field}>
            <label htmlFor={ids.place}>Where in its stat block</label>
            <select id={ids.place} className={browserStyles.select} value={place} onChange={event => setPlace(Number(event.target.value))}>
              {places.map((entry, index) => <option key={index} value={index}>{entry.label}</option>)}
            </select>
          </div>
        )}
        <Actions onClose={onClose} disabled={!entity || known} pending={update.isPending} error={update.error} label="Add to creature" />
      </form>
    </Dialog>
  );
};
