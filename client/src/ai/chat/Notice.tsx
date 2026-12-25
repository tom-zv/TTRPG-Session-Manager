import { LuX } from "react-icons/lu";
import type { AiNotice } from "shared/domain/ai/chat.js";
import { Button } from "src/components/Button/Button.js";
import styles from "./Overlay.module.css";

/** A card above the input about something that went wrong. Escape in the panel closes it (`ChatPanel`). */
export const Notice = ({ notice, onClose, onRetry }: { notice: AiNotice; onClose?: () => void; onRetry?: () => void }) => (
  <div className={styles.notice} data-card="" data-tone={notice.tone} role={notice.tone === "error" ? "alert" : "status"}>
    <div className={styles.head}>
      <h3>{notice.title}</h3>
      {onClose && (
        <button type="button" className={styles.close} aria-label="Close" onClick={onClose}>
          <LuX aria-hidden="true" />
        </button>
      )}
    </div>
    <p>{notice.message}</p>
    {notice.command && <code className={styles.run}>{notice.command}</code>}
    {notice.detail && <pre className={styles.detail} tabIndex={0} aria-label="What its program wrote last">{notice.detail}</pre>}
    {notice.canRetry && onRetry && <div><Button size="sm" onClick={onRetry}>Send again</Button></div>}
  </div>
);
