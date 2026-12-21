import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode, type RefObject } from "react";
import Dialog from "src/components/Dialog/Dialog.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import type { LiveEncounterController } from "../LiveEncounter/useLiveEncounterController.js";
import styles from "../LiveEncounter/MobilePlayerEncounterView.module.css";
import { EffectBoard, type useEffectPicker, memberLabel } from "./Effects/useEffectPicker.js";
import { StatusPicker } from "./Effects/StatusPicker.js";
import { DnD5eEntityCard } from "./DnD5eEntityCard/DnD5eEntityCard.js";

function pressRow(target: EventTarget) {
  if (!(target instanceof Element) || target.closest("button, input, select, textarea, a, [role=checkbox]")) return;
  const row = target.closest<HTMLElement>("[data-entity-instance-id]");
  if (row?.querySelector(':scope > [role="checkbox"]') && target.closest('[role="button"]') === row) return row;
}

// Delegate to the rows so nested HP editors, badges and the grave retain their own gestures.
function useRowPress(toggle?: (id: number) => void) {
  const timer = useRef<number | undefined>(undefined);
  const held = useRef<HTMLElement | undefined>(undefined);
  const start = useRef({ x: 0, y: 0 });
  const cancel = () => window.clearTimeout(timer.current);
  useEffect(() => cancel, []);
  return {
    onPointerDown(event: PointerEvent) {
      cancel();
      held.current = undefined;
      const row = pressRow(event.target);
      if (!toggle || !row || event.button !== 0 || !event.isPrimary) return;
      start.current = { x: event.clientX, y: event.clientY };
      timer.current = window.setTimeout(() => {
        if (!row.isConnected) return;
        held.current = row;
        toggle(Number(row.dataset.entityInstanceId));
      }, 500);
    },
    onPointerMove(event: PointerEvent) {
      if (Math.hypot(event.clientX - start.current.x, event.clientY - start.current.y) > 10) cancel();
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    onPointerLeave: cancel,
    onClickCapture(event: React.MouseEvent) {
      if (held.current && event.detail && held.current === pressRow(event.target)) {
        event.preventDefault();
        event.stopPropagation();
      }
      held.current = undefined;
    },
    onContextMenu(event: React.MouseEvent) {
      if (toggle && pressRow(event.target)) event.preventDefault();
    },
  };
}

// A phone keyboard can shrink the visual viewport without changing dvh.
// Keep the scrollable action sheet inside the exposed part of the screen.
export function useDrawerViewport(open: boolean) {
  const [style, setStyle] = useState<React.CSSProperties>();
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    if (!open || !viewport) return;
    const fit = () => {
      const bottom = window.innerHeight - viewport.height - viewport.offsetTop;
      setStyle(bottom > 0 ? {
        position: "fixed", bottom, maxHeight: viewport.height,
      } : undefined);
    };
    fit();
    viewport.addEventListener("resize", fit);
    viewport.addEventListener("scroll", fit);
    return () => {
      viewport.removeEventListener("resize", fit);
      viewport.removeEventListener("scroll", fit);
    };
  }, [open]);
  return style;
}

type Board = ReturnType<typeof useEffectPicker>;

export function MobileActions({ board, controller, rows, children }: {
  board: Board;
  controller: LiveEncounterController;
  rows: RefObject<HTMLDivElement | null>;
  children: ReactNode;
}) {
  const { targets } = board;
  const trigger = useRef<HTMLElement | null>(null);
  const picking = targets?.draft?.action === "effect";
  const viewport = useDrawerViewport(picking);
  const [recipient] = targets?.ids ?? [];
  const member = picking && targets.ids.length === 1 ? targets.members.find(m => m.instanceId === recipient) : undefined;
  const press = useRowPress(targets && !picking ? targets.toggle : undefined);
  return <EffectBoard value={board}>
    <div ref={rows} className={styles.rows} {...press}
      onFocusCapture={event => { if (!picking) trigger.current = event.target; }}>
      {children}
    </div>
    {targets && picking && (
      <Dialog isOpen title={member ? memberLabel(member, false) : "Conditions and effects"}
        className={styles.drawer} style={viewport} onClose={targets.cancel} returnFocusRef={trigger}>
        <StatusPicker board={board} targets={targets} />
        {member && <MobileCard controller={controller} member={member} />}
      </Dialog>
    )}
    {targets && targets.selected.length > 0 &&
      <div className={styles.selection} role="group" aria-label="Board selection" hidden={picking}
        onFocusCapture={event => { trigger.current = event.target; }}>
        <strong>{targets.selected.length} selected</strong>
        <button className="btn btn-primary" type="button" onClick={() => board.open()}
          onKeyDown={event => { if (event.repeat && event.key === "Enter") event.preventDefault(); }}>
          Conditions &amp; effects
        </button>
        <button className="btn btn-secondary" type="button" onClick={targets.cancel}>Clear</button>
      </div>}
  </EffectBoard>;
}

export function MobileCard({ controller, member }: { controller: LiveEncounterController; member: DnD5eEntity }) {
  const name = memberLabel(member, false);
  return <EffectBoard value={null}>
    <DnD5eEntityCard entity={{ ...member, name }} redactedName={controller.hpDisplayForEntity(member) === "exact" ? undefined : name} />
  </EffectBoard>;
}
