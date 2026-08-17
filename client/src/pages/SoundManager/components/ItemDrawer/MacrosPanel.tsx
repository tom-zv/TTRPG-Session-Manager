import React, { useState } from "react";
import { LuAudioLines, LuPlus } from "react-icons/lu";
import { Button } from "src/components/Button/Button.js";
import { EmptyState } from "src/components/EmptyState/EmptyState.js";
import { useCollectionQuery } from "../../api/collections/useCollectionQueries.js";
import { CollectionItemsDisplay } from "../CollectionItemsDisplay/CollectionItemsDisplay.js";
import { useCollectionMutations } from "../CollectionItemsDisplay/hooks/useCollectionActions.js";
import CreateCollectionDialog from "../CreateCollectionDialog/CreateCollectionDialog.js";
import styles from "./MacrosPanel.module.css";

/** The Macros tab of the library: every macro, as a drag source, and a way to create one. */
export const MacrosPanel: React.FC = () => {
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const { data: macroList } = useCollectionQuery("macro", -1);
  const { createCollection } = useCollectionMutations(-1, "macro", {
    onAddSuccess: () => setIsCreateOpen(false),
  });
  const openCreate = () => setIsCreateOpen(true);

  return (
    <>
      {macroList?.items?.length === 0 ? (
        <EmptyState
          compact
          headingLevel={3}
          icon={<LuAudioLines />}
          title="No macros yet"
          action={
            <Button variant="primary" size="sm" icon={<LuPlus />} onClick={openCreate}>
              New macro
            </Button>
          }
        >
          A macro plays several sounds together, each with its own delay and volume.
        </EmptyState>
      ) : (
        <div className={styles.macroList}>
          <CollectionItemsDisplay
            collectionType="macro"
            collectionId={-1}
            showActions={true}
            isSelectable={true}
            isDragSource={true}
            isReorderable={false}
          />
          <button type="button" className={styles.newMacro} onClick={openCreate}>
            <LuPlus aria-hidden />
            New macro
          </button>
        </div>
      )}

      {isCreateOpen && (
        <CreateCollectionDialog
          isOpen={isCreateOpen}
          onClose={() => setIsCreateOpen(false)}
          collectionType="macro"
          createCollection={createCollection!}
        />
      )}
    </>
  );
};
