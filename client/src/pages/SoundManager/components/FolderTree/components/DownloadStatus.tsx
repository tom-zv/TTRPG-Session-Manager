import React, { useId, useState } from "react";
import { LuCircleAlert, LuCircleCheck, LuX } from "react-icons/lu";
import { Spinner } from "src/components/Spinner/Spinner.js";
import { DownloadProgress } from "../hooks/useDownloadProgress.js";
import { useFolderTree } from "../context/FolderTreeContext.js";
import styles from "../FolderTree.module.css";

interface DownloadStatusProps {
  jobId: string;
  folderId: number;
  level: number;
  progress: DownloadProgress;
}

/** The state of one download job inside a folder: progress, failure, or done. */
const DownloadStatus: React.FC<DownloadStatusProps> = ({ jobId, folderId, level, progress }) => {
  const { dismissDownloadProgress, retryDownload, retryDownloadItem } = useFolderTree();
  const [showDetails, setShowDetails] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);
  const detailsId = useId();

  /** Run a retry; a refusal stays on the entry so the GM can read it and try again. */
  const retry = async (start: () => Promise<string | null>) => {
    setRetrying(true);
    setRetryError(null);
    try {
      setRetryError(await start());
    } catch (error) {
      setRetryError(error instanceof Error ? error.message : "Could not start the download");
    } finally {
      setRetrying(false);
    }
  };
  const retryButton = (label: string, start: () => Promise<string | null>) => (
    <button type="button" className={styles.jobToggle} disabled={retrying} onClick={() => void retry(start)}>
      {label}
    </button>
  );
  const retryAlert = retryError && <p className={styles.jobMessage} role="alert">{retryError}</p>;

  const dismiss = (
    <button
      type="button"
      className={styles.actionButton}
      aria-label="Dismiss download status"
      title="Dismiss"
      onClick={() => dismissDownloadProgress(jobId, folderId)}
    >
      <LuX aria-hidden="true" />
    </button>
  );

  const levelStyle = { "--tree-level": level } as React.CSSProperties;
  const fileErrors = progress.fileErrors ?? [];

  if (progress.endedWhileDisconnected) {
    return (
      <div className={`${styles.job} ${styles.jobFailed}`} style={levelStyle} role="status">
        <div className={styles.jobHead}>
          <LuCircleAlert className={styles.jobIcon} aria-hidden="true" />
          <span className={styles.jobTitle}>Finished while disconnected</span>
          {dismiss}
        </div>
        <p className={styles.jobMessage}>The result was missed, so the library was reloaded.</p>
      </div>
    );
  }

  if (progress.jobError) {
    return (
      <div className={`${styles.job} ${styles.jobFailed}`} style={levelStyle} role="alert">
        <div className={styles.jobHead}>
          <LuCircleAlert className={styles.jobIcon} aria-hidden="true" />
          <span className={styles.jobTitle}>Download job failed</span>
          {progress.request && retryButton("Retry", () => retryDownload(jobId, folderId))}
          {dismiss}
        </div>
        <p className={styles.jobMessage}>{progress.jobError.message}</p>
        {retryAlert}
      </div>
    );
  }

  const hasTotal = progress.total > 0;

  if (fileErrors.length > 0) {
    // A failed item does not end the job: until it completes, the count keeps moving.
    const failed = `${fileErrors.length} file${fileErrors.length === 1 ? "" : "s"} failed`;
    const title = progress.complete
      ? `${failed} to download`
      : hasTotal
        ? `Downloading ${progress.index} of ${progress.total} · ${failed}`
        : `Downloading… · ${failed}`;
    return (
      <div
        className={`${styles.job} ${styles.jobFailed}`}
        style={levelStyle}
        role={progress.complete ? "alert" : undefined}
      >
        <div className={styles.jobHead}>
          <LuCircleAlert className={styles.jobIcon} aria-hidden="true" />
          <span className={styles.jobTitle}>{title}</span>
          <button
            type="button"
            className={styles.jobToggle}
            aria-expanded={showDetails}
            aria-controls={detailsId}
            onClick={() => setShowDetails((open) => !open)}
          >
            {showDetails ? "Hide details" : "Show details"}
          </button>
          {progress.complete && dismiss}
        </div>
        {!progress.complete && hasTotal && (
          <progress
            className={styles.progress}
            value={progress.index}
            max={progress.total}
            aria-label="Download progress"
          />
        )}
        {showDetails && (
          <ul id={detailsId} className={styles.errorList}>
            {fileErrors.map((error, index) => (
              <li key={`error-${jobId}-${index}`} className={styles.errorItem}>
                <span className={styles.errorFileName}>{error.title || "Unknown file"}</span>
                {error.url && <span className={styles.errorFileUrl}>{error.url}</span>}
                <span className={styles.jobMessage}>{error.message}</span>
                {error.url && retryButton("Retry this file", () => retryDownloadItem(jobId, folderId, index))}
              </li>
            ))}
          </ul>
        )}
        {retryAlert}
      </div>
    );
  }

  if (progress.complete) {
    return (
      <div className={styles.job} style={levelStyle} role="status">
        <div className={styles.jobHead}>
          <LuCircleCheck className={`${styles.jobIcon} ${styles.jobDone}`} aria-hidden="true" />
          <span className={styles.jobTitle}>Download complete</span>
          {dismiss}
        </div>
      </div>
    );
  }

  return (
    <div className={styles.job} style={levelStyle}>
      <div className={styles.jobHead}>
        {!hasTotal && progress.state !== "queued" && <Spinner size="sm" />}
        <span className={styles.jobTitle}>
          {progress.state === "queued"
            ? "Queued"
            : hasTotal ? `Downloading ${progress.index} of ${progress.total}` : "Downloading…"}
        </span>
      </div>
      {hasTotal && progress.state !== "queued" && (
        <progress
          className={styles.progress}
          value={progress.index}
          max={progress.total}
          aria-label="Download progress"
        />
      )}
    </div>
  );
};

export default DownloadStatus;
