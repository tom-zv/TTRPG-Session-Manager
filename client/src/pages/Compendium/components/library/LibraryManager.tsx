import React, { useContext } from "react";
import { createPortal } from "react-dom";
import { BrowserDetailSlot } from "../browser/BrowserLayout.js";
import { SourceList } from "./SourceList.js";
import { VocabularyList } from "./VocabularyList.js";
import styles from "./Library.module.css";

/**
 * The GM's "Sources & lists": the registered sources on the left, the custom lists by kind in the
 * reader pane beside it (below the sources when there is no pane). Every change updates the shared
 * library queries, so open editors offer a new term at once.
 */
export const LibraryManager: React.FC = () => {
  const reader = useContext(BrowserDetailSlot);
  const lists = <div className={styles.manager}><VocabularyList /></div>;
  return (
    <>
      <div className={styles.manager}><SourceList /></div>
      {reader ? createPortal(lists, reader) : lists}
    </>
  );
};
