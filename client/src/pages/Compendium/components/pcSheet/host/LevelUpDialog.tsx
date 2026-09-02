import { useRef, useState } from "react";
import { FiTrendingUp } from "react-icons/fi";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { usePcSheetAdapter } from "../adapter.js";
import styles from "./LevelUp.module.css";
import { canLevelUp, initialLevelUp, LevelUpBody, type LevelUpState } from "./LevelUpBody.js";

/** "Level up" in the sheet header. The dialog only hosts `LevelUpBody`, which keeps its decisions in one state object. */
export function LevelUpButton() {
  const { sheet } = usePcSheetAdapter();
  const [state, setState] = useState<LevelUpState | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  if (!canLevelUp(sheet)) return null;
  const close = () => setState(null);
  return (
    <>
      <Button ref={triggerRef} size="sm" variant="ghost" icon={<FiTrendingUp aria-hidden="true" />} onClick={() => setState(initialLevelUp(sheet.build))}>
        Level up
      </Button>
      {state && (
        <Dialog isOpen onClose={close} title={`Level up ${sheet.entity.name}`} className={styles.dialog} returnFocusRef={triggerRef}>
          <LevelUpBody state={state} onState={setState} onDone={close} onCancel={close} />
        </Dialog>
      )}
    </>
  );
}
