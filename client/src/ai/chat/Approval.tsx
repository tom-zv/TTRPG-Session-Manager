import type { ReactNode } from "react";
import { LuBan, LuCheck, LuCheckCheck, LuX } from "react-icons/lu";
import { ToolIcon } from "./icons.js";
import { ToolDetail } from "./Message.js";
import type { AiApproval } from "shared/domain/ai/chat.js";
import type { AiChatArea } from "./area.js";
import styles from "./Overlay.module.css";

const CHOICE_ICONS: Record<AiApproval["choices"][number]["kind"], ReactNode> = {
  always: <LuCheckCheck aria-hidden="true" />,
  once: <LuCheck aria-hidden="true" />,
  no: <LuX aria-hidden="true" />,
  never: <LuBan aria-hidden="true" />,
};

/** The agent asks before it does something. The buttons stay in reach, however long the thing asked about is. */
export const Approval = ({ approval, waiting, area, onAnswer }: {
  approval: AiApproval; waiting: number; onAnswer: (choiceId: string) => void;
  area: AiChatArea;
}) => (
  <section className={styles.approval} data-card="" aria-label={approval.title}>
    <div className={styles.head}>
      <ToolIcon kind={approval.kind} />
      <h3 title={approval.title}>{approval.title}</h3>
      {waiting > 0 && <span className={styles.waiting} title={`${waiting} more to answer`}>+{waiting}<span className="visually-hidden"> more to answer</span></span>}
    </div>
    {(approval.command || approval.diffs) && (
      // Focusable, so that a long text scrolls with the keyboard.
      <div className={styles.asked} role="group" aria-label="What it wants to do" tabIndex={0}>
        <ToolDetail command={approval.command} diffs={approval.diffs} area={area} />
      </div>
    )}
    <div className={styles.choices}>
      {approval.choices.map(choice => (
        <button key={choice.id} type="button" data-kind={choice.kind} title={choice.label} onClick={() => onAnswer(choice.id)}>
          {CHOICE_ICONS[choice.kind]}
          <span>{choice.label}</span>
        </button>
      ))}
    </div>
  </section>
);
