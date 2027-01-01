import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { FiPlus } from "react-icons/fi";
import { MdEdit } from "react-icons/md";
import { ABILITY_KEYS, DEFAULT_PLAYER_CHARACTER, type PlayerCharacterInput } from "shared/domain/encounters/dnd5e/playerCharacter.js";
import { scoreModifier } from "shared/domain/dnd5e/scoreModifier.js";
import { Button } from "src/components/Button/Button.js";
import { EmptyState } from "src/components/EmptyState/EmptyState.js";
import { usePlayerLayoutMode } from "src/hooks/usePlayerLayoutMode.js";
import { formatSignedNumber } from "src/pages/EncounterManager/components/dnd5e/Shared/dnd5eUtils.js";
import {
  useCreateMyCharacter,
  useMyCharacter,
  useMyCharacterSummaries,
} from "../../api/query/useMyCharacterQueries.js";
import { usePcSheet } from "../../api/query/usePcSheet.js";
import { MY_CHARACTER_KEYS } from "../../api/query/myCharacterKeys.js";
import { INVENTORY_KEYS } from "../../api/query/inventoryKeys.js";
import type { ItemMutationScope } from "../../api/query/itemCache.js";
import type { ItemViewer } from "../../api/query/itemKeys.js";
import { useFollowedEntityLink } from "../../hooks/useCompendiumUrl.js";
import { useMountedViewerScope } from "../../hooks/useMountedViewerScope.js";
import { BrowserLayout, useBrowserDetail } from "../browser/BrowserLayout.js";
import type { SelectVia } from "../browser/BrowserList.js";
import { EntityList } from "./EntityList.js";
import { RecordMenu } from "../browser/RowMenu.js";
import { openOnClassPicker } from "../pcSheet/build/LevelStop.js";
import { DetailsDraftContext, useDetailsDraft } from "../pcSheet/host/PcBuildEditor.js";
import { useReportKeptDraft } from "../pcSheet/host/keptDraft.js";
import { PcSheetHost, PcSheetUnavailable, type PcSheetBrowserNavigation, type PcSheetNavigation } from "../pcSheet/host/PcSheetHost.js";
import { PlayerCharacterForm } from "./PlayerCharacterForm.js";
import { sortEntities } from "./entityFilters.js";
import browserStyles from "../browser/Browser.module.css";
import styles from "./MyCharacters.module.css";

type MyCharactersBrowserProps = {
  /** The signed-in player; every query is scoped to them. */
  viewer: ItemViewer;
  /** The selected campaign. The Compendium keys this browser by it, so a switch starts fresh. */
  campaignId: number;
  isActive: boolean;
  sheetNavigation: PcSheetBrowserNavigation;
  selectedId: number | null;
  onSelect: (id: number | null, via?: SelectVia) => void;
};

/**
 * A player's characters in the selected campaign: the player characters they run that are in its
 * party. A player usually has one, so the browser centres on it: the column shows that character
 * (with a switcher only when there are several), the reader its sheet. Without one, the column is the
 * name-only form that creates it, an on-ramp to Build, which opens on Origin. After that the player adds features, spells
 * and gear in place on the sheet and changes everything else in Build.
 *
 * On a phone (`usePlayerLayoutMode`) there is no column and no dialog: the sheet, or the create form,
 * fills the page under a bar that switches characters and starts a new one.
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
  const [creatingAnother, setCreatingAnother] = useState(false);
  const mobile = usePlayerLayoutMode() === "mobile";
  // The create form moves between the column and the full page at the mobile width; the name stays.
  const [newName, setNewName] = useState(DEFAULT_PLAYER_CHARACTER.name);
  // On a phone the create form covers the sheet, so a link or Back to a character has to close it,
  // also a link to the one already selected.
  const link = useFollowedEntityLink(isActive);
  const [seen, setSeen] = useState({ selectedId, link });
  if (seen.selectedId !== selectedId || seen.link !== link) {
    setSeen({ selectedId, link });
    if (mobile && selectedId !== null) setCreatingAnother(false);
  }
  const [buildId, setBuildId] = useState<number>();
  const buildOpen = buildId !== undefined && selectedId === buildId;
  const details = useDetailsDraft(buildOpen ? `${viewer.userId}:${campaignId}:${selectedId}` : undefined);
  const closeBuild = useCallback(() => setBuildId(undefined), []);
  useReportKeptDraft(details.unsaved, closeBuild, sheetNavigation.onDraftKept);
  const mayLeaveBuild = sheetNavigation.mayLeave;
  // The pane beside the column, on desktop only: its narrow dialog starts below the mobile width.
  const detailState = useBrowserDetail();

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

  // Show the main character when nothing is selected.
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
  const startCreating = (value: boolean) => mayLeaveBuild(() => {
    setBuildId(undefined);
    create.reset();
    setNewName(DEFAULT_PLAYER_CHARACTER.name);
    setCreatingAnother(value);
  });
  const submitNew = (input: PlayerCharacterInput) => {
    create.mutate(input, {
      // The form is the on-ramp: the new sheet opens on Build, on Origin.
      onSuccess: entity => {
        openOnClassPicker(entity.templateId);
        setCreatingAnother(false);
        choose(entity.templateId);
        setBuildId(entity.templateId);
      },
    });
  };

  const selectCharacter = (id: number, via: SelectVia) => {
    const select = () => {
      if (id !== selectedId) setBuildId(undefined);
      onSelect(id, via);
      detailState.onRowSelected(id, via);
    };
    if (id === selectedId) select();
    else mayLeaveBuild(select);
  };

  if (isLoading || !hasBeenActive) return <p className={browserStyles.status}>Loading your characters…</p>;
  if (error) return <p className={`${browserStyles.status} ${browserStyles.statusError}`} role="alert">{error.message}</p>;

  const eligibleSelected = selectedId !== null && sorted.some(character => character.templateId === selectedId);
  const newCharacterButton = (
    <Button variant="ghost" size="sm" icon={<FiPlus aria-hidden="true" />} onClick={() => startCreating(true)}>
      New character
    </Button>
  );
  const notYours = selectedId !== null && !eligibleSelected && main !== null && (
    <div className={styles.notYours}>
      <p className={browserStyles.status}>This character is not one of yours in this campaign.</p>
      <Button data-show-own="" onClick={() => selectCharacter(main.templateId, "keyboard")}>Show {main.name}</Button>
    </div>
  );
  const createForm = (
    <PlayerCharacterForm
      key="new"
      focusName={creatingAnother}
      defaults={{ ...DEFAULT_PLAYER_CHARACTER, name: newName }}
      onNameChange={setNewName}
      title={sorted.length === 0 ? "Create your character" : "New character"}
      intro={sorted.length === 0
        ? "You don't have a character in this campaign yet. Give it a name; Build opens right after, on Origin, to choose a background, species, class and scores."
        : "Give it a name; Build opens right after, on Origin."}
      submitLabel="Create character"
      pending={create.isPending}
      error={create.error}
      onSubmit={submitNew}
      onCancel={sorted.length === 0 ? undefined : () => startCreating(false)}
    />
  );

  const sheetDetail = (flush: boolean) => (
    <DetailsDraftContext value={details}>
      <MyCharacterDetail
        scope={scope} campaignId={campaignId} selectedId={selectedId} isActive={isActive}
        eligible={eligibleSelected}
        sheetNavigation={sheetNavigation} onBuildOpen={() => setBuildId(selectedId ?? undefined)}
        onBuildClose={buildOpen ? () => setBuildId(undefined) : undefined}
        flush={flush}
      />
    </DetailsDraftContext>
  );

  if (mobile) {
    return (
      <div className={styles.mobile}>
        {!creating && (
          <div className={styles.mobileBar}>
            {sorted.length > 1 && (
              <select
                className={`${browserStyles.select} ${styles.mobileSwitcher}`}
                aria-label="Character"
                value={eligibleSelected ? selectedId : ""}
                onChange={event => selectCharacter(Number(event.target.value), "keyboard")}
              >
                {!eligibleSelected && <option value="" disabled>Choose a character</option>}
                {sorted.map(character => <option key={character.templateId} value={character.templateId}>{character.name}</option>)}
              </select>
            )}
            <span className={styles.mobileNew}>{newCharacterButton}</span>
          </div>
        )}
        {/* The sheet's screen: Build takes focus and Escape within it, as within a dialog. */}
        <div key={creating ? "new" : selectedId} className={styles.mobileScreen} data-sheet-screen="">
          {creating ? <>
            {selectedId !== null && !eligibleSelected && <PcSheetUnavailable />}
            {createForm}
          </> : notYours || sheetDetail(false)}
        </div>
      </div>
    );
  }

  const column = creating ? createForm : (
    <>
      {sorted.length > 1 && (
        <div className={styles.switcher}>
          <EntityList
            entities={sorted}
            label="My characters"
            selectedId={selectedId}
            onSelect={selectCharacter}
            onActivate={detailState.open}
          />
        </div>
      )}
      {notYours || (selectedId !== null && (
        <CharacterCard
          viewer={viewer}
          id={selectedId}
          isActive={isActive}
          editing={buildOpen}
          onEdit={() => setBuildId(selectedId)}
        />
      ))}
      <div className={styles.newCharacter}>{newCharacterButton}</div>
    </>
  );

  const selectedName = sorted.find(character => character.templateId === selectedId)?.name;
  return (
    <BrowserLayout
      detailState={detailState}
      list={<div className={styles.column}>{column}</div>}
      // The sheet and its Build view both fill the reader edge to edge; each draws its own padding.
      detail={creating && selectedId === null ? (
        <EmptyState compact title="Your character sheet appears here">
          Name your character to create it, then build it here, starting at Origin.
        </EmptyState>
      ) : sheetDetail(eligibleSelected)}
      detailLabel="Character details"
      rowMenus
      dialogTitle={selectedName ?? "Character"}
      hasSelection={isActive && selectedId !== null}
      flushDetail={eligibleSelected}
    />
  );
};

type CharacterProps = { viewer: ItemViewer; id: number; isActive: boolean };

/** The focused character at a glance, with the player's actions on it. */
const CharacterCard: React.FC<CharacterProps & {
  /** Its sheet is open for editing in the reader. */
  editing: boolean;
  onEdit: () => void;
}> = ({ viewer, id, isActive, editing, onEdit }) => {
  const { data: character, isLoading } = useMyCharacter(viewer.userId, viewer.campaignId ?? 0, id);
  const { data: sheet } = usePcSheet(viewer, id, { enabled: isActive });
  if (isLoading) return <p className={browserStyles.status}>Loading the character…</p>;
  if (!character || sheet === null) return null;

  const walk = sheet?.calculated.speeds.walk;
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
        <div><dt>HP</dt><dd>{sheet ? `${sheet.vitals.currentHp} / ${sheet.vitals.fullHp}` : "—"}</dd></div>
        <div><dt>Speed</dt><dd>{walk === undefined ? "—" : `${walk} ft`}</dd></div>
      </dl>
      <dl className={styles.abilities}>
        {ABILITY_KEYS.map(key => (
          <div key={key}>
            <dt>{key.toUpperCase()}</dt>
            <dd>
              {character.abilityScores[key]}
              <span className={styles.abilityMod}> ({formatSignedNumber(scoreModifier(character.abilityScores[key]))})</span>
            </dd>
          </div>
        ))}
      </dl>
      {editing ? (
        <p className={styles.editingNote}>Editing the sheet beside this column. Save or cancel there.</p>
      ) : (
        <div className={styles.cardActions}>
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
  onBuildOpen: () => void;
  onBuildClose?: () => void;
  flush?: boolean;
}> = ({ scope, campaignId, selectedId, isActive, eligible, sheetNavigation, onBuildOpen, onBuildClose, flush }) => {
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
      onBuildOpen={onBuildOpen}
      onBuildClose={onBuildClose}
      flush={flush}
      {...sheetNavigation}
      headerAction={<RecordMenu recordId={character.templateId} label={`Actions for ${character.name}`} items={[
        { label: "Build", icon: <MdEdit />, onSelect: onBuildOpen },
      ]} />}
    />
  );
};
