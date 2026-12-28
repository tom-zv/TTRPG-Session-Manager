import { useContext, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import type { PcFeature, PcFeatureId, PcPoolId } from "shared/DTO/pcSheets/types.js";
import { stripInlineTags } from "shared/domain/dnd5e/richText.js";
import { pcFeatureNumbers } from "shared/domain/encounters/dnd5e/pcFeatureValues.js";
import { pcExpertTools } from "shared/domain/encounters/dnd5e/pcTraining.js";
import { PC_FEAT_DICE } from "shared/domain/encounters/dnd5e/pcAcquire/pools.js";
import { FiArrowLeft, FiCheck, FiChevronDown, FiChevronRight, FiEye, FiMove, FiSearch, FiSliders } from "react-icons/fi";
import { Link } from "react-router-dom";
import { jsonDragType } from "src/utils/dragPayload.js";
import { useDragSource } from "src/hooks/useDragSource.js";
import { useDropTarget } from "src/hooks/useDropTarget.js";
import { modalContainer } from "src/components/Popover/modalContainer.js";
import { Popover } from "src/components/Popover/Popover.js";
import { CommandNote } from "../CommandNote.js";
import { placeFeature, readerPlacement, type PlacementChange } from "./featurePlacement.js";
import { Button } from "src/components/Button/Button.js";
import { ActionMenu, type ActionMenuItem } from "../../ActionMenu/ActionMenu.js";
import { useTextLinks } from "../../RichText/useTextLinks.js";
import { RichText } from "../../RichText/RichText.js";
import { usePcCatalogAdapter } from "../catalogAdapter.js";
import { usePcSheetAdapter } from "../adapter.js";
import { usePcSheetFrameState } from "../PcSheetFrame.js";
import { FeatureDetail, FeatureUse, featureSourceLine } from "../play/FeaturePreview.js";
import { counterText } from "../play/counterText.js";
import { FighterPoolActions, poolCounter } from "../play/ResourceCounter.js";
import { GmReaderContext } from "../ui/gmReader.js";
import { PipCounter } from "../ui/PipCounter.js";
import { SheetPreview, useCloseSheetPreview } from "../play/SheetPreview.js";
import type { PcSheetLayout } from "../usePcSheetLayout.js";
import { currentCharacterLevel, isRedactedCatalogFeature, useBuildSave } from "./buildChanges.js";
import { featureEntries, featureSourceName, groupFeatures, sortedFeatures, type FeatureEntry, type FeatureSort, type FeatureView } from "./featureGroups.js";
import { FeaturePlacementForm } from "./FeaturePlacementForm.js";
import { CharacterEditorContext } from "./characterEditor.js";
import { useFeatureEditing } from "./FeatureEditing.js";
import styles from "./FeaturesTab.module.css";

const FEATURE_VIEWS = { source: "By source", level: "By level" } satisfies Record<FeatureView, string>;
const VIEW_MODES: FeatureView[] = ["source", "level"];
const FEATURE_SORTS = { name: "A–Z", level: "Level" } satisfies Record<FeatureSort, string>;
const SOURCE_SORTS: FeatureSort[] = ["name", "level"];

function selectedIcon(selected: boolean) {
  return selected ? <FiCheck /> : <span />;
}

const isLegacy = (feature: PcFeature) => feature.id.startsWith("legacy:");

/** Where the feature's text comes from (surfaces U9 provenance). */
function provenance(feature: PcFeature): string | undefined {
  if (isLegacy(feature)) return "From the character's stat block";
  if (isRedactedCatalogFeature(feature)) return "Catalog entry hidden. The text below is the copy this character keeps.";
  if (feature.source.catalogId !== undefined) {
    return [feature.source.book ?? "Compendium catalog", feature.source.page !== undefined ? `p. ${feature.source.page}` : undefined].filter(Boolean).join(" · ");
  }
  return undefined;
}

/** Training & proficiencies (Play leaves them out at compact width). */
function TrainingSection() {
  const { sheet } = usePcSheetAdapter();
  const headingId = useId();
  const { training } = sheet.build;
  const expert = pcExpertTools(sheet.build, sheet.inventory.items);
  const rows: [string, string[]][] = [
    ["Armor", training.armor], ["Weapons", training.weapons], ["Tools", training.tools.map(tool => expert.has(tool) ? `${tool} (Expertise)` : tool)], ["Languages", training.languages],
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

function LegacyRules({ feature }: { feature: PcFeature }) {
  const links = useTextLinks(feature.paragraphs);
  return feature.paragraphs.map((text, index) => <RichText key={index} text={text} {...links} />);
}

function useFeatureNumbers(feature: PcFeature): string[] {
  const { sheet } = usePcSheetAdapter();
  return pcFeatureNumbers(feature, sheet.build, sheet.calculated);
}

function FeatureNumbers({ feature }: { feature: PcFeature }) {
  return useFeatureNumbers(feature).map(text => <strong key={text} className={styles.featureNumber}>{text}</strong>);
}

function FullFeature({ feature, headingRef, onRemoved, onOpenParent }: {
  feature: PcFeature; headingRef: RefObject<HTMLHeadingElement | null>; onRemoved: () => void; onOpenParent?: () => void;
}) {
  const { edit, choices, uses, panel } = useFeatureEditing(feature, onRemoved);
  const source = provenance(feature);
  return (
    <article className={`${styles.detail} ${styles.fullFeature}`} aria-labelledby={`feature-${feature.id}`}>
      <header className={styles.detailHeader}>
        <div className={styles.detailTitle}>
          <h3 id={`feature-${feature.id}`} ref={headingRef} tabIndex={-1} className={styles.detailName}>{feature.name}</h3>
          {edit && <div className={styles.detailActions}>{edit}</div>}
        </div>
        <div className={styles.detailMeta}>
          <FeatureNumbers feature={feature} />
          <span className={styles.muted}>{featureSourceLine(feature)}</span>
          {source && <span className={styles.provenance}>{source}</span>}
          {feature.sourceParagraphs && <span className={styles.provenance}>Text customized for this character</span>}
        </div>
      </header>
      {isLegacy(feature) ? <><FeatureUse feature={feature} /><LegacyRules feature={feature} /></> : <FeatureDetail full feature={feature} editChoices={choices} configureUses={uses} />}
      <EditElsewhere feature={feature} />
      {onOpenParent && <div><Button size="sm" className={styles.featureControl} onClick={onOpenParent}>Open source feature</Button></div>}
      {panel}
    </article>
  );
}

/** The way to the character's own editor. Only a feature of the build can be edited, not a stat block's or a projected one. */
function EditElsewhere({ feature }: { feature: PcFeature }) {
  const { sheet } = usePcSheetAdapter();
  const editor = useContext(CharacterEditorContext);
  if (!editor || !sheet.build.features.some(entry => entry.id === feature.id)) return null;
  return (
    <p className={styles.editElsewhere}>
      Timing changes on {editor.name}&apos;s sheet apply to everyone who uses this character.{" "}
      {editor.paused
        ? <span aria-disabled="true" role="link">Edit in Compendium <span aria-hidden="true">↗</span></span>
        : <Link to={editor.hrefOf(feature.id)} onClick={event => {
          // Another tab or window leaves the board where it is.
          if (!event.ctrlKey && !event.metaKey && !event.shiftKey) editor.onLeave(feature.id);
        }}>Edit in Compendium <span aria-hidden="true">↗</span></Link>}
    </p>
  );
}

function FeaturePeek({ feature, onOpen }: { feature: PcFeature; onOpen: () => void }) {
  const close = useCloseSheetPreview();
  return (
    <div className={`${styles.detail} ${styles.featurePeek}`}>
      <header className={styles.detailHeader}>
        <h3 className={styles.detailName}>{feature.name}</h3>
        <div className={styles.detailMeta}>
          <FeatureNumbers feature={feature} />
          <span className={styles.muted}>{featureSourceLine(feature)}</span>
        </div>
      </header>
      {isLegacy(feature)
        ? <><FeatureUse feature={feature} /><LegacyRules feature={feature} /></>
        : <FeatureDetail feature={feature} linked />}
      <div className={styles.featureFooter}>
        <Button size="sm" variant="ghost" onClick={() => { close(); onOpen(); }}>Open full feature</Button>
      </div>
    </div>
  );
}

const featureDrag = jsonDragType("application/x-ttrpg-pc-feature",
  (id): id is PcFeatureId => typeof id === "string" && id.trim().length > 0);

function DropGroup({ children, onMove, hidden = false }: {
  children: ReactNode; onMove?: (id: PcFeatureId) => Promise<void>; hidden?: boolean;
}) {
  const target = useDropTarget({
    acceptedTypes: [featureDrag],
    onDrop: id => onMove?.(id),
  });
  return <li {...(onMove && target.dropAreaProps)} className={styles.group} data-hidden={hidden || undefined} data-drop={onMove ? target.isDraggingOver ? "over" : "ready" : undefined}>
    {children}
  </li>;
}

type PlacementAnchor = {
  featureId: PcFeatureId;
  anchorRef: { current: HTMLButtonElement };
  portalContainer?: HTMLElement;
};

function AcquiredRow({ entry, view, onOpen, onDrag, organization }: {
  entry: FeatureEntry;
  view: FeatureView;
  onOpen: () => void;
  onDrag?: (id?: PcFeatureId) => void;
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
  const { feature } = entry;
  const { sheet } = usePcSheetAdapter();
  const placementId = useId();
  const drag = useDragSource({
    type: featureDrag,
    onDragStart: () => onDrag?.(feature.id), onDragEnd: () => onDrag?.(),
  });
  const level = view === "source" && entry.timelineLevel !== undefined ? `Level ${entry.timelineLevel}` : undefined;
  const metadata = [featureSourceName(feature), level, entry.inactiveDiscipline && "Inactive discipline"].filter(Boolean).join(" · ");
  const numbers = useFeatureNumbers(feature);
  const pools = sheet.calculated.pools.filter(pool => feature.poolIds?.includes(pool.id));
  const gm = useContext(GmReaderContext);
  const placement = organization?.placement;
  const placementLabel = `Placement for ${feature.name}`;
  return (
    <li className={styles.acquiredRow} data-feature-id={feature.id} draggable={Boolean(onDrag)} data-picked={organization?.picked || undefined}
      onDragStart={onDrag ? event => drag.handleDragStart(event, feature.id) : undefined} onDragEnd={drag.handleDragEnd}>
      <div className={styles.rowLine}>
        <div className={styles.featureName}>
          <SheetPreview label={feature.name} closeLabel="Close feature preview" preview={<FeaturePeek feature={feature} onOpen={onOpen} />}>
            {feature.name}
          </SheetPreview>
          {metadata && <span className={styles.featureMeta}>{metadata}</span>}
        </div>
        {organization && (
          <div className={styles.rowOrganization} aria-hidden={!organization.active || undefined} inert={!organization.active}>
            <Button size="sm" variant="ghost" iconOnly icon={<FiMove aria-hidden="true" />}
              title="Move feature" aria-label={`Move ${feature.name}`} aria-pressed={organization.picked} disabled={organization.locked}
              onClick={event => organization.onPick(event.currentTarget)} />
            <Button size="sm" variant="ghost" disabled={organization.locked} aria-label={placementLabel}
              aria-haspopup="dialog" aria-expanded={Boolean(placement)} aria-controls={placement ? placementId : undefined}
              onClick={event => organization.onPlacement(event.currentTarget)}>Placement</Button>
          </div>
        )}
        {(numbers.length > 0 || pools.length > 0) && (
          <div className={styles.rowUses}>
            {numbers.map(text => <span key={text}>{text}</span>)}
            {/* The GM reader spends and restores here, as on Play (study 05-pc-inspector). */}
            {pools.map(pool => gm
              ? <PipCounter key={pool.id} label={pool.label} hideLabel {...poolCounter(pool.id)} />
              : <span key={pool.id} aria-label={`${pool.label}: ${pool.unlimited ? "unlimited" : `${pool.current} of ${pool.capacity}`} uses`}>{counterText(pool, "/")}</span>)}
          </div>
        )}
      </div>
      {pools.map(pool => <FighterPoolActions key={pool.id} poolId={pool.id} />)}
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
  /** Open this feature's full view, e.g. from Play's "Open in Features". */
  focusFeatureId?: PcFeatureId;
  /** Reports the selected feature, so a host can keep it in the URL. */
  onSelect?: (featureId: PcFeatureId | undefined) => void;
  /** Sits at the right end of the search row (the `+ Add feature` menu). */
  toolbarAction?: ReactNode;
};

/** The player-facing overview, full acquired list and single-feature reader. */
export function AcquiredReader({ layout, focusFeatureId, onSelect, toolbarAction }: AcquiredReaderProps) {
  const { sheet, context } = usePcSheetAdapter();
  const save = useBuildSave();
  const [dragging, setDragging] = useState<PcFeatureId>();
  const [picked, setPicked] = useState<PcFeatureId>();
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
  const returnTo = useRef<PcFeatureId | undefined>(undefined);
  const groupId = useId();

  const catalog = usePcCatalogAdapter();
  const owners = sheet.build.classes.flatMap(row => [row.origin.catalogId, row.subclass?.catalogId].filter(id => id !== undefined));
  const details = (catalog?.useDetails ?? (() => undefined))(owners);
  const sourceEntries = featureEntries(sheet, details?.options);
  // A projected maneuver inherits its parent's dice for grouping, but doesn't spend the catalog pool.
  const superiority = new Set<PcPoolId>(sheet.build.pools
    .filter(pool => pool.resourceKey === "superiority-dice" || PC_FEAT_DICE.has(pool.resourceKey ?? "")).map(pool => pool.id));
  const entries = sourceEntries.map(entry => {
    if (entry.parentId && entry.feature.poolIds?.length && superiority.size) {
      entry = { ...entry, feature: { ...entry.feature, poolIds: entry.feature.poolIds.filter(id => !superiority.has(id)) } };
    }
    const placement = readerPlacement(sheet.build, entry.feature);
    return placement ? { ...entry, reference: placement.hidden ?? entry.reference, timelineLevel: placement.level ?? entry.timelineLevel } : entry;
  });
  const selected = entries.find(entry => entry.feature.id === focusFeatureId);
  const selectedFeatureId = selected?.feature.id;
  const parentId = selected?.parentId;
  const needle = q.trim().toLowerCase();
  const referenceCount = entries.filter(entry => entry.reference).length;
  const matched = entries.filter(({ feature }) => !needle || feature.name.toLowerCase().includes(needle)
    || feature.paragraphs.some(text => stripInlineTags(text).toLowerCase().includes(needle)));
  const groups = groupFeatures(matched.filter(entry => !entry.reference), view, sourceSort);
  const hiddenEntries = sortedFeatures(matched.filter(entry => entry.reference), view === "source" ? sourceSort : "name");
  const expanded = showAll || Boolean(needle);
  const canOrganize = context.capabilities.editBuild && entries.length > 0;
  const arranging = canOrganize && organizing;
  const editable = arranging && !save.command.locked;
  const placement = arranging ? sourceEntries.find(entry => entry.feature.id === placing?.featureId) : undefined;
  const pickedEntry = arranging ? entries.find(entry => entry.feature.id === picked) : undefined;
  const move = async (entry: FeatureEntry, change: PlacementChange) => {
    if (!editable) return;
    return save.save(build => placeFeature(build, entry.feature, change), {
      describe: () => change.hidden ? `Moved ${entry.feature.name} to hidden features.`
        : change.level ? `Moved ${entry.feature.name} to level ${change.level}.` : `Showing ${entry.feature.name} in overview.`,
    });
  };
  const dragged = editable ? entries.find(entry => entry.feature.id === dragging) : undefined;
  const drop = (change: PlacementChange) => dragged ? async (id: PcFeatureId) => {
    setDragging(undefined);
    if (id === dragged.feature.id) await move(dragged, change);
  } : undefined;
  const closePlacement = (returnFocus = true) => {
    if (!placing) return;
    const { featureId, anchorRef: { current: trigger } } = placing;
    setPlacing(current => current === placing ? undefined : current);
    if (!returnFocus) return;
    if (trigger.isConnected) trigger.focus();
    requestAnimationFrame(() => {
      if (trigger.isConnected || document.activeElement !== document.body) return;
      const row = [...listRef.current?.querySelectorAll<HTMLElement>("[data-feature-id]") ?? []]
        .find(element => element.dataset.featureId === featureId);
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
    <AcquiredRow key={entry.feature.id} entry={entry} view={view} onOpen={() => {
      setPlacing(undefined);
      setPicked(undefined);
      onSelect?.(entry.feature.id);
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
        picked: entry.feature.id === picked,
        placement: entry.feature.id === placing?.featureId ? placing : undefined,
        defaultLevel: placement?.timelineLevel,
        onPick: trigger => {
          if (entry.feature.id === picked) {
            finishPick();
            return;
          }
          pickTrigger.current = trigger;
          setPlacing(undefined);
          setPicked(entry.feature.id);
        },
        onPlacement: trigger => {
          setPicked(undefined);
          setPlacing(entry.feature.id === placing?.featureId ? undefined : {
            featureId: entry.feature.id,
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
    if (selectedFeatureId) {
      headingRef.current?.focus({ preventScroll: true });
    } else if (returnTo.current) {
      const row = [...listRef.current?.querySelectorAll<HTMLElement>("[data-feature-id]") ?? []]
        .find(element => element.dataset.featureId === returnTo.current);
      (row?.querySelector("button") ?? searchRef.current)?.focus();
      returnTo.current = undefined;
    }
  }, [selectedFeatureId]);

  if (selected) {
    const back = () => {
      returnTo.current = selected.feature.id;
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
          key={selected.feature.id}
          feature={selected.feature}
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
            <strong>{pickedEntry.feature.name}</strong>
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
