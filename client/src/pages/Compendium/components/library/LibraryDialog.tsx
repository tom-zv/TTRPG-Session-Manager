import React, { useState } from "react";
import Dialog from "src/components/Dialog/Dialog.js";
import { SourceList } from "./SourceList.js";
import { VocabularyList } from "./VocabularyList.js";
import browserStyles from "../browser/Browser.module.css";
import styles from "./Library.module.css";

type LibraryView = "sources" | "lists";

const VIEWS: ReadonlyArray<{ value: LibraryView; label: string; about: string }> = [
  {
    value: "sources",
    label: "Sources",
    about: "The book codes in every record's Source field. Imports add the official ones; saving a record with a new code adds it here as homebrew. Name, rename or remove them here.",
  },
  {
    value: "lists",
    label: "Custom lists",
    about: "The values editors offer for open fields such as damage types, conditions and feature families. Add homebrew terms, or relabel built-in ones. Unrelated to sources.",
  },
];

/**
 * The GM's library upkeep, out of the way of browsing: the source registry and the open vocabulary
 * lists. They are separate registries that records name by code, so each has its own view.
 * Every change updates the shared library queries, so open editors offer a new term at once.
 */
export const LibraryDialog: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const [view, setView] = useState<LibraryView>("sources");
  const current = VIEWS.find(entry => entry.value === view) ?? VIEWS[0];
  return (
    <Dialog isOpen onClose={onClose} title="Library" className={styles.dialog}>
      <div className={styles.body}>
        <div className={browserStyles.segmented} role="group" aria-label="Library view">
          {VIEWS.map(entry => (
            <button
              key={entry.value}
              type="button"
              className={`${browserStyles.segment} ${entry.value === view ? browserStyles.segmentActive : ""}`}
              aria-pressed={entry.value === view}
              onClick={() => setView(entry.value)}
            >
              {entry.label}
            </button>
          ))}
        </div>
        <p className={styles.about}>{current.about}</p>
        {view === "sources" ? <SourceList /> : <VocabularyList />}
      </div>
    </Dialog>
  );
};
