import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import { useQueryClient } from "@tanstack/react-query";
import { FiPlus } from "react-icons/fi";
import { MdEdit } from "react-icons/md";
import { ABILITY_KEYS, DEFAULT_PLAYER_CHARACTER, type PlayerCharacterInput } from "shared/domain/encounters/dnd5e/playerCharacter.js";
import { Button } from "src/components/Button/Button.js";
import { EmptyState } from "src/components/EmptyState/EmptyState.js";
import { calcMod, formatSignedNumber } from "src/pages/EncounterManager/components/dnd5e/Shared/dnd5eUtils.js";
import {
  useCreateMyCharacter,
  useMyCharacter,
  useMyCharacterSummaries,
  useUpdateMyCharacter,
} from "../../api/query/useMyCharacterQueries.js";
import { usePcSheet } from "../../api/query/usePcSheet.js";
import { MY_CHARACTER_KEYS } from "../../api/query/myCharacterKeys.js";
import { INVENTORY_KEYS } from "../../api/query/inventoryKeys.js";
import type { ItemMutationScope } from "../../api/query/itemCache.js";
import type { ItemViewer } from "../../api/query/itemKeys.js";
import { useMountedViewerScope } from "../../hooks/useMountedViewerScope.js";
import { InventorySection } from "./InventorySection.js";
import { BrowserLayout, useBrowserDetail } from "../browser/BrowserLayout.js";
import { EntityList } from "./EntityList.js";
import { ActionMenu } from "../ActionMenu/ActionMenu.js";
import { PcSheetHost, PcSheetUnavailable, type PcSheetNavigation } from "../pcSheet/host/PcSheetHost.js";
import { PlayerCharacterForm } from "./PlayerCharacterForm.js";
import { EntityEditor, type EntitySaveProgress } from "./editor/EntityEditor.js";
import { createEntityDraftState, type EntityDraftState } from "./editor/hooks/useEntityDraft.js";
import { createEditorBuffer, type EditorBuffer } from "../sheetEditor/SheetEditContext.js";
import { isWorthKeeping, useUnloadWarning } from "../sheetEditor/DraftSlot.js";
import { sortEntities } from "./entityFilters.js";
import browserStyles from "../browser/Browser.module.css";
import styles from "./MyCharacters.module.css";

type MyCharactersBrowserProps = {
  /** The signed-in player; every query is scoped to them. */
  viewer: ItemViewer;
  /** The selected campaign. The Compendium keys this browser by it, so a switch starts fresh. */
  campaignId: number;
  isActive: boolean;
  sheetNavigation: PcSheetNavigation;
  selectedId: number | null;
  onSelect: (id: number | null) => void;
};

/** A sheet edit in progress: the character as loaded and the editor's draft, save state and open input. */
type EditSlot = {
  serial: number;
  entity: DnD5eEntityDetails;
  state: EntityDraftState;
  save: EntitySaveProgress;
  buffer: EditorBuffer;
};

let nextSerial = 1;
const editSlotFor = (entity: DnD5eEntityDetails): EditSlot => ({
  serial: nextSerial++,
  entity,
  // A player edits their character in place, imported or not; the server marks an import locally edited.
  state: { ...createEntityDraftState({ target: entity.templateId, entity }), mode: "update" },
  save: { pending: false, error: null },
  buffer: createEditorBuffer(),
});

/**
 * A player's characters in the selected campaign: the player characters they run that are in its
 * party. A player usually has one, so the browser centres on it: the column shows that character
 * (with a switcher only when there are several), the reader its sheet. Without one, the column is the
 * short form that creates it, an on-ramp to the sheet. After that the player edits the whole sheet
 * and its inventory in place, as a GM does, except the character's behaviour settings and role.
 *
 * Lists, sheets and inventories come only from the My Characters reads for this campaign; a direct
 * link to anything else, including their character in another campaign's party, shows the
 * unavailable state. A character hidden from public browsing stays here.
 */
export const MyCharactersBrowser: React.FC<MyCharactersBrowserProps> = ({ viewer, campaignId, isActive, selectedId, onSelect, sheetNavigation }) => {
  const queryClient = useQueryClient();
  const { userId } = viewer;
  const scope = useMountedViewerScope(viewer);
  const [hasBeenActive, setHasBeenActive] = useState(isActive);
  if (isActive && !hasBeenActive) setHasBeenActive(true);

  const { data: characters, isLoading, error } = useMyCharacterSummaries(userId, campaignId, { enabled: hasBeenActive });
  const create = useCreateMyCharacter(userId, campaignId);
  const update = useUpdateMyCharacter(userId, campaignId);
  const [creatingAnother, setCreatingAnother] = useState(false);
  const [buildId, setBuildId] = useState<number>();
  const buildOpen = buildId !== undefined && selectedId === buildId;
  const mayLeaveBuild = () => sheetNavigation.leaveGuard?.current?.() !== false;
  const [slot, setSlot] = useState<EditSlot | null>(null);
  const slotRef = useRef(slot);
  useEffect(() => {
    slotRef.current = slot;
  }, [slot]);
  useUnloadWarning(slot !== null, () => slotRef.current !== null && isWorthKeeping(slotRef.current));
  const detailState = useBrowserDetail({ selectedId, keepOpen: slot !== null || buildOpen });

  // Assignments, the party and inventories change on the GM's side: each time the player comes back to
  // Entities, refresh the list and the open sheet, and reset their inventories. Inventory rows show
  // catalog items as the player may see them, and a GM can hide one without the inventory's revision
  // moving, so a return shows "Loading the inventory…" until a fresh answer arrives, never a link
  // the GM has since hidden. A layout effect, so the earlier list is never painted. The first
  // showing loads them anyway.
  const wasActive = useRef(isActive);
  useLayoutEffect(() => {
    if (isActive && !wasActive.current) {
      void queryClient.invalidateQueries({ queryKey: MY_CHARACTER_KEYS.user(userId) });
      void queryClient.resetQueries({ queryKey: INVENTORY_KEYS.viewer(viewer) });
    }
    wasActive.current = isActive;
  }, [isActive, queryClient, userId, viewer]);

  // The Compendium mounts this browser once per campaign. Forget the characters and inventories read
  // for other campaigns, so returning to one reads them again instead of drawing what the GM may
  // since have taken out of its party.
  useLayoutEffect(() => {
    const userKey = MY_CHARACTER_KEYS.user(userId);
    queryClient.removeQueries({ queryKey: userKey, predicate: query => query.queryKey[userKey.length + 1] !== campaignId });
    queryClient.removeQueries({
      queryKey: INVENTORY_KEYS.viewer(viewer),
      predicate: query => query.queryKey.at(-2) === "campaign" && query.queryKey.at(-1) !== campaignId,
    });
  }, [queryClient, userId, viewer, campaignId]);

  const sorted = useMemo(() => sortEntities(characters ?? [], "name"), [characters]);
  const main = sorted[0] ?? null;
  const creating = creatingAnother || (characters !== undefined && sorted.length === 0);
  // An edit belongs to the selected character; choosing another (Back, a link) ends it.
  const editing = slot !== null && slot.entity.templateId === selectedId ? slot : null;

  // Show the main character when nothing is selected. Marked as chosen in the list, so on narrow
  // screens it does not open the sheet dialog by itself.
  const { onRowSelected } = detailState;
  useEffect(() => {
    if (!isActive || selectedId !== null || creating || main === null) return;
    onRowSelected(main.templateId, "keyboard");
    onSelect(main.templateId);
  }, [isActive, selectedId, creating, main, onRowSelected, onSelect]);

  const choose = (id: number) => {
    onRowSelected(id, "keyboard");
    onSelect(id);
  };
  const startCreating = (value: boolean) => {
    if (!mayLeaveBuild()) return;
    setBuildId(undefined);
    create.reset();
    setCreatingAnother(value);
  };
  const submitNew = (input: PlayerCharacterInput) => {
    create.mutate(input, {
      // The form is the on-ramp: the new sheet opens for editing, for traits, spells and gear.
      onSuccess: entity => {
        setCreatingAnother(false);
        choose(entity.templateId);
        setBuildId(entity.templateId);
      },
    });
  };
  const updateSlot = (serial: number, patch: Partial<EditSlot>) =>
    setSlot(current => current?.serial === serial ? { ...current, ...patch } : current);

  if (isLoading || !hasBeenActive) return <p className={browserStyles.status}>Loading your characters…</p>;
  if (error) return <p className={`${browserStyles.status} ${browserStyles.statusError}`} role="alert">{error.message}</p>;

  const column = creating ? (
    <PlayerCharacterForm
      key="new"
      initial={DEFAULT_PLAYER_CHARACTER}
      title={sorted.length === 0 ? "Create your character" : "New character"}
      intro={sorted.length === 0
        ? "You don't have a character in this campaign yet. Start with the basics; the full sheet, from traits and spells to your inventory, opens for editing right after."
        : "Start with the basics; the rest of the sheet opens for editing once it is created."}
      submitLabel="Create character"
      pending={create.isPending}
      error={create.error}
      onSubmit={submitNew}
      onCancel={sorted.length === 0 ? undefined : () => startCreating(false)}
    />
  ) : (
    <>
      {sorted.length > 1 && !editing && (
        <div className={styles.switcher}>
          <EntityList
            entities={sorted}
            label="My characters"
            selectedId={selectedId}
            onSelect={(id, via) => {
              if (id !== selectedId && !mayLeaveBuild()) return;
              if (id !== selectedId) setBuildId(undefined);
              onSelect(id);
              detailState.onRowSelected(id, via);
            }}
            onActivate={detailState.open}
          />
        </div>
      )}
      {selectedId !== null && !sorted.some(character => character.templateId === selectedId) && main !== null ? (
        <div className={styles.notYours}>
          <p className={browserStyles.status}>This character is not one of yours in this campaign.</p>
          <Button onClick={() => choose(main.templateId)}>Show {main.name}</Button>
        </div>
      ) : selectedId !== null && (
        <CharacterCard
          viewer={viewer}
          id={selectedId}
          isActive={isActive}
          editing={editing !== null || buildOpen}
          onEdit={() => setBuildId(selectedId)}
          onOpenSheet={detailState.isNarrow ? detailState.open : undefined}
        />
      )}
      {!editing && (
        <div className={styles.newCharacter}>
          <Button variant="ghost" size="sm" icon={<FiPlus aria-hidden="true" />} onClick={() => startCreating(true)}>
            New character
          </Button>
        </div>
      )}
    </>
  );

  let detail: React.ReactNode;
  if (editing) {
    const serial = editing.serial;
    detail = (
      <EntityEditor
        key={serial}
        entity={editing.entity}
        state={editing.state}
        onChange={state => updateSlot(serial, { state })}
        saveProgress={editing.save}
        onSaveProgress={save => updateSlot(serial, { save })}
        buffer={editing.buffer}
        viewer={scope.viewer}
        ownSave={(id, data) => update.mutateAsync({ id, data })}
        onCancel={() => setSlot(null)}
        onSaved={() => setSlot(current => current?.serial === serial ? null : current)}
      >
        <InventorySection entityId={editing.entity.templateId} scope={scope} canEdit />
      </EntityEditor>
    );
  } else if (creating && selectedId === null) {
    detail = (
      <EmptyState compact title="Your character sheet appears here">
        Fill in the form to create your character, then edit the rest of the sheet here.
      </EmptyState>
    );
  } else {
    detail = <MyCharacterDetail
      scope={scope} campaignId={campaignId} selectedId={selectedId} isActive={isActive}
      eligible={sorted.some(character => character.templateId === selectedId)}
      sheetNavigation={sheetNavigation} onEdit={entity => setSlot(editSlotFor(entity))}
      onBuildClose={buildOpen ? () => setBuildId(undefined) : undefined}
    />;
  }

  const selectedName = sorted.find(character => character.templateId === selectedId)?.name;
  return (
    <BrowserLayout
      detailState={{
        ...detailState,
        // Closing leaves the build editor (after its guard). A stat-block draft stays: its own
        // Cancel or Save ends it, and the reader stays open on it until then.
        close: () => {
          if (!mayLeaveBuild()) return;
          setBuildId(undefined);
          detailState.close();
        },
      }}
      list={<div className={styles.column}>{column}</div>}
      detail={detail}
      detailLabel="Character details"
      dialogTitle={selectedName ?? "Character"}
      // A direct link to a character not in the list still opens, to show that it is unavailable.
      // Only while shown: following an inventory link to an item must not leave this dialog over Items.
      hasSelection={isActive && selectedId !== null}
    />
  );
};

type CharacterProps = { viewer: ItemViewer; id: number; isActive: boolean };

/** The focused character at a glance, with the player's actions on it. */
const CharacterCard: React.FC<CharacterProps & {
  /** Its sheet is open for editing in the reader. */
  editing: boolean;
  onEdit: () => void;
  onOpenSheet?: () => void;
}> = ({ viewer, id, isActive, editing, onEdit, onOpenSheet }) => {
  const { data: character, isLoading } = useMyCharacter(viewer.userId, viewer.campaignId ?? 0, id);
  const { data: sheet } = usePcSheet(viewer, id, { enabled: isActive });
  if (isLoading) return <p className={browserStyles.status}>Loading the character…</p>;
  if (!character || sheet === null) return null;

  const walk = character.speeds.walk;
  return (
    <section className={styles.card} aria-labelledby={`my-character-${id}`}>
      <div className={styles.cardHeader}>
        {character.imageUrl ? (
          <img className={styles.token} src={character.imageUrl} alt="" loading="lazy" />
        ) : (
          <span className={`${styles.token} ${styles.tokenInitial}`} aria-hidden="true">{character.name.charAt(0)}</span>
        )}
        <div className={styles.cardTitle}>
          <h2 id={`my-character-${id}`}>{character.name}</h2>
          <p>{character.size.charAt(0).toUpperCase() + character.size.slice(1)} player character</p>
        </div>
      </div>
      <dl className={styles.stats}>
        <div><dt>AC</dt><dd>{sheet?.calculated.ac.total ?? "—"}</dd></div>
        <div><dt>HP</dt><dd>{sheet ? `${sheet.vitals.currentHp} / ${sheet.vitals.maxHp}` : "—"}</dd></div>
        <div><dt>Speed</dt><dd>{walk === undefined ? "—" : `${walk} ft`}</dd></div>
      </dl>
      <dl className={styles.abilities}>
        {ABILITY_KEYS.map(key => (
          <div key={key}>
            <dt>{key.toUpperCase()}</dt>
            <dd>
              {character.abilityScores[key]}
              <span className={styles.abilityMod}> ({formatSignedNumber(calcMod(character.abilityScores[key]))})</span>
            </dd>
          </div>
        ))}
      </dl>
      {editing ? (
        <p className={styles.editingNote}>Editing the sheet{onOpenSheet ? "" : " beside this column"}. Save or cancel there.</p>
      ) : (
        <div className={styles.cardActions}>
          {onOpenSheet && <Button onClick={onOpenSheet}>View sheet</Button>}
          <Button variant="primary" onClick={onEdit}>Edit sheet</Button>
        </div>
      )}
    </section>
  );
};

const MyCharacterDetail: React.FC<{
  scope: ItemMutationScope;
  campaignId: number;
  selectedId: number | null;
  isActive: boolean;
  eligible: boolean;
  sheetNavigation: PcSheetNavigation;
  onEdit: (character: DnD5eEntityDetails) => void;
  onBuildClose?: () => void;
}> = ({ scope, campaignId, selectedId, isActive, eligible, sheetNavigation, onEdit, onBuildClose }) => {
  const { data: character, error, isLoading } = useMyCharacter(scope.viewer.userId, campaignId, selectedId);

  if (selectedId === null) return <p className={`${browserStyles.status} ${browserStyles.selectPrompt}`}>Select a character to see their sheet.</p>;
  if (!eligible) return <PcSheetUnavailable />;
  if (isLoading) return <p className={browserStyles.status}>Loading the character…</p>;
  if (error) return <p className={`${browserStyles.status} ${browserStyles.statusError}`} role="alert">{error.message}</p>;
  if (!character) return <PcSheetUnavailable />;
  return isActive && (
    <PcSheetHost
      key={selectedId}
      scope={scope}
      entityId={selectedId}
      viewerRole="owner"
      onBuildClose={onBuildClose}
      {...sheetNavigation}
      headerAction={<ActionMenu label={`Actions for ${character.name}`} items={[
        { label: "Edit stat block", icon: <MdEdit />, onSelect: () => onEdit(character) },
      ]} />}
    />
  );
};
