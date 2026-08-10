import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import type { PcFeatureGrant, PcGrantId } from "shared/DTO/pcSheets/types.js";
import { FiArrowLeft, FiCheck, FiChevronDown, FiChevronRight, FiEye, FiMove, FiSearch, FiSliders } from "react-icons/fi";
import { useDragSource } from "src/hooks/useDragSource.js";
import { useDropTarget } from "src/hooks/useDropTarget.js";
import { modalContainer } from "src/components/Popover/modalContainer.js";
import { Popover } from "src/components/Popover/Popover.js";
import { CommandNote } from "../CommandNote.js";
import { placeFeature, readerPlacement, type PlacementChange } from "./featurePlacement.js";
import { Button } from "src/components/Button/Button.js";
import { ActionMenu, type ActionMenuItem } from "../../ActionMenu/ActionMenu.js";
import { useItemLinks } from "../../items/ItemLink.js";
import { RichText } from "../../RichText/RichText.js";
import { renderSpellLink } from "../../spells/SpellLink.js";
import { usePcSheetAdapter } from "../adapter.js";
import { usePcSheetFrameState } from "../PcSheetFrame.js";
import { GrantDetail, grantSourceLine } from "../play/GrantPreview.js";
import { SheetPreview, useCloseSheetPreview } from "../play/SheetPreview.js";
import type { PcSheetLayout } from "../usePcSheetLayout.js";
import { currentCharacterLevel, isRedactedCatalogGrant, useBuildSave } from "./buildChanges.js";
import { featureEntries, featureSourceName, groupFeatures, sortedFeatures, type FeatureEntry, type FeatureSort, type FeatureView } from "./featureGroups.js";
import { FeaturePlacementForm } from "./FeaturePlacementForm.js";
import { useGrantEditor } from "./GrantEditor.js";
import styles from "./FeaturesTab.module.css";

const FEATURE_VIEWS = { source: "By source", level: "By level" } satisfies Record<FeatureView, string>;
const VIEW_MODES: FeatureView[] = ["source", "level"];
const FEATURE_SORTS = { name: "A–Z", level: "Level" } satisfies Record<FeatureSort, string>;
const SOURCE_SORTS: FeatureSort[] = ["name", "level"];

function selectedIcon(selected: boolean) {
  return selected ? <FiCheck /> : <span />;
}

const isLegacy = (grant: PcFeatureGrant) => grant.id.startsWith("legacy:");

/** Where the grant's text comes from (surfaces U9 provenance). */
function provenance(grant: PcFeatureGrant): string | undefined {
  if (isLegacy(grant)) return "From the character's stat block";
  if (isRedactedCatalogGrant(grant)) return "Catalog entry hidden. The text below is the copy this character keeps.";
  if (grant.source.catalogId !== undefined) {
    return [grant.source.book ?? "Compendium catalog", grant.source.page !== undefined ? `p. ${grant.source.page}` : undefined].filter(Boolean).join(" · ");
  }
  return undefined;
}

/** Training & proficiencies (Play leaves them out at compact width). */
function TrainingSection() {
  const { sheet } = usePcSheetAdapter();
  const headingId = useId();
  const { training } = sheet.build;
  const rows: [string, string[]][] = [
    ["Armor", training.armor], ["Weapons", training.weapons], ["Tools", training.tools], ["Languages", training.languages],
  ];
  return (
    <section className={styles.section} aria-labelledby={headingId}>
      <h4 id={headingId} className={styles.subheading}>Training &amp; proficiencies</h4>
      <dl className={styles.facts}>
        {rows.map(([label, values]) => (
          <div key={label} className={styles.fact}>
            <dt>{label}</dt>
            <dd>{values.length > 0 ? values.join(", ") : "—"}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function LegacyRules({ grant }: { grant: PcFeatureGrant }) {
  const renderItem = useItemLinks(grant.paragraphs);
  return grant.paragraphs.map((text, index) => (
    <RichText key={index} text={text} renderItem={renderItem} renderSpell={renderSpellLink} />
  ));
}

function FullFeature({ grant, headingRef, onRemoved, onOpenParent }: {
  grant: PcFeatureGrant; headingRef: RefObject<HTMLHeadingElement | null>; onRemoved: () => void; onOpenParent?: () => void;
}) {
  const { edit, choices, uses, panel } = useGrantEditor(grant, onRemoved);
  const source = provenance(grant);
  return (
    <article className={`${styles.detail} ${styles.fullFeature}`} aria-labelledby={`grant-${grant.id}`}>
      <header className={styles.detailHeader}>
        <div className={styles.detailTitle}>
          <h3 id={`grant-${grant.id}`} ref={headingRef} tabIndex={-1} className={styles.detailName}>{grant.name}</h3>
          {edit && <div className={styles.detailActions}>{edit}</div>}
        </div>
        <div className={styles.detailMeta}>
          <span className={styles.muted}>{grantSourceLine(grant)}</span>
          {source && <span className={styles.provenance}>{source}</span>}
          {grant.sourceParagraphs && <span className={styles.provenance}>Rules customized for this character</span>}
        </div>
      </header>
      {isLegacy(grant) ? <LegacyRules grant={grant} /> : <GrantDetail full grant={grant} editChoices={choices} configureUses={uses} />}
      {onOpenParent && <div><Button size="sm" className={styles.featureControl} onClick={onOpenParent}>Open source feature</Button></div>}
      {panel}
    </article>
  );
}

function FeaturePeek({ grant, onOpen }: { grant: PcFeatureGrant; onOpen: () => void }) {
  const close = useCloseSheetPreview();
  return (
    <div className={`${styles.detail} ${styles.featurePeek}`}>
      <header className={styles.detailHeader}>
        <h3 className={styles.detailName}>{grant.name}</h3>
        <span className={styles.muted}>{grantSourceLine(grant)}</span>
      </header>
      {isLegacy(grant)
        ? grant.paragraphs.map((text, index) => <RichText key={index} text={text} />)
        : <GrantDetail grant={grant} />}
      <div className={styles.featureFooter}>
        <Button size="sm" variant="ghost" onClick={() => { close(); onOpen(); }}>Open full feature</Button>
      </div>
    </div>
  );
}

function DropGroup({ children, onMove, hidden = false }: {
  children: ReactNode; onMove?: (id: PcGrantId) => Promise<void>; hidden?: boolean;
}) {
  const target = useDropTarget<PcGrantId>({
    acceptedTypes: ["pc-feature"],
    onItemsDropped: async ([id]) => { if (id) await onMove?.(id); },
  });
  return <li className={styles.group} data-hidden={hidden || undefined} data-drop={onMove ? target.isDraggingOver ? "over" : "ready" : undefined}
    {...(onMove && { onDragOver: target.onDragOver, onDragEnter: target.onDragEnter, onDragLeave: target.onDragLeave, onDrop: target.onDrop })}>
    {children}
  </li>;
}

type PlacementAnchor = {
  grantId: PcGrantId;
  anchorRef: { current: HTMLButtonElement };
  portalContainer?: HTMLElement;
};

function AcquiredRow({ entry, view, onOpen, onDrag, organization }: {
  entry: FeatureEntry;
  view: FeatureView;
  onOpen: () => void;
  onDrag?: (id?: PcGrantId) => void;
  organization?: {
    active: boolean;
    locked: boolean;
    picked: boolean;
    placement?: PlacementAnchor;
    defaultLevel?: number;
    onPick: (trigger: HTMLButtonElement) => void;
    onPlacement: (trigger: HTMLButtonElement) => void;
    onClosePlacement: (returnFocus?: boolean) => void;
  };
}) {
  const { grant } = entry;
  const { sheet } = usePcSheetAdapter();
  const placementId = useId();
  const drag = useDragSource<PcGrantId>({
    contentType: "pc-feature", mode: "reorder", getItemId: id => id, getItemName: () => grant.name,
    onDragStart: () => onDrag?.(grant.id), onDragEnd: () => onDrag?.(),
  });
  const level = view === "source" && entry.timelineLevel !== undefined ? `Level ${entry.timelineLevel}` : undefined;
  const metadata = [featureSourceName(grant), level].filter(Boolean).join(" · ");
  const pools = sheet.calculated.pools.filter(pool => grant.poolIds?.includes(pool.id));
  const placement = organization?.placement;
  const placementLabel = `Placement for ${grant.name}`;
  return (
    <li className={styles.acquiredRow} data-grant-id={grant.id} draggable={Boolean(onDrag)} data-picked={organization?.picked || undefined}
      onDragStart={onDrag ? event => drag.handleDragStart(event, [grant.id]) : undefined} onDragEnd={drag.handleDragEnd}>
      <div className={styles.rowLine}>
        <div className={styles.featureName}>
          <SheetPreview label={grant.name} closeLabel="Close feature preview" preview={<FeaturePeek grant={grant} onOpen={onOpen} />}>
            {grant.name}
          </SheetPreview>
          {metadata && <span className={styles.featureMeta}>{metadata}</span>}
        </div>
        {organization && (
          <div className={styles.rowOrganization} aria-hidden={!organization.active || undefined} inert={!organization.active}>
            <Button size="sm" variant="ghost" iconOnly icon={<FiMove aria-hidden="true" />}
              title="Move feature" aria-label={`Move ${grant.name}`} aria-pressed={organization.picked} disabled={organization.locked}
              onClick={event => organization.onPick(event.currentTarget)} />
            <Button size="sm" variant="ghost" disabled={organization.locked} aria-label={placementLabel}
              aria-haspopup="dialog" aria-expanded={Boolean(placement)} aria-controls={placement ? placementId : undefined}
              onClick={event => organization.onPlacement(event.currentTarget)}>Placement</Button>
          </div>
        )}
        {pools.length > 0 && (
          <div className={styles.rowUses}>
            {pools.map(pool => <span key={pool.id} aria-label={`${pool.label}: ${pool.current} of ${pool.capacity} uses`}>{pool.current}/{pool.capacity}</span>)}
          </div>
        )}
      </div>
      {organization && placement && (
        <Popover id={placementId} label={placementLabel} anchorRef={placement.anchorRef} align="end"
          portalContainer={placement.portalContainer} className={styles.placementPopup} onClose={organization.onClosePlacement}>
          <FeaturePlacementForm entry={entry} defaultLevel={organization.defaultLevel} onClose={() => organization.onClosePlacement()} />
        </Popover>
      )}
    </li>
  );
}

type AcquiredReaderProps = {
  layout: PcSheetLayout;
  /** Open this grant's full view, e.g. from Play's "Open in Features". */
  focusGrantId?: PcGrantId;
  /** Reports the selected grant, so a host can keep it in the URL. */
  onSelect?: (grantId: PcGrantId | undefined) => void;
  /** Sits at the right end of the search row (the `+ Add feature` menu). */
  toolbarAction?: ReactNode;
};

/** The player-facing overview, full acquired list and single-feature reader. */
export function AcquiredReader({ layout, focusGrantId, onSelect, toolbarAction }: AcquiredReaderProps) {
  const { sheet, context } = usePcSheetAdapter();
  const save = useBuildSave();
  const [dragging, setDragging] = useState<PcGrantId>();
  const [picked, setPicked] = useState<PcGrantId>();
  const [organizing, setOrganizing] = useState(false);
  const [placing, setPlacing] = useState<PlacementAnchor>();
  const [q, setQ] = usePcSheetFrameState("features.q", "");
  const [showAll, setShowAll] = usePcSheetFrameState("features.all", false);
  const [view, setView] = usePcSheetFrameState<FeatureView>("features.view", "source");
  const [sourceSort, setSourceSort] = usePcSheetFrameState<FeatureSort>("features.sourceSort", "name");
  const listRef = useRef<HTMLUListElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const organizeRef = useRef<HTMLButtonElement>(null);
  const pickTrigger = useRef<HTMLButtonElement>(null);
  const pickTarget = useRef<HTMLButtonElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const returnTo = useRef<PcGrantId | undefined>(undefined);
  const groupId = useId();

  const sourceEntries = featureEntries(sheet);
  const entries = sourceEntries.map(entry => {
    const placement = readerPlacement(sheet.build, entry.grant);
    return placement ? { ...entry, reference: placement.hidden ?? entry.reference, timelineLevel: placement.level ?? entry.timelineLevel } : entry;
  });
  const selected = entries.find(entry => entry.grant.id === focusGrantId);
  const selectedGrantId = selected?.grant.id;
  const parentId = selected?.parentId;
  const needle = q.trim().toLowerCase();
  const referenceCount = entries.filter(entry => entry.reference).length;
  const matched = entries.filter(({ grant }) => !needle || grant.name.toLowerCase().includes(needle)
    || grant.paragraphs.some(text => text.toLowerCase().includes(needle)));
  const groups = groupFeatures(matched.filter(entry => !entry.reference), view, sourceSort);
  const hiddenEntries = sortedFeatures(matched.filter(entry => entry.reference), view === "source" ? sourceSort : "name");
  const expanded = showAll || Boolean(needle);
  const canOrganize = context.capabilities.editBuild && entries.length > 0;
  const arranging = canOrganize && organizing;
  const editable = arranging && !save.command.locked;
  const placement = arranging ? sourceEntries.find(entry => entry.grant.id === placing?.grantId) : undefined;
  const pickedEntry = arranging ? entries.find(entry => entry.grant.id === picked) : undefined;
  const move = async (entry: FeatureEntry, change: PlacementChange) => {
    if (!editable) return;
    return save.save(build => placeFeature(build, entry.grant, change), {
      describe: () => change.hidden ? `Moved ${entry.grant.name} to hidden features.`
        : change.level ? `Moved ${entry.grant.name} to level ${change.level}.` : `Showing ${entry.grant.name} in overview.`,
    });
  };
  const dragged = editable ? entries.find(entry => entry.grant.id === dragging) : undefined;
  const drop = (change: PlacementChange) => dragged ? async (id: PcGrantId) => {
    setDragging(undefined);
    if (id === dragged.grant.id) await move(dragged, change);
  } : undefined;
  const closePlacement = (returnFocus = true) => {
    if (!placing) return;
    const { grantId, anchorRef: { current: trigger } } = placing;
    setPlacing(current => current === placing ? undefined : current);
    if (!returnFocus) return;
    if (trigger.isConnected) trigger.focus();
    requestAnimationFrame(() => {
      if (trigger.isConnected || document.activeElement !== document.body) return;
      const row = [...listRef.current?.querySelectorAll<HTMLElement>("[data-grant-id]") ?? []]
        .find(element => element.dataset.grantId === grantId);
      (row?.querySelector("button") ?? organizeRef.current)?.focus();
    });
  };
  const finishPick = () => {
    const trigger = pickTrigger.current;
    setPicked(undefined);
    if (trigger?.isConnected) trigger.focus();
    requestAnimationFrame(() => {
      if (!trigger?.isConnected && document.activeElement === document.body) organizeRef.current?.focus();
    });
  };
  const cancelPickOnEscape = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    finishPick();
  };
  const rows = (items: FeatureEntry[]) => <ul className={styles.featureRows}>{items.map(entry => (
    <AcquiredRow key={entry.grant.id} entry={entry} view={view} onOpen={() => {
      setPlacing(undefined);
      setPicked(undefined);
      onSelect?.(entry.grant.id);
    }}
      onDrag={editable ? id => {
        if (id) {
          setPicked(undefined);
          setPlacing(undefined);
        }
        setDragging(id);
      } : undefined}
      organization={canOrganize ? {
        active: arranging,
        locked: save.command.locked,
        picked: entry.grant.id === picked,
        placement: entry.grant.id === placing?.grantId ? placing : undefined,
        defaultLevel: placement?.timelineLevel,
        onPick: trigger => {
          if (entry.grant.id === picked) {
            finishPick();
            return;
          }
          pickTrigger.current = trigger;
          setPlacing(undefined);
          setPicked(entry.grant.id);
        },
        onPlacement: trigger => {
          setPicked(undefined);
          setPlacing(entry.grant.id === placing?.grantId ? undefined : {
            grantId: entry.grant.id,
            anchorRef: { current: trigger },
            portalContainer: modalContainer(trigger),
          });
        },
        onClosePlacement: closePlacement,
      } : undefined} />
  ))}</ul>;

  useLayoutEffect(() => {
    if (picked) pickTarget.current?.focus();
  }, [picked]);

  useLayoutEffect(() => {
    if (selectedGrantId) {
      headingRef.current?.focus({ preventScroll: true });
    } else if (returnTo.current) {
      const row = [...listRef.current?.querySelectorAll<HTMLElement>("[data-grant-id]") ?? []]
        .find(element => element.dataset.grantId === returnTo.current);
      (row?.querySelector("button") ?? searchRef.current)?.focus();
      returnTo.current = undefined;
    }
  }, [selectedGrantId]);

  if (selected) {
    const back = () => {
      returnTo.current = selected.grant.id;
      onSelect?.(undefined);
    };
    return (
      <div className={styles.features} data-layout={layout}>
        <nav className={styles.detailNav} aria-label="Feature navigation">
          <Button size="sm" className={styles.featureControl} icon={<FiArrowLeft aria-hidden="true" />} onClick={back}>
            Back to features
          </Button>
        </nav>
        <FullFeature
          key={selected.grant.id}
          grant={selected.grant}
          headingRef={headingRef}
          onRemoved={back}
          onOpenParent={parentId ? () => onSelect?.(parentId) : undefined}
        />
      </div>
    );
  }

  const viewItems: ActionMenuItem[] = VIEW_MODES.map((mode, index) => ({
    label: FEATURE_VIEWS[mode],
    sectionLabel: index === 0 ? "Group by" : undefined,
    icon: selectedIcon(mode === view),
    onSelect: () => setView(mode),
  }));
  if (view === "source") {
    viewItems.push(...SOURCE_SORTS.map((sort, index) => ({
      label: FEATURE_SORTS[sort],
      sectionLabel: index === 0 ? "Sort by" : undefined,
      icon: selectedIcon(sort === sourceSort),
      onSelect: () => setSourceSort(sort),
    })));
  }

  return (
    <div className={styles.features} data-layout={layout}>
      <div className={styles.toolbar}>
        <div className={styles.searchField} role="search" aria-label="Find acquired features">
          <FiSearch aria-hidden="true" />
          <input
            ref={searchRef}
            type="search"
            className={styles.search}
            aria-label="Search features"
            placeholder="Search features"
            value={q}
            onChange={event => setQ(event.target.value)}
          />
        </div>
        <ActionMenu
          label={`Feature view: ${FEATURE_VIEWS[view]}`}
          icon={<FiEye aria-hidden="true" />}
          triggerClassName={`btn btn-icon btn-ghost ${styles.viewTrigger}`}
          items={viewItems}
        />
        {canOrganize && (
          <Button ref={organizeRef} size="sm" variant="ghost" className={styles.organizeTrigger}
            icon={<FiSliders aria-hidden="true" />} aria-pressed={arranging} onClick={() => {
              setDragging(undefined);
              setPicked(undefined);
              setPlacing(undefined);
              setOrganizing(!arranging);
            }}>Organize</Button>
        )}
        {toolbarAction && <div className={styles.toolbarAction}>{toolbarAction}</div>}
      </div>
      <CommandNote command={save.command} />
      {save.localIssues.map(issue => <p key={issue.path} role="alert">{issue.message}</p>)}
      <ul ref={listRef} className={styles.groups} aria-label="Acquired features">
        {pickedEntry && (
          <li className={styles.levelTargets}>
            <strong>{pickedEntry.grant.name}</strong>
            <Button ref={pickTarget} size="sm" disabled={!editable} onKeyDown={cancelPickOnEscape} onClick={async () => {
              const outcome = await move(pickedEntry, { hidden: !pickedEntry.reference });
              if (outcome?.kind === "ok") finishPick();
            }}>
              {pickedEntry.reference ? "Drop in overview" : "Drop in Hidden features"}
            </Button>
            <Button size="sm" variant="ghost" onKeyDown={cancelPickOnEscape} onClick={finishPick}>Cancel move</Button>
          </li>
        )}
        {dragged && view === "level" && (
          <li className={styles.levelTargets}>Move to level
            <ul>{Array.from({ length: currentCharacterLevel(sheet.build) ?? 1 }, (_, index) => (
              <DropGroup key={index} onMove={drop({ level: index + 1, hidden: false })}>{index + 1}</DropGroup>
            ))}</ul>
          </li>
        )}
        {dragged?.reference && <DropGroup onMove={drop({ hidden: false })}>Drop in overview</DropGroup>}
        {groups.map(group => {
          const level = group.entries[0].timelineLevel;
          return <DropGroup key={group.label} onMove={view === "level" && level ? drop({ level, hidden: false }) : undefined}>
            <h3 className={styles.groupHeading}>{group.label}</h3>
            {rows(group.entries)}
          </DropGroup>;
        })}
        {!groups.length && (!needle || !hiddenEntries.length) && <li className={styles.muted}>
          {needle ? "No features match." : entries.length ? "No features on the overview yet." : "No features recorded."}
        </li>}
        {(referenceCount > 0 && (!needle || hiddenEntries.length > 0) || dragged && !dragged.reference) && (
          <DropGroup hidden onMove={dragged && !dragged.reference ? drop({ hidden: true }) : undefined}>
            <button type="button" className={styles.hiddenToggle} disabled={Boolean(needle)} aria-expanded={expanded}
              aria-controls={expanded ? groupId : undefined} onClick={() => setShowAll(!showAll)}>
              {expanded ? <FiChevronDown aria-hidden="true" /> : <FiChevronRight aria-hidden="true" />}
              Hidden features ({hiddenEntries.length})
            </button>
            <span className={styles.hiddenHint}>Build references and features set aside from this overview.</span>
            {expanded && <div id={groupId}>{rows(hiddenEntries)}</div>}
          </DropGroup>
        )}
      </ul>
      <footer className={styles.featureFooter}>
        <SheetPreview label="Training & proficiencies" closeLabel="Close training preview" preview={<TrainingSection />}>
          Training &amp; proficiencies
        </SheetPreview>
      </footer>
    </div>
  );
}
