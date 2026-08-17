import React from "react";
import { LuLibrary } from "react-icons/lu";
import { LIBRARY_ID, useItemDrawer } from "./ItemDrawerContext.js";
import styles from "./LibraryToggle.module.css";

/** Opens and closes the library drawer. It stays lit while the library is open. */
export const LibraryToggle: React.FC = () => {
  const { isDrawerVisible, showItemDrawer, hideItemDrawer } = useItemDrawer();
  return (
    <button
      type="button"
      className={styles.toggle}
      onClick={isDrawerVisible ? hideItemDrawer : showItemDrawer}
      aria-expanded={isDrawerVisible}
      aria-controls={LIBRARY_ID}
      title={isDrawerVisible ? "Close library" : "Open library"}
    >
      <LuLibrary aria-hidden />
      Library
    </button>
  );
};
