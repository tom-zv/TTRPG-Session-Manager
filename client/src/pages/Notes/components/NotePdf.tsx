import { createContext, useEffect, useState, type RefObject } from "react";
import { FiDownload, FiExternalLink } from "react-icons/fi";
import { nameOf } from "shared/domain/notes/noteReferences.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { fetchNotePdf } from "../api/fetchNotePdf.js";
import styles from "./NotePdf.module.css";

interface PdfLinks {
  /** The PDFs of the vault, or undefined while they are not known: a link to one is then text. */
  pdfPaths: readonly string[] | undefined;
  /** Opens a PDF over the page. `link` takes the focus back. */
  open: (path: string, page: number | null, link: HTMLElement | null) => void;
}

export const PdfLinksContext = createContext<PdfLinks>({ pdfPaths: undefined, open: () => {} });

export interface OpenPdf { path: string; page: number | null }

/** The open PDF is kept in its history entry, so that Back closes it. */
export const pdfState = (pdf: OpenPdf) => ({ notePdf: pdf });

/** The PDF a history entry shows, if it is one of the vault's. */
export function readPdfState(state: unknown, pdfPaths: readonly string[] | undefined): OpenPdf | null {
  const pdf = (state as { notePdf?: Partial<OpenPdf> } | null)?.notePdf;
  if (typeof pdf?.path !== "string" || !pdfPaths?.includes(pdf.path)) return null;
  return { path: pdf.path, page: Number.isSafeInteger(pdf.page) ? pdf.page! : null };
}

type Loaded = { url: string } | { error: string } | null;

interface NotePdfProps extends OpenPdf {
  returnFocusRef: RefObject<HTMLElement | null>;
  onClose: () => void;
}

/** A PDF of the vault in the browser's own viewer. The document leaves the memory when this closes. */
export function NotePdf({ path, page, returnFocusRef, onClose }: NotePdfProps) {
  const [loaded, setLoaded] = useState<Loaded>(null);
  useEffect(() => {
    const controller = new AbortController();
    let url: string | undefined;
    fetchNotePdf(path, controller.signal).then(
      blob => {
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setLoaded({ url });
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setLoaded({ error: error instanceof Error ? error.message : "Failed to load the PDF" });
      },
    );
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [path]);

  const name = nameOf(path);
  // A browser that does not say shows PDFs, or its frame stays empty beside the two links.
  const canShow = navigator.pdfViewerEnabled !== false;
  const address = loaded && "url" in loaded ? loaded.url + (page === null ? "" : `#page=${page}`) : null;
  return (
    <Dialog
      isOpen
      onClose={onClose}
      title={page === null ? name : `${name}, page ${page}`}
      className={styles.dialog}
      returnFocusRef={returnFocusRef}
      keepScrollOnReturn
      keepOpenOnHistoryButtons
    >
      <div className={styles.body}>
        {address === null ? null : (
          <div className={styles.links}>
            <a className="btn btn-secondary btn-sm" href={address} target="_blank" rel="noopener noreferrer">
              <FiExternalLink aria-hidden="true" /> Open in new tab
            </a>
            <a className="btn btn-secondary btn-sm" href={address} download={name}>
              <FiDownload aria-hidden="true" /> Download
            </a>
          </div>
        )}
        {loaded === null && <p className={styles.message} role="status">Loading {name}…</p>}
        {loaded && "error" in loaded && <p className={styles.message} role="alert">{name} could not be shown: {loaded.error}</p>}
        {address !== null && (canShow
          ? <iframe className={styles.viewer} src={address} title={name} />
          : <p className={styles.message}>This browser does not show PDFs inside a page. Open it in a new tab or download it.</p>)}
      </div>
    </Dialog>
  );
}
