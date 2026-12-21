import { useEffect, useId, useRef, type CSSProperties } from "react";
import { Link } from "react-router-dom";
import { FiX } from "react-icons/fi";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { Button } from "src/components/Button/Button.js";
import { PcSheetAdapterContext } from "src/pages/Compendium/components/pcSheet/adapter.js";
import { PcSheetFrame } from "src/pages/Compendium/components/pcSheet/PcSheetFrame.js";
import { CatalogSpellPreviews } from "src/pages/Compendium/components/pcSheet/play/SpellActionPreview.js";
import { useEscapeWithin } from "src/pages/EncounterManager/hooks/useEscapeWithin.js";
import { boardQuickVitals, useQuickSheetBinding } from "./quickSheetBindings.js";
import type { QuickSheetDock } from "./useQuickSheetDock.js";
import styles from "./QuickSheetPanel.module.css";

export type QuickSheetPanelProps = {
  /** The open board instance. Its vitals come from the board, never from the sheet response. */
  entity: DnD5eEntity;
  /** Every instance this viewer may open here, in board order (the switcher). */
  openable: readonly DnD5eEntity[];
  userId: number;
  isGm: boolean;
  campaignId: number;
  encounterId: number;
  /** Docked over the side panel's measured box, or a bottom sheet (A11-3). */
  dock: QuickSheetDock;
  onSwitch: (instanceId: number) => void;
  /** This board's join and eligibility are current. Until then the open sheet is readable and its commands paused. */
  admitted: boolean;
  onClose: () => void;
};

const entityName = (entity: DnD5eEntity) => entity.displayName ?? entity.name;

/** Switcher labels; copies of one name are told apart by their order on the board. */
function switcherLabels(openable: readonly DnD5eEntity[]): Map<number, string> {
  const counts = new Map<string, number>();
  for (const entity of openable) counts.set(entityName(entity), (counts.get(entityName(entity)) ?? 0) + 1);
  const seen = new Map<string, number>();
  return new Map(openable.map(entity => {
    const name = entityName(entity);
    if ((counts.get(name) ?? 0) < 2) return [entity.instanceId, name];
    const copy = (seen.get(name) ?? 0) + 1;
    seen.set(name, copy);
    return [entity.instanceId, `${name} (copy ${copy})`];
  }));
}

/** The full sheet in Compendium (surfaces U8): the owner's My Characters view, the GM's reader. */
const fullSheetUrl = (templateId: number, isGm: boolean) =>
  `/compendium?entity=${templateId}&tab=play${isGm ? "" : "&view=mine"}`;

/**
 * The encounter quick sheet (surfaces U7): a non-modal panel over the mounted board with the PC's
 * combat essentials. It holds no board state; closing it leaves selection, turn, action source and
 * typed amounts as they were. Mounted only while open.
 */
export function QuickSheetPanel({ entity, openable, userId, isGm, campaignId, encounterId, dock, onSwitch, admitted, onClose }: QuickSheetPanelProps) {
  const panelRef = useRef<HTMLElement>(null);
  const switcherId = useId();
  const name = entityName(entity);
  const binding = useQuickSheetBinding({ userId, isGm, campaignId, templateId: entity.templateId, boardEncounterId: encounterId, admitted });
  useEscapeWithin(panelRef, onClose);

  // Focus the heading on open; follow it from the loading heading to the sheet's own heading unless
  // the user has moved elsewhere meanwhile.
  const focus = useRef<"initial" | "follow" | "done">("initial");
  useEffect(() => {
    if (focus.current === "done") return;
    const panel = panelRef.current;
    const heading = panel?.querySelector<HTMLElement>("h2");
    if (!panel || !heading) return;
    const active = document.activeElement;
    if (focus.current === "initial" || !active || active === document.body || panel.contains(active)) heading.focus();
    focus.current = binding.status === "loading" ? "follow" : "done";
  });

  const unavailableView = (
    <div className={styles.state}>
      <h2 className={styles.stateHeading} tabIndex={-1}>{name}</h2>
      <p>This character&apos;s sheet is not available to you.</p>
      <Button size="sm" onClick={onClose}>Close</Button>
    </div>
  );

  let body;
  if (binding.status === "ready" && binding.adapter) {
    const notice = binding.error ? (
      <div className={styles.notice} role="alert">
        <span>Live updates stopped: {binding.error}</span>
        <Button size="sm" variant="secondary" onClick={binding.retry}>Reconnect</Button>
      </div>
    ) : !binding.ready ? (
      <p className={styles.notice} role="status">Reconnecting… changes are paused.</p>
    ) : undefined;
    body = (
      <PcSheetAdapterContext.Provider value={binding.adapter}>
        <CatalogSpellPreviews>
          <PcSheetFrame
            key={entity.templateId}
            variant="quick"
            layout="compact"
            tab="play"
            onTabChange={() => undefined}
            quickVitals={boardQuickVitals(entity)}
            notice={notice}
            unavailable={unavailableView}
          />
        </CatalogSpellPreviews>
      </PcSheetAdapterContext.Provider>
    );
  } else if (binding.status === "unavailable") {
    body = unavailableView;
  } else if (binding.status === "error") {
    body = (
      <div className={styles.state}>
        <h2 className={styles.stateHeading} tabIndex={-1}>{name}</h2>
        <p role="alert">Could not load the character sheet{binding.error ? `: ${binding.error}` : "."}</p>
        <Button size="sm" variant="secondary" onClick={binding.retry}>Try again</Button>
      </div>
    );
  } else {
    body = (
      <div className={styles.state}>
        <h2 className={styles.stateHeading} tabIndex={-1}>{name}</h2>
        <p role="status">Loading the character sheet…</p>
      </div>
    );
  }

  const labels = switcherLabels(openable);
  return (
    <section
      ref={panelRef}
      className={styles.panel}
      role="dialog"
      aria-modal="false"
      aria-label={name}
      data-placement={dock.placement}
      style={dock.placement === "dock"
        ? { "--quick-dock-left": `${dock.left}px`, "--quick-dock-width": `${dock.width}px` } as CSSProperties
        : undefined}
    >
      <div className={styles.toolbar}>
        {openable.length > 1 ? (
          <span className={styles.switcher}>
            <label htmlFor={switcherId}>Character</label>
            <select id={switcherId} value={entity.instanceId} disabled={!admitted} onChange={event => onSwitch(Number(event.target.value))}>
              {openable.map(candidate => (
                <option key={candidate.instanceId} value={candidate.instanceId}>{labels.get(candidate.instanceId)}</option>
              ))}
            </select>
          </span>
        ) : <span className={styles.title}>Quick sheet</span>}
        <button type="button" className={styles.close} aria-label={`Close ${name} quick sheet`} onClick={onClose}>
          <FiX aria-hidden="true" />
        </button>
      </div>
      <div className={styles.body}>{body}</div>
      <div className={styles.footer}>
        <Link to={fullSheetUrl(entity.templateId, isGm)} className={styles.fullLink}>Open full sheet ↗</Link>
      </div>
    </section>
  );
}
