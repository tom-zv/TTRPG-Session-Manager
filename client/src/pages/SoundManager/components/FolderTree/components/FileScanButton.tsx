import React, { useState } from "react";
import AudioApi from "src/pages/SoundManager/api/AudioApi.js";
import { Spinner } from "src/components/Spinner/Spinner.js";
import { VscSync } from "react-icons/vsc";
import styles from "../FolderTree.module.css";

interface FileScanButtonProps {
  onScanComplete?: () => Promise<void>;
}

const FileScanButton: React.FC<FileScanButtonProps> = ({ onScanComplete }) => {
  const [isScanning, setIsScanning] = useState(false);

  const handleScanClick = async (e: React.MouseEvent) => {
    e.stopPropagation(); // Prevent triggering folder click
    setIsScanning(true);
    try {
      const res = await AudioApi.scanAudioLibrary();

      // Call the callback to trigger data refresh if provided
      if (onScanComplete && res.success) {
        await onScanComplete();
      }
    } finally {
      setIsScanning(false);
    }
  };

  return (
    <button
      type="button"
      className={styles.actionButton}
      onClick={handleScanClick}
      disabled={isScanning}
      aria-busy={isScanning || undefined}
      aria-label="Scan library for new files"
      title="Scan for new files"
    >
      {isScanning ? <Spinner size="sm" /> : <VscSync aria-hidden="true" />}
    </button>
  );
};

export default FileScanButton;
