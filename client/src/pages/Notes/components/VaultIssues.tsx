import type { ReactNode } from "react";
import { FiAlertTriangle } from "react-icons/fi";
import type { NoteOperationIssueDTO, NoteOperationLinkDTO } from "shared/DTO/notes/types.js";
import { count } from "../services/vaultText.js";
import styles from "./VaultMove.module.css";

export function LinkList({ links }: { links: NoteOperationLinkDTO[] }) {
  return (
    <ul className={styles.links}>
      {links.map(({ path, line, excerpt }, index) => (
        // The same line can hold a link twice, and nothing here is reordered.
        // eslint-disable-next-line react/no-array-index-key
        <li key={index}>
          <span className={styles.place}>{path}{line > 0 && `, line ${line}`}</span>
          <code>{excerpt}</code>
        </li>
      ))}
    </ul>
  );
}

function Issue({ issue }: { issue: NoteOperationIssueDTO }) {
  return (
    <li>
      {issue.message}.
      {issue.links.length > 0 && (
        <details>
          <summary>Show {count(issue.links.length, "link")}</summary>
          <LinkList links={issue.links} />
        </details>
      )}
    </li>
  );
}

/** What stands in the way of a change to the vault, or went wrong with it. */
export function Issues({ title, issues, tone, children }: { title: string; issues: NoteOperationIssueDTO[]; tone: "danger" | "warning"; children?: ReactNode }) {
  if (issues.length === 0) return null;
  return (
    <section className={styles.issues} data-tone={tone}>
      <h3><FiAlertTriangle aria-hidden="true" /> {title}</h3>
      {/* A server message has no order to keep and may repeat. */}
      {/* eslint-disable-next-line react/no-array-index-key */}
      <ul>{issues.map((issue, index) => <Issue key={index} issue={issue} />)}</ul>
      {children}
    </section>
  );
}
