import Dialog from "src/components/Dialog/Dialog.js";
import { Button } from "src/components/Button/Button.js";
import { FormErrorAlert, FormField } from "src/components/FormControls/index.js";
import { downloadAudioUrls, uploadAudioFiles } from "src/pages/SoundManager/api/files/fileApi.js";
import { useState, useRef, FormEvent } from "react";
import { AudioType } from "shared/audio/types.js";
import styles from "./dialogForm.module.css";

type CreateFileDialogProps = {
  isOpen: boolean;
  folderId: number;
  type?: AudioType;
  onClose: () => void;
  onFileDownload: (jobId: string, folderId: number, error?: string) => void;
  reloadFolder: () => void;
};

// Audio type options for dropdown
const AUDIO_TYPE_OPTIONS: AudioType[] = ["music", "sfx", "ambience", "any"];

const CreateFileDialog: React.FC<CreateFileDialogProps> = ({
  isOpen,
  folderId,
  type,
  onClose,
  onFileDownload,
  reloadFolder
}) => {
  // Form state
  const [formData, setFormData] = useState({
    fileName: "",
    url: "",
    fileType: type || "any" as AudioType,
  });
  const [files, setFiles] = useState<File[]>([]);
  const [urlInputActive, setUrlInputActive] = useState<boolean>(false);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [formError, setFormError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    const { name, value } = e.target;
    setFormData(prev => ({ ...prev, [name]: value }));
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      const selectedFiles = Array.from(e.target.files);
      setFiles(selectedFiles);
      
      // One file: its name is the default. Several keep their own names, so the field is cleared.
      if (selectedFiles.length > 1) {
        setFormData(prev => ({ ...prev, fileName: "" }));
      } else if (!formData.fileName) {
        const nameWithoutExtension = selectedFiles[0].name.split(".").slice(0, -1).join(".");
        setFormData(prev => ({ ...prev, fileName: nameWithoutExtension }));
      }
    }
  };

  const toggleInputMode = (useUrl: boolean) => {
    if (useUrl !== urlInputActive) {
      // Reset related state when switching modes
      if (useUrl) {
        setFiles([]);
        if (fileInputRef.current) {
          fileInputRef.current.value = "";
        }
      } else {
        setFormData(prev => ({ ...prev, url: "" }));
      }
      setUrlInputActive(useUrl);
    }
  };

  const validateForm = (): boolean => {
    setFormError(null);
    // Basic validation
    if (urlInputActive) {
      if (!formData.url.trim()) {
        setFormError("Please enter a URL");
        return false;
      }
      
      try {
        // Basic URL validation
        new URL(formData.url);
      } catch {
        setFormError("Please enter a valid URL");
        return false;
      }
    } else if (files.length === 0) {
      setFormError("Please select at least one file to upload");
      return false;
    }

    return true;
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    
    if (!validateForm()) return;
    
    setIsSubmitting(true);
    
    try {
      if (files.length > 0) {
        
          const fileData = {
            name: files.length === 1 ? formData.fileName : "",
            audioType: formData.fileType,
            folderId,
          };
          
          const response = await uploadAudioFiles(files, fileData);
        
        if (response.success) {
          reloadFolder();
        } else {
          throw new Error(response.error || "Unknown error during upload");
        }
      } else {
        const downloadData = {
          name: formData.fileName,
          folderId,
          url: formData.url,
          audioType: formData.fileType,
        };
        
        const response = await downloadAudioUrls(downloadData);

        if (response && response.jobIds && response.jobIds.length > 0) {
          response.jobIds.forEach(jobId => {
            onFileDownload(jobId, folderId);
          });
        } else {
          throw new Error(response.error || "No job IDs returned from download request");
        }
      }
      resetForm();
      onClose();
    } catch (error) {
      // The submit's own HTTP failure: show it here and keep the dialog open. Failures of a
      // started download job arrive later through the download socket, on the folder row.
      setFormError(error instanceof Error ? error.message : "Unknown error");
    } finally {
      setIsSubmitting(false);
    }
  };

  const resetForm = () => {
    setFormData({
      fileName: "",
      url: "",
      fileType: type || "any",
    });
    setFiles([]);
    setUrlInputActive(false);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  };

  return (
    <Dialog isOpen={isOpen} onClose={onClose} title="Add Audio File">
      <form className={styles.form} onSubmit={handleSubmit}>
        <FormErrorAlert error={formError} />

        <FormField label="File name" name="fileName">
          <input
            type="text"
            value={formData.fileName}
            onChange={handleInputChange}
            placeholder={files.length > 1 ? "Each file keeps its own name" : "Enter file name"}
            disabled={files.length > 1}
            autoComplete="off"
          />
        </FormField>

        <div className={styles.sourceToggle} role="group" aria-label="Source">
          <button
            className={styles.sourceOption}
            onClick={() => toggleInputMode(false)}
            aria-pressed={!urlInputActive}
            type="button"
          >
            Upload file
          </button>
          <button
            className={styles.sourceOption}
            onClick={() => toggleInputMode(true)}
            aria-pressed={urlInputActive}
            type="button"
          >
            File URL
          </button>
        </div>

        {urlInputActive ? (
          <FormField label="File URL" name="url">
            <input
              type="url"
              value={formData.url}
              onChange={handleInputChange}
              placeholder="https://example.com/audio.mp3"
              autoComplete="off"
              required
            />
          </FormField>
        ) : (
          <FormField label={`Audio file${files.length !== 1 ? "s" : ""}`} name="file">
            <input
              type="file"
              ref={fileInputRef}
              onChange={handleFileChange}
              accept="audio/*"
              required
              multiple
            />
            {files.length > 0 && (
              <p className={styles.hint} role="status">
                {files.length} file{files.length !== 1 && "s"} selected
              </p>
            )}
          </FormField>
        )}

        <FormField label="Audio type" name="fileType">
          <select value={formData.fileType} onChange={handleInputChange}>
            {AUDIO_TYPE_OPTIONS.map(option => (
              <option key={option} value={option}>
                {option.charAt(0).toUpperCase() + option.slice(1)}
              </option>
            ))}
          </select>
        </FormField>

        <div className="dialog-buttons">
          <Button variant="ghost" onClick={onClose} disabled={isSubmitting}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            loading={isSubmitting}
            disabled={urlInputActive ? !formData.url : files.length === 0}
          >
            {files.length > 1 ? `Add ${files.length} files` : "Add file"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
};

export default CreateFileDialog;
