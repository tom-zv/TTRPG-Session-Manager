import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type RefObject } from "react";
import { MdContentCopy, MdDelete, MdEdit, MdGroups, MdRestore } from "react-icons/md";
import { isProtectedEffectField, sourceProjection, type EffectRow, type LibraryEffect } from "shared/DTO/effects/library.js";
import { useCampaignList } from "src/app/contexts/CampaignSelectionContext.js";
import { useKeyboardShortcuts } from "src/app/contexts/KeyboardShortcutsContext.js";
import { Button } from "src/components/Button/Button.js";
import { ConfirmDialog } from "src/components/ConfirmDialog/ConfirmDialog.js";
import { CreateButton } from "src/components/CreateButton/CreateButton.js";
import { capitalize } from "src/utils/text.js";
import { EffectConflict, EffectUnavailable, type EffectWrite } from "../../api/effectApi.js";
import type { ItemViewer } from "../../api/query/itemKeys.js";
import { useEffectDetail, useEffectRows, useEffectWrite } from "../../api/query/useEffectQueries.js";
import type { LeaveGuard } from "../../hooks/useCompendiumUrl.js";
import type { ActionMenuItem } from "../ActionMenu/ActionMenu.js";
import { BrowserLayout, useBrowserDetail } from "../browser/BrowserLayout.js";
import { BrowserList, type SelectVia } from "../browser/BrowserList.js";
import { BrowserListStatus } from "../browser/BrowserListStatus.js";
import { RecordMenu } from "../browser/RowMenu.js";
import { OriginBadge } from "../provenance/OriginBadge.js";
import { CampaignsDialog } from "../sheetEditor/CampaignsDialog.js";
import { campaignVisibilityActions } from "../sheetEditor/visibilityActions.js";
import { characterList, searchList, useCharacterEffects, type ListedEffect } from "./characterEffects.js";
import { changedFields, type EffectDraft } from "./effectDraft.js";
import { EffectEditor } from "./EffectEditor.js";
import { EffectFilters } from "./EffectFilters.js";
import { collectEffectOptions, EMPTY_EFFECT_FILTERS, filterEffects, isSearching, sortEffects, type EffectSort } from "./effectFilters.js";
import { EffectEmblem } from "./EffectIcon.js";
import { EffectReader } from "./EffectReader.js";
import { makerText, splitEffectName } from "./effectText.js";
import { ShareDialog } from "./ShareDialog.js";
import browser from "../browser/Browser.module.css";
import spells from "../spells/SpellBrowser.module.css";
import styles from "./EffectBrowser.module.css";

const NO_ROWS: EffectRow[] = [];
const getId = ({ row }: ListedEffect) => row.id;
const sectionOf = ({ section }: ListedEffect) => section;
const renderEffect = ({ row, holders }: ListedEffect, userId: number) => {
  const { name, category, concentration, conditions, saves, variants, glyph, tint, origin } = row;
  const { owner, title } = splitEffectName(name);
  return <>
    <span className={browser.rowName}>
      <EffectEmblem glyph={glyph} tint={tint} category={category} condition={conditions?.[0]} />
      <span className={styles.name}>{owner && <span className={styles.owner}>{owner} — </span>}{title}</span>
      {/* Nearly every effect is official: only the exceptions are marked. */}
      {origin !== "imported" && <OriginBadge origin={origin} />}
      {concentration && <abbr className={spells.badge} title="Concentration">C</abbr>}
    </span>
    <span className={browser.rowMeta}>
      {holders && <span className={styles.holders}>{holders}</span>}
      {row.maker && <span>{makerText(row, userId)}</span>}
      {category && <span>{category}</span>}
      {conditions && <span>{conditions.map(capitalize).join(", ")}</span>}
      {saves && <span>Repeat save</span>}
      {variants && <span>{variants.length} {variants.length === 1 ? "variant" : "variants"}</span>}
    </span>
  </>;
};

/** Where leaving a draft goes: back to the reader, to another record, to none (null), or to a new draft. */
type Exit = "reader" | "new" | number | null;

/** What waits for the answer about unsaved changes. `outside`: asked by a leave from outside the browser. */
type Leaving = { onLeave: () => void; onStay?: () => void; outside?: boolean };

/** A choice under review in its dialog. It outlives a failed save and the refresh after it. */
type AccessDraft = Extract<EffectWrite, { action: "campaigns" | "share" }>;
type Props = {
  viewer: ItemViewer;
  selectedId: number | null;
  onSelect: (id: number | null, via?: SelectVia) => void;
  /** Set while mounted: asks before a section tab, a link or Back drops the effect being edited. */
  leaveGuard: RefObject<LeaveGuard | null>;
  /** Whether leaving now needs `leaveGuard` (unsaved changes or a save in flight). False once unmounted. Stable. */
  onGuardedChange: (guarded: boolean) => void;
};

export function EffectBrowser({ viewer, selectedId, onSelect, leaveGuard, onGuardedChange }: Props) {
  const [filters, setFilters] = useState(EMPTY_EFFECT_FILTERS);
  const [sort, setSort] = useState<EffectSort>("name");
  const [draft, setDraft] = useState<EffectDraft>();
  const [dialog, setDialog] = useState<"delete" | "reset" | AccessDraft>();
  const [leaving, setLeaving] = useState<Leaving>();
  const editorFocus = useRef<HTMLElement>(null);
  const [character, setCharacter] = useState<number>();
  const campaignList = useCampaignList();
  const write = useEffectWrite(viewer);
  const detailState = useBrowserDetail({ selectedId, keepOpen: !!draft });
  const list = useEffectRows(viewer);
  const table = useCharacterEffects(viewer);
  const { characters } = table;
  const detailId = draft?.original?.id ?? selectedId;
  const detail = useEffectDetail(viewer, detailId);
  // A refresh after the viewer's own write keeps the rows on screen. Only the mount check must finish first.
  const loaded = list.isFetchedAfterMount && list.isSuccess;
  const listed = loaded && list.data.some(item => item.id === detailId);
  const selected = listed && detail.isFetchedAfterMount && detail.isSuccess && !detail.isFetching ? detail.data : undefined;
  const unavailable = detailId !== null && (detail.isError || list.isError || (loaded && !listed));
  const access = typeof dialog === "object" ? dialog : undefined;
  // A transient refresh error offers retry. A different record or revoked access ends this selection.
  if (access && (access.id !== selectedId || detail.error instanceof EffectUnavailable
    || (loaded && !listed) || (selected && !(access.action === "share" ? selected.sharing : selected.gm)))) {
    setDialog(undefined);
  }
  const options = useMemo(() => collectEffectOptions(list.data ?? NO_ROWS), [list.data]);
  const searching = isSearching(filters);
  const picked = characters.some(({ id }) => id === character) ? character : undefined;
  const rows = useMemo(() => {
    const found = sortEffects(filterEffects(list.data ?? NO_ROWS, filters).filter(effect => effect.id !== selectedId || !unavailable), sort);
    return searching ? searchList(found, characters, viewer) : characterList(found, characters, viewer, picked);
  }, [list.data, filters, sort, selectedId, unavailable, searching, characters, viewer, picked]);
  const { userId } = viewer;
  const renderRow = useCallback((item: ListedEffect) => renderEffect(item, userId), [userId]);
  // A search has the whole library to show at once. The characters' list waits, or it would grow under the pointer.
  const ready = loaded && (searching || !table.loading);

  const edit = (next?: EffectDraft) => {
    write.reset();
    setDraft(next);
    setDialog(undefined);
  };
  const leave = (to: Exit) => {
    edit(to === "new" ? { preset: { name: "" } } : undefined);
    if (to === null || typeof to === "number") onSelect(to);
  };
  const dirty = !!draft && Object.keys(changedFields(draft.original?.preset ?? { name: "" }, draft.preset)).length > 0;
  // A newer leave declines the one that waits, and so does the start of a save.
  const ask = (next?: Leaving) => {
    setLeaving(next);
    leaving?.onStay?.();
  };
  const cancel = (to: Exit = "reader") => {
    if (write.isPending) return;
    if (access || dirty) ask({ onLeave: () => leave(to) });
    else leave(to);
  };
  const guarded = !!draft && (dirty || write.isPending);
  useImperativeHandle(leaveGuard, (): LeaveGuard => (onLeave, onStay) => {
    if (!guarded) return onLeave();
    if (write.isPending) return onStay?.();
    const next: Leaving = { onLeave, onStay, outside: true };
    ask(next);
    return () => setLeaving(current => current === next ? undefined : current);
  });
  useEffect(() => {
    onGuardedChange(guarded);
    return () => onGuardedChange(false);
  }, [guarded, onGuardedChange]);
  const select = (id: number, via: SelectVia) => {
    if (draft) {
      if (id !== draft.original?.id) cancel(id);
      return;
    }
    detailState.onRowSelected(id, via);
    onSelect(id, via);
  };
  const startEdit = () => {
    if (selected) edit({ original: selected, preset: selected.preset });
  };
  const submit = (command: EffectWrite) => {
    write.mutate(command, {
      onSuccess: result => {
        setDialog(undefined);
        setDraft(undefined);
        if (command.action === "create" || command.action === "duplicate") {
          setFilters(EMPTY_EFFECT_FILTERS);
          setCharacter(undefined);
          onSelect(result?.id ?? null);
        } else if (!result) onSelect(null);
      },
    });
  };
  const save = ({ original, preset }: EffectDraft) => {
    ask();
    if (!original) return submit({ action: "create", input: preset });
    const patch = changedFields(original.preset, preset);
    if (!Object.keys(patch).length) return edit();
    submit({ action: "edit", id: original.id, input: {
      revision: original.revision, patch,
      ...(Object.keys(patch).some(isProtectedEffectField) && { sourceProjection: sourceProjection(original.preset) }),
    } });
  };
  const saveAccess = (command: AccessDraft) => {
    setDialog(command);
    submit(command);
  };
  const closeAccess = () => {
    if (!write.isPending) edit();
  };
  const retry = () => {
    void list.refetch();
    if (detailId !== null) void detail.refetch();
  };
  const editable = !!selected && canEdit(selected, viewer);
  const create = <CreateButton onClick={() => cancel("new")} title="New effect (n)" aria-keyshortcuts="n">New effect</CreateButton>;
  const hidden = searching && selected && !rows.some(item => item.row.id === selected.id)
    ? { name: selected.preset.name, onShow: () => setFilters({ ...EMPTY_EFFECT_FILTERS, search: selected.preset.name }) } : undefined;

  // The browser is mounted only while its tab is shown.
  useKeyboardShortcuts({
    id: "compendium-effects-actions",
    title: "Compendium",
    priority: 11,
    enabled: !draft && !dialog,
    shortcuts: [
      { id: "compendium-new-effect", bindings: [{ key: "n" }], label: "New effect", section: "view", action: () => { cancel("new"); } },
      ...(editable ? [{
        id: "compendium-edit-effect", bindings: [{ key: "e" }], label: "Edit selected effect", section: "view" as const, action: startEdit,
      }] : []),
    ],
  });

  const recovery = (
    <div role="alert" className={browser.status}>
      <p>{list.isError ? "Could not load effects." : "This effect is unavailable."}</p>
      <button type="button" className="btn" onClick={retry}>Try again</button>
      {detailId !== null && <button type="button" className="btn" disabled={write.isPending} onClick={() => cancel(null)}>Back to effects</button>}
    </div>
  );

  return (
    <>
      <BrowserLayout
        detailState={draft ? { ...detailState, close: () => cancel() } : detailState}
        detailLabel="Effect details"
        rowMenus={viewer.isGm}
        dialogTitle={draft ? "Effect editor" : selected?.preset.name ?? "Effect details"}
        hasSelection={!!draft || selectedId !== null}
        toolbar={<EffectFilters filters={filters} onChange={setFilters} sort={sort} onSortChange={setSort} options={options}
          resultCount={rows.length} total={!ready ? undefined : searching ? list.data?.length : rows.length} actions={create} />}
        list={<>
          {!searching && characters.length > 1 && (
            <div className={styles.characters} role="group" aria-label="Character">
              {[{ id: undefined, name: viewer.isGm ? "Everyone" : "All" }, ...characters].map(({ id, name }) => (
                <button key={id ?? "all"} type="button" aria-pressed={id === picked}
                  className={`${browser.chip} ${id === picked ? browser.chipActive : ""}`} onClick={() => setCharacter(id)}>{name}</button>
              ))}
            </div>
          )}
          {!searching && table.failed && <p className={styles.partial} role="alert">
            Some characters’ effects did not load.
            <button type="button" className={browser.secondaryButton} onClick={table.retry}>Try again</button>
          </p>}
          <BrowserListStatus plural="effects" loading={!ready && !list.isError} hidden={hidden}
            failed={list.isError ? { message: "Could not load effects.", onRetry: retry } : undefined}
            empty={!ready || rows.length > 0 || table.failed ? undefined
              : !list.data?.length ? { text: "No effects yet." }
              : searching ? undefined : { text: `${nothingHere(viewer, characters.length)} Search or filter to find any effect in the library.` }}
            noMatch={ready && searching && !!list.data?.length && !rows.length} />
          {ready && rows.length > 0 && <BrowserList items={rows} getId={getId} renderRow={renderRow} sectionOf={sectionOf} label="Effects" idPrefix="effect-option"
            selectedId={draft && !draft.original ? null : selectedId} onSelect={select} onActivate={detailState.open} />}
        </>}
        detail={draft && (!draft.original || !unavailable) ? (
          <EffectEditor viewer={viewer} draft={draft} latest={selected} pending={write.isPending} error={write.error}
            focusRef={editorFocus} update={setDraft} onCancel={() => cancel()} onSave={() => save(draft)} onResolve={edit} />
        ) : unavailable ? recovery
          : selectedId === null ? <p className={`${browser.status} ${browser.selectPrompt}`}>Select an effect to read its rules.</p>
          : selected ? <EffectReader key={selected.id} effect={selected}
            notice={write.error && !access && write.variables?.action !== "create" && write.variables?.id === selected.id
              && <p role="alert" className={styles.notice}>{write.error.message}</p>}
            headerAction={<EffectActions effect={selected} viewer={viewer} pending={write.isPending} submit={submit} onEdit={startEdit}
              open={action => {
                write.reset();
                const { id, revision, gm, sharing } = selected;
                setDialog(action === "campaigns" ? { action, id, input: { revision, campaignIds: gm?.campaignIds ?? null } }
                  : action === "share" ? { action, id, input: { revision, characterIds: [], ...sharing } } : action);
              }} />} />
          : <p role="status" className={browser.status}>Loading effect…</p>}
      />
      {/* Narrowing the window opens the editor in a dialog. Mounted again after it, the question stays on top. */}
      <ConfirmDialog key={String(detailState.isNarrow)} isOpen={!!leaving} title="Discard changes?" message="Your unsaved effect changes will be lost."
        confirmLabel="Discard changes" danger
        historyButtons={leaving?.outside ? "hold" : undefined} returnFocusRef={leaving?.outside ? editorFocus : undefined}
        onConfirm={() => {
          setLeaving(undefined);
          edit();
          leaving?.onLeave();
        }}
        onCancel={() => ask()} />
      {selected && (dialog === "delete" || dialog === "reset") && <ConfirmDialog isOpen danger
        title={dialog === "delete" ? "Delete effect?" : "Reset to official?"}
        message={dialog === "delete" ? deletionWarning(selected, userId)
          : `Replace every change made to ${selected.preset.name} with the official version?`}
        confirmLabel={dialog === "delete" ? "Delete" : "Reset"}
        onConfirm={() => {
          setDialog(undefined);
          submit({ action: dialog, id: selected.id, input: { revision: selected.revision } });
        }} onCancel={() => setDialog(undefined)} />}
      {selected && access && (
        selected.revision !== access.input.revision || write.error instanceof EffectConflict
          ? <ConfirmDialog isOpen title={access.action === "share" ? "Effect changed" : "Campaign availability changed"}
              message={<>
                {access.action === "share" ? `Revision ${selected.revision} was saved meanwhile.`
                  : <>Revision {selected.revision} is available in {selected.gm?.campaignIds?.map(id =>
                    campaignList.find(campaign => campaign.id === id)?.name ?? `#${id}`).join(", ") ?? "every campaign"}.</>}
                {" "}Reapply your selection for review before saving?
              </>}
              confirmLabel="Reapply my selection" cancelLabel="Discard selection"
              onConfirm={() => {
                write.reset();
                setDialog(atRevision(access, selected.revision));
              }} onCancel={() => edit()} />
          : access.action === "share"
            ? <ShareDialog name={selected.preset.name} initial={access.input} pending={write.isPending} error={write.error}
                onSave={sharing => saveAccess({ ...access, input: { ...access.input, ...sharing } })} onClose={closeAccess} />
            : <CampaignsDialog name={selected.preset.name} initial={access.input.campaignIds} pending={write.isPending} error={write.error}
                onSave={campaignIds => saveAccess({ ...access, input: { ...access.input, campaignIds } })} onClose={closeAccess} />
      )}
    </>
  );
}

const atRevision = (draft: AccessDraft, revision: number): AccessDraft => draft.action === "share"
  ? { ...draft, input: { ...draft.input, revision } } : { ...draft, input: { ...draft.input, revision } };

const nothingHere = ({ campaignId, isGm }: ItemViewer, characters: number) =>
  characters > 0 ? "Nothing on these sheets has an effect yet."
    : campaignId === null ? "Select a campaign to see its characters’ effects."
    : isGm ? "This campaign’s party has no characters yet." : "You have no character in this campaign yet.";

const deletionWarning = ({ preset, maker }: LibraryEffect, userId: number) => maker && maker.id !== userId
  ? `${preset.name} was made by ${maker.name}. It is deleted for them, and for everyone it is shared with.`
  : `${preset.name} is deleted for you, and for everyone it is shared with.`;

const canEdit = ({ maker }: LibraryEffect, viewer: ItemViewer) => viewer.isGm || maker?.id === viewer.userId;

/** The likeliest action as a button, the rest in a menu. */
function EffectActions({ effect, viewer, pending, submit, onEdit, open }: {
  effect: LibraryEffect;
  viewer: ItemViewer;
  pending: boolean;
  submit: (command: EffectWrite) => void;
  onEdit: () => void;
  open: (action: "delete" | "reset" | AccessDraft["action"]) => void;
}) {
  const { id, revision, origin, sharing, gm, preset } = effect;
  const editable = canEdit(effect, viewer);
  const copy = () => submit({ action: "duplicate", id, input: { revision } });
  const items: ActionMenuItem[] = [
    ...(editable ? [{ label: "Make a copy", icon: <MdContentCopy />, onSelect: copy }] : []),
    ...(sharing ? [{
      label: sharing.campaign === undefined ? "Give to a character…" : "Share…", icon: <MdGroups />, onSelect: () => open("share"),
    }] : []),
    ...(origin === "edited" && gm ? [{ label: "Reset to official…", icon: <MdRestore />, onSelect: () => open("reset") }] : []),
    ...(gm ? campaignVisibilityActions({
      gm, campaignId: viewer.campaignId, onCampaigns: () => open("campaigns"),
      change: change => submit({ action: "visibility", id, input: { revision, ...change } }),
    }) : []),
    ...(editable && origin === "homebrew" ? [{ label: "Delete…", icon: <MdDelete />, danger: true, ruleBefore: true, onSelect: () => open("delete") }] : []),
  ];
  return <>
    {editable
      ? <Button size="sm" icon={<MdEdit aria-hidden="true" />} disabled={pending} onClick={onEdit} title="Edit (e)" aria-keyshortcuts="e">Edit effect</Button>
      : <Button size="sm" icon={<MdContentCopy aria-hidden="true" />} disabled={pending} onClick={copy}>Make a copy</Button>}
    {items.length > 0 && !pending && <RecordMenu floating recordId={id} label={`Options for ${preset.name}`} items={items}
      itemsAtPointer={editable ? [{ label: "Edit effect", icon: <MdEdit />, onSelect: onEdit }, ...items] : items} />}
  </>;
}
