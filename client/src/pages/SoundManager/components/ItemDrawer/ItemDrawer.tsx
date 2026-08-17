import React, { useEffect, useRef, useState } from "react";
import FolderTree from "src/pages/SoundManager/components/FolderTree/index.js";
import { useCollectionQuery } from "../../api/collections/useCollectionQueries.js";
import deckStyles from "../Deck/Deck.module.css";
import tabStyles from "../Deck/CollectionTabs.module.css";
import styles from "./ItemDrawer.module.css";
import { LIBRARY_ID, useItemDrawer } from "./ItemDrawerContext.js";
import { MacrosPanel } from "./MacrosPanel.js";

type LibraryTab = "files" | "macros";
const TABS: readonly LibraryTab[] = ["files", "macros"];

/**
 * The audio library: a drawer that slides out from behind the playlist panel and pushes the decks
 * aside. LibraryToggle opens and closes it.
 */
const ItemDrawer: React.FC = () => {
  const [activeTab, setActiveTab] = useState<LibraryTab>("files");
  const tabRefs = useRef<Record<LibraryTab, HTMLButtonElement | null>>({ files: null, macros: null });

  const { isDrawerVisible } = useItemDrawer();

  // An empty panel's "Open Library" button goes away as the library opens, which drops focus on
  // <body>; pick it up here. The toggle keeps its own focus.
  useEffect(() => {
    if (isDrawerVisible && document.activeElement === document.body) {
      tabRefs.current[activeTab]?.focus({ preventScroll: true });
    }
  }, [isDrawerVisible, activeTab]);

  // Same query the macro list reads, so the count costs no extra request.
  const { data: macroList } = useCollectionQuery("macro", -1);
  const macroCount = macroList?.items?.length;

  const selectTab = (tab: LibraryTab, focus: boolean) => {
    setActiveTab(tab);
    if (focus) tabRefs.current[tab]?.focus();
  };

  const handleTabKeyDown = (e: React.KeyboardEvent, tab: LibraryTab) => {
    const index = TABS.indexOf(tab);
    let next: LibraryTab | undefined;
    if (e.key === "ArrowRight") next = TABS[(index + 1) % TABS.length];
    else if (e.key === "ArrowLeft") next = TABS[(index - 1 + TABS.length) % TABS.length];
    else if (e.key === "Home") next = TABS[0];
    else if (e.key === "End") next = TABS[TABS.length - 1];
    if (!next) return;
    e.preventDefault();
    selectTab(next, true);
  };

  const tabProps = (tab: LibraryTab) => ({
    id: `library-tab-${tab}`,
    role: "tab" as const,
    type: "button" as const,
    className: tabStyles.tab,
    "aria-selected": activeTab === tab,
    "aria-controls": `library-panel-${tab}`,
    tabIndex: activeTab === tab ? 0 : -1,
    ref: (el: HTMLButtonElement | null) => {
      tabRefs.current[tab] = el;
    },
    onClick: () => selectTab(tab, false),
    onKeyDown: (e: React.KeyboardEvent) => handleTabKeyDown(e, tab),
  });

  return (
    <section
      id={LIBRARY_ID}
      className={styles.drawer}
      data-open={isDrawerVisible || undefined}
      aria-label="Library"
    >
      <header className={styles.header}>
        <div role="tablist" aria-label="Library section" className={tabStyles.tablist}>
          <button {...tabProps("files")}>
            <span className={tabStyles.tabLabel} data-label="Files">
              <span>Files</span>
            </span>
          </button>
          <button {...tabProps("macros")}>
            <span className={tabStyles.tabLabel} data-label="Macros">
              <span>Macros</span>
            </span>
            {macroCount !== undefined && <span className={deckStyles.tabCount}>{macroCount}</span>}
          </button>
        </div>
      </header>

      <div className={styles.content}>
        {/* Both panels stay mounted so folder expansion, selection and scroll survive a switch. */}
        <div
          id="library-panel-files"
          role="tabpanel"
          aria-labelledby="library-tab-files"
          className={styles.panel}
          hidden={activeTab !== "files"}
        >
          <FolderTree />
        </div>

        <div
          id="library-panel-macros"
          role="tabpanel"
          aria-labelledby="library-tab-macros"
          className={styles.panel}
          hidden={activeTab !== "macros"}
        >
          <MacrosPanel />
        </div>
      </div>
    </section>
  );
};

export default ItemDrawer;
