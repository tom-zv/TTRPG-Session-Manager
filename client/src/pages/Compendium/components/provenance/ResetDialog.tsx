import React, { useCallback, useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import Dialog from "src/components/Dialog/Dialog.js";
import { usePcCatalogAdapter, type PcCatalogAdapter } from "../pcSheet/catalogAdapter.js";
import { diffFields, type FieldChange } from "./diffFields.js";
import { useAsyncAction } from "./useAsyncAction.js";
import browserStyles from "../browser/Browser.module.css";
import styles from "./Provenance.module.css";

type ResetDialogProps = {
  /** The record's name. */
  name: string;
  /** "spell", "item", "entity" or "option", for the wording. */
  noun: string;
  /** The record as it is now, in the shape `loadOfficial` returns (or a read with the same field names). */
  current: unknown;
  /** Top-level write fields the official body may omit; see `diffFields`. */
  optionalKeys?: readonly string[];
  /** The query key of the official read, inside the family's viewer-scoped keys. */
  officialKey: readonly unknown[];
  loadOfficial: () => Promise<unknown>;
  /** Restores the official version. */
  reset: () => Promise<unknown>;
  onClose: () => void;
  /** After a successful reset; the caller closes the dialog. */
  onReset: (answer: unknown) => void;
};

const Lines: React.FC<{ lines: string[]; tone: "removed" | "added" }> = ({ lines, tone }) => (lines.length === 0
  ? <span className={styles.empty}>Empty</span>
  : (
    <ul className={`${styles.value} ${styles[tone]}`}>
      {lines.map((line, index) => <li key={index}>{line}</li>)}
    </ul>
  ));

const DiffTable: React.FC<{ changes: FieldChange[] }> = ({ changes }) => (
  <div className={styles.diffScroll}>
    <table className={styles.diff}>
      <caption className={browserStyles.visuallyHidden}>Fields that change</caption>
      <thead>
        <tr><th scope="col">Field</th><th scope="col">Now</th><th scope="col">Official</th></tr>
      </thead>
      <tbody>
        {changes.map(change => (
          <tr key={change.path}>
            <th scope="row">{change.label}</th>
            <td data-label="Now"><Lines lines={change.current} tone="removed" /></td>
            <td data-label="Official"><Lines lines={change.official} tone="added" /></td>
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);

/** Reads one linked option for its name. A hook per option, so each is its own component. */
const OptionNameRead: React.FC<{ catalog: PcCatalogAdapter; id: number; onName: (id: number, name: string) => void }> = ({ catalog, id, onName }) => {
  const name = catalog.useDetail(id).data?.name;
  useEffect(() => {
    if (name !== undefined) onName(id, name);
  }, [id, name, onName]);
  return null;
};

/**
 * "Reset to official": reads the stored official version, lists the fields that would change side
 * by side, and restores it on confirm. A failed reset keeps the dialog open with the error.
 */
export const ResetDialog: React.FC<ResetDialogProps> = ({
  name, noun, current, optionalKeys, officialKey, loadOfficial, reset, onClose, onReset,
}) => {
  // Always read now: an import since the last look may have changed the official version.
  const official = useQuery({ queryKey: officialKey, queryFn: loadOfficial, gcTime: 0, staleTime: 0, retry: false });
  const action = useAsyncAction();
  // An option's changed links name the options they point at, read through the catalog where there is one.
  const catalog = usePcCatalogAdapter();
  const [names, setNames] = useState<Readonly<Record<number, string>>>({});
  const remember = useCallback((id: number, name: string) => setNames(known => known[id] === name ? known : { ...known, [id]: name }), []);
  const unnamed = new Set<number>();
  const changes = official.data === undefined ? [] : diffFields(current, official.data, {
    optionalKeys,
    optionName: id => {
      if (names[id] === undefined) unnamed.add(id);
      return names[id];
    },
  });
  const confirm = async () => {
    const result = await action.run(reset);
    if (result.ok) onReset(result.answer);
  };
  return (
    <Dialog isOpen onClose={onClose} title={`Reset ${name} to official?`}>
      {catalog && [...unnamed].map(id => <OptionNameRead key={id} catalog={catalog} id={id} onName={remember} />)}
      <div className={styles.dialog}>
        <p>
          This {noun} goes back to the official version. Its campaigns, visibility and the links other records
          have to it stay.
        </p>
        {official.isPending && <p role="status">Reading the official version…</p>}
        {official.error && <p className={browserStyles.statusError} role="alert">{official.error.message}</p>}
        {official.data !== undefined && (changes.length > 0
          ? <DiffTable changes={changes} />
          : <p role="status">Nothing differs from the official version. Resetting only clears the edited mark.</p>)}
        {action.error && <p className={browserStyles.statusError} role="alert">{action.error.message}</p>}
        <div className={browserStyles.actionRow}>
          <button type="button" className={browserStyles.secondaryButton} onClick={onClose}>Cancel</button>
          <button
            type="button"
            className={browserStyles.primaryButton}
            disabled={official.data === undefined || action.pending}
            onClick={() => void confirm()}
          >
            {action.pending ? "Resetting…" : "Reset to official"}
          </button>
        </div>
      </div>
    </Dialog>
  );
};
