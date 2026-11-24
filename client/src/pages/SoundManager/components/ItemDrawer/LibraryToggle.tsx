import React from "react";
import { useLocation } from "react-router-dom";
import { LuLibrary } from "react-icons/lu";
import { useKeyboardShortcuts } from "src/app/contexts/KeyboardShortcutsContext.js";
import { LIBRARY_ID, useItemDrawer } from "./ItemDrawerContext.js";
import styles from "./LibraryToggle.module.css";

/** Opens and closes the library drawer. It stays lit while the library is open. */
export const LibraryToggle: React.FC = () => {
  const isActive = useLocation().pathname === "/sound-manager";
  const { isDrawerVisible, showItemDrawer, hideItemDrawer } = useItemDrawer();

  useKeyboardShortcuts({
    id: "sound-manager-library",
    title: "Sound Manager",
    priority: 12,
    enabled: isActive,
    shortcuts: [
      {
        id: "sm-toggle-library",
        bindings: [{ key: "l" }],
        label: "Toggle Library drawer",
        section: "view",
        action: () => {
          if (isDrawerVisible) hideItemDrawer();
          else showItemDrawer();
        },
      },
      {
        id: "sm-close-library-esc",
        bindings: [{ key: "Escape" }],
        label: "Close Library drawer",
        section: "view",
        hidden: !isDrawerVisible,
        action: () => {
          if (!isDrawerVisible) return false;
          hideItemDrawer();
        },
      },
    ],
  });

  return (
    <button
      type="button"
      className={styles.toggle}
      onClick={isDrawerVisible ? hideItemDrawer : showItemDrawer}
      aria-expanded={isDrawerVisible}
      aria-controls={LIBRARY_ID}
      aria-keyshortcuts="l"
      title={isDrawerVisible ? "Close library (l)" : "Open library (l)"}
    >
      <LuLibrary aria-hidden />
      Library
    </button>
  );
};
