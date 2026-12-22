import { useCallback, useEffect, useRef, useState } from "react";
import { FiX } from "react-icons/fi";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import styles from "./SheetLossNotice.module.css";

/** The phone's notice leaves by itself; the desktop one stays until dismissed or access returns. */
export const PHONE_LOSS_TIMEOUT = 8000;

/**
 * What may be said about a lost sheet: the public board name read just before the loss. Nothing of the sheet.
 * `gone` records that the board has since stopped offering the PC, so offering it again is a new grant.
 */
type Lost = { instanceId: number; templateId?: number; name?: string };
type Loss = Partial<Lost> & { key: number; scope: string; gone: boolean };

/**
 * The notice that an open My Sheet was lost. Both ways of learning it (the board stops offering the PC, or
 * the sheet watch is refused) report here. Regaining the same PC, dismissing or the phone's timeout clear it.
 */
export function useSheetLoss({ scope, admitted, openable, open, timeout }: {
  /** A new account, campaign or board run forgets any notice. */
  scope: string;
  admitted: boolean;
  openable: readonly DnD5eEntity[];
  /** The PC whose sheet is showing. */
  open?: DnD5eEntity;
  timeout?: number;
}) {
  const [loss, setLoss] = useState<Loss>();
  const reader = useRef<(Lost & { scope: string }) | undefined>(undefined);
  const count = useRef(0);
  // A new key restarts the phone's timer. A second report of one loss never drops the name already known.
  const note = useCallback((lost: Lost) => {
    const key = ++count.current;
    setLoss(current => {
      const known = current?.scope === scope && current.instanceId === lost.instanceId ? current : undefined;
      return { instanceId: lost.instanceId, templateId: lost.templateId ?? known?.templateId, name: lost.name ?? known?.name, key, scope, gone: false };
    });
  }, [scope]);
  /** The watch was refused: the board still knows the name it showed. */
  const refused = useCallback((instanceId: number) => {
    const last = reader.current?.scope === scope && reader.current.instanceId === instanceId ? reader.current : undefined;
    note(last ?? { instanceId });
  }, [note, scope]);

  useEffect(() => {
    const last = reader.current?.scope === scope ? reader.current : undefined;
    if (open) reader.current = { scope, instanceId: open.instanceId, templateId: open.templateId, name: open.displayName ?? open.name };
    if (!admitted) return;
    if (last && !openable.some(pc => pc.instanceId === last.instanceId)) {
      note(last);
      if (!open) reader.current = undefined;
    } else if (!open) reader.current = undefined;
  }, [scope, admitted, openable, open, note]);

  // A grant that returns ends the notice. It has to have been gone first: the refusal can beat the board.
  useEffect(() => {
    if (!admitted || !loss) return;
    const offered = openable.some(pc => loss.templateId !== undefined ? pc.templateId === loss.templateId : pc.instanceId === loss.instanceId);
    if (!offered && !loss.gone) setLoss({ ...loss, gone: true });
    else if (offered && loss.gone) setLoss(undefined);
  }, [admitted, openable, loss]);

  // Keyed by the notice itself, so an earlier loss's timer never clears a newer one with the same words.
  const key = loss?.key;
  useEffect(() => {
    if (key === undefined || timeout === undefined) return;
    const timer = setTimeout(() => setLoss(current => current?.key === key ? undefined : current), timeout);
    return () => clearTimeout(timer);
  }, [key, timeout]);

  const dismiss = useCallback(() => setLoss(undefined), []);
  return { loss: loss?.scope === scope ? loss : undefined, refused, dismiss };
}

export function SheetLossNotice({ loss, reading, onDismiss }: {
  loss: { name?: string } | undefined;
  /** A sheet is showing: the notice sits above it, clear of its controls. */
  reading?: boolean;
  onDismiss: () => void;
}) {
  if (!loss) return null;
  return (
    <div className={styles.anchor} data-reading={reading || undefined}>
      <div className={styles.notice}>
        <span role="status">{loss.name ? `${loss.name}’s sheet is unavailable.` : "My Sheet closed because you no longer have access."}</span>
        <button type="button" aria-label="Dismiss notice" onClick={onDismiss}><FiX aria-hidden="true" /></button>
      </div>
    </div>
  );
}
