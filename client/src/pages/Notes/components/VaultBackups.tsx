import { useEffect, useRef, useState, type RefObject } from "react";
import { FiAlertTriangle, FiArchive } from "react-icons/fi";
import type { NoteBackupDTO, NoteBackupReason, NoteBackupRunningDTO, NoteBackupsDTO } from "shared/DTO/notes/types.js";
import { Badge } from "src/components/Badge/Badge.js";
import { Button } from "src/components/Button/Button.js";
import { ConfirmDialog } from "src/components/ConfirmDialog/ConfirmDialog.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { EmptyState } from "src/components/EmptyState/EmptyState.js";
import { useBackupAction, useNoteBackups, type BackupAction, type BackupOutcome } from "../api/query/useNoteQueries.js";
import styles from "./VaultBackups.module.css";

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const formatTime = (iso: string) => dateTime.format(new Date(iso));

const count = (amount: number, one: string, many = one + "s") => `${amount.toLocaleString()} ${amount === 1 ? one : many}`;

function formatSize(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit++;
  }
  return `${value.toLocaleString(undefined, { maximumFractionDigits: unit > 0 && value < 10 ? 1 : 0 })} ${units[unit]}`;
}

const RUNNING_TEXT: Record<NoteBackupRunningDTO["kind"], string> = {
  backup: "Backing up the vault",
  daily: "Making the daily backup",
  verify: "Verifying a backup",
  recovery: "Recovering a backup",
};

const REASON_TEXT: Record<NoteBackupReason, string> = { manual: "Manual", daily: "Daily", "before-change": "Before a move", other: "Other" };

const foundDamage = (outcome: BackupOutcome) => outcome.kind !== "recovery" && outcome.backup.check?.result === "damaged";

function outcomeText(outcome: BackupOutcome): string {
  if (outcome.kind === "recovery") {
    const { folder, files, folders } = outcome.recovery;
    return `Recovered ${count(files, "file")} and ${count(folders, "folder")} into “${folder}” in the backup location. Every file was checked.`;
  }
  const { takenAt, contents, check } = outcome.backup;
  if (check?.result === "damaged") return `The backup of ${formatTime(takenAt)} is damaged. Back up now to have a good one.`;
  if (outcome.kind === "verify") return `The backup of ${formatTime(takenAt)} is complete and undamaged.`;
  return `Backed up and verified ${count(contents?.files ?? 0, "file")}.`;
}

function damagedText({ damagedFiles, damagedPaths }: NonNullable<NoteBackupDTO["check"]>): string {
  if (damagedFiles === 0) return "The list of what this backup holds is damaged.";
  const more = damagedFiles - damagedPaths.length;
  return `Damaged or missing: ${damagedPaths.join(", ")}${more > 0 ? ` and ${count(more, "more file", "more files")}` : ""}.`;
}

interface BackupRowProps {
  backup: NoteBackupDTO;
  busy: boolean;
  onVerify: () => void;
  onRecover: () => void;
}

function BackupRow({ backup, busy, onVerify, onRecover }: BackupRowProps) {
  const { takenAt, contents, check } = backup;
  const time = formatTime(takenAt);
  const damaged = check?.result === "damaged";
  return (
    <li className={styles.backup} aria-label={`Backup of ${time}`}>
      <div className={styles.info}>
        <time className={styles.time} dateTime={takenAt}>{time}</time>
        {contents && <Badge appearance="outline">{REASON_TEXT[contents.reason]}</Badge>}
        {contents && <span className={styles.meta}>{count(contents.files, "file")}, {formatSize(contents.bytes)}</span>}
        {damaged && <Badge tone="danger">Damaged</Badge>}
        {check?.result === "verified" && <Badge tone="success">Verified {formatTime(check.checkedAt)}</Badge>}
        {!check && <Badge>Not verified</Badge>}
      </div>
      <div className={styles.actions}>
        <ActionButton size="sm" busy={busy} onClick={onVerify}>Verify</ActionButton>
        {!damaged && <ActionButton size="sm" busy={busy} onClick={onRecover}>Recover…</ActionButton>}
      </div>
      {damaged && <p className={styles.damage}>{damagedText(check)}</p>}
    </li>
  );
}

interface ActionButtonProps {
  size?: "sm";
  variant?: "primary";
  busy: boolean;
  onClick: () => void;
  children: string;
}

/** Off while something runs, but still focusable: a disabled button would drop the focus of who pressed it. */
function ActionButton({ busy, onClick, ...rest }: ActionButtonProps) {
  return (
    <Button
      {...rest}
      className={styles.action}
      aria-disabled={busy || undefined}
      aria-describedby={busy ? "vault-backups-running" : undefined}
      onClick={() => { if (!busy) onClick(); }}
    />
  );
}

/** What the last backup left out. Links are named, because their files are in no backup. */
function Exclusions({ backup }: { backup: NoteBackupDTO | undefined }) {
  if (!backup?.contents) return null;
  const { hidden, symlinks, symlinkPaths, special } = backup.contents.excluded;
  const parts = [
    hidden > 0 && count(hidden, "hidden entry", "hidden entries"),
    symlinks > 0 && count(symlinks, "link"),
    special > 0 && count(special, "special file"),
  ].filter(part => part !== false);
  if (parts.length === 0) return null;
  const more = symlinks - symlinkPaths.length;
  return (
    <p className={styles.hint}>
      The newest backup left out {parts.join(", ")}.
      {symlinks > 0 && ` Links: ${symlinkPaths.join(", ")}${more > 0 ? ` and ${more.toLocaleString()} more` : ""}.`}
    </p>
  );
}

interface BackupListProps {
  data: NoteBackupsDTO;
  /** The action this page sent and has no answer to yet. */
  sent: BackupAction | null;
  onAct: (action: BackupAction) => void;
}

function BackupList({ data, sent, onAct }: BackupListProps) {
  const [recovering, setRecovering] = useState<NoteBackupDTO | null>(null);
  const { vaultId, vaultAvailable, backups, storedBytes } = data;
  const running = data.running ?? (sent && { kind: sent.kind, filesDone: 0, filesTotal: 0 });
  const busy = running !== null;
  // The question is void once the backup turns out damaged or is gone.
  const asked = recovering && backups.find(({ id, check }) => id === recovering.id && check?.result !== "damaged");
  const total = running?.filesTotal ?? 0;

  return (
    <>
      {vaultAvailable ? (
        <p className={styles.hint}>
          A backup holds every visible file and folder of the vault. Hidden folders such as <code>.obsidian</code> and{" "}
          <code>.trash</code>, and links to other places, are left out. Unsaved drafts are not on disk yet, so they are
          not in a backup.
        </p>
      ) : (
        <p className={styles.problem}>
          <FiAlertTriangle aria-hidden="true" />
          {vaultId
            ? "The vault’s folder is missing, so it cannot be backed up. Its backups can still be verified and recovered."
            : "The vault’s folder is missing, and this backup location holds no backups of it."}
        </p>
      )}
      <Exclusions backup={backups[0]} />
      <div className={styles.toolbar}>
        {vaultAvailable && vaultId && (
          <ActionButton variant="primary" busy={busy} onClick={() => onAct({ kind: "backup", vaultId })}>Back up now</ActionButton>
        )}
        {backups.length > 0 && (
          <span className={styles.meta}>{count(backups.length, "backup")}, {formatSize(storedBytes)} on disk</span>
        )}
      </div>
      {running && (
        <div className={styles.running} id="vault-backups-running">
          <span>
            {RUNNING_TEXT[running.kind]}
            {total > 0 ? `: ${running.filesDone.toLocaleString()} of ${count(total, "file")}.` : "…"}{" "}
            Other actions wait until this is done.
          </span>
          <progress
            aria-label={RUNNING_TEXT[running.kind]}
            {...(total > 0 && { value: running.filesDone, max: total })}
          />
        </div>
      )}
      {backups.length === 0 && vaultAvailable && !running && <p className={styles.hint}>No backups yet.</p>}
      {backups.length > 0 && (
        <ul className={styles.list} aria-label="Backups, newest first">
          {backups.map(backup => (
            <BackupRow
              key={backup.id}
              backup={backup}
              busy={busy}
              onVerify={() => { if (vaultId) onAct({ kind: "verify", vaultId, backupId: backup.id }); }}
              onRecover={() => setRecovering(backup)}
            />
          ))}
        </ul>
      )}
      <ConfirmDialog
        isOpen={Boolean(asked)}
        title="Recover this backup?"
        message={asked
          ? `The backup of ${formatTime(asked.takenAt)} is written into a new folder in the backup location. Your vault stays as it is.`
          : ""}
        confirmLabel="Recover"
        onConfirm={() => {
          setRecovering(null);
          if (asked && vaultId) onAct({ kind: "recovery", vaultId, backupId: asked.id });
        }}
        onCancel={() => setRecovering(null)}
      />
    </>
  );
}

interface VaultBackupsProps {
  /** The vault of the note list; null when that could not be loaded, which is when backups matter most. */
  vaultId: string | null;
  enabled: boolean;
  isOpen: boolean;
  onOpen: () => void;
  onClose: () => void;
  /** The button that stays on the page. The warning's own button goes away with the warning. */
  openerRef: RefObject<HTMLButtonElement | null>;
}

/** The warning about a failed daily backup, and the dialog to back up, verify and recover. */
export function VaultBackups({ vaultId, enabled, isOpen, onOpen, onClose, openerRef }: VaultBackupsProps) {
  const action = useBackupAction();
  const list = useNoteBackups(vaultId, { enabled, watching: action.isPending });
  const { refetch } = list;
  const contentRef = useRef<HTMLDivElement>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  /** Set when the warning's button opened the dialog: a backup that succeeds takes that button away. */
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const data = list.data;
  const failure = data?.dailyFailure;

  // Another page or the server may have made one since the list was read.
  useEffect(() => {
    if (isOpen && enabled) void refetch();
  }, [enabled, isOpen, refetch]);

  // An action can remove the button that started it: a backup found damaged is no longer recoverable.
  useEffect(() => {
    if (isOpen && !action.isIdle && contentRef.current && document.activeElement === document.body) resultRef.current?.focus();
  }, [action.isIdle, isOpen, data]);

  const openFromWarning = () => {
    // Not while the sidebar with the lasting button is collapsed.
    returnFocusRef.current = openerRef.current?.offsetParent ? openerRef.current : null;
    onOpen();
  };

  const close = () => {
    onClose();
    returnFocusRef.current = null;
    // The result was read. The next opening starts with the list.
    if (!action.isPending) action.reset();
  };

  return (
    <>
      {failure && (
        <div className={styles.warning} role="status">
          <FiAlertTriangle aria-hidden="true" />
          <span>The daily backup failed ({formatTime(failure.failedAt)}). {failure.message}.</span>
          <Button size="sm" variant="ghost" aria-haspopup="dialog" onClick={openFromWarning}>Open vault backups</Button>
        </div>
      )}
      <Dialog
        isOpen={isOpen}
        onClose={close}
        title="Vault backups"
        className={styles.dialog}
        contentRef={contentRef}
        returnFocusRef={returnFocusRef}
      >
        <div className={styles.body}>
          {!data && list.isFetching && <p className={styles.hint} role="status">Loading backups…</p>}
          {list.isError && (
            <p className={styles.problem} role="alert">
              <FiAlertTriangle aria-hidden="true" />
              {list.error.message}
              <Button size="sm" onClick={() => void refetch()}>Retry</Button>
            </p>
          )}
          {data?.location === "unset" && (
            <EmptyState compact headingLevel={3} icon={<FiArchive />} title="Choose a backup folder">
              <p>
                Set <code>NOTES_BACKUP_DIR</code> in <code>server/.env</code> to the path of an existing folder outside
                your vault, then restart the server. A folder on another disk also protects against losing this one.
              </p>
            </EmptyState>
          )}
          {data?.location === "unusable" && (
            <EmptyState
              compact
              headingLevel={3}
              icon={<FiAlertTriangle />}
              title="The backup folder cannot be used"
              action={<Button loading={list.isFetching} onClick={() => void refetch()}>Retry</Button>}
            >
              <p>{data.locationProblem}.</p>
            </EmptyState>
          )}
          {/* Always there, so that what it says next is announced. */}
          <div ref={resultRef} className={styles.result} role="status" tabIndex={-1}>
            {action.isSuccess && <p className={foundDamage(action.data) ? styles.damage : styles.success}>{outcomeText(action.data)}</p>}
          </div>
          {action.isError && (
            <p className={styles.problem} role="alert">
              <FiAlertTriangle aria-hidden="true" />
              {action.error.message}
            </p>
          )}
          {data?.location === "ready" && (
            <BackupList data={data} sent={action.isPending ? action.variables : null} onAct={action.mutate} />
          )}
        </div>
      </Dialog>
    </>
  );
}
