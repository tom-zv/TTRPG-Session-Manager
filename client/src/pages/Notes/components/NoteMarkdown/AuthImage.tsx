import { useEffect, useState, type FC } from "react";
import styles from "./NoteMarkdown.module.css";

const ASSET_PREFIX = "/api/notes/asset?";

interface AuthImageProps {
  src?: string;
  alt?: string;
  width?: number | string;
}

function bearerHeaders(): Record<string, string> {
  const token = localStorage.getItem("sessionToken");
  return token ? { Authorization: `Bearer ${token}` } : {};
}

function ImageForSource({ src = "", alt = "", width }: AuthImageProps) {
  const isAsset = src.startsWith(ASSET_PREFIX);
  // undefined while loading, null once loading or decoding failed.
  const [url, setUrl] = useState<string | null | undefined>(isAsset ? undefined : src || null);

  useEffect(() => {
    if (!isAsset) return;
    const controller = new AbortController();
    let objectUrl: string | undefined;
    void (async () => {
      try {
        const response = await fetch(src, {
          headers: bearerHeaders(),
          credentials: "include",
          signal: controller.signal,
        });
        if (!response.ok) throw new Error(`Image request failed: ${response.status}`);
        const blob = await response.blob();
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      } catch {
        if (!controller.signal.aborted) setUrl(null);
      }
    })();
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [isAsset, src]);

  if (url === undefined) return <span className={styles.imagePending} aria-busy="true" />;
  if (url === null) {
    return (
      <span role="img" aria-label={`${alt} (image unavailable)`.trim()} className={styles.imageUnavailable}>
        {alt}
      </span>
    );
  }
  return <img src={url} alt={alt} width={width} onError={() => setUrl(null)} />;
}

/**
 * Vault images cannot use a plain `<img src>`: the asset route wants the bearer header. Fetch the
 * bytes, show a blob URL and release it when the image goes away. An empty or missing `src` (an
 * unresolved link, or one the URL filter dropped) and any failure show the alt text instead.
 */
export const AuthImage: FC<AuthImageProps> = props => (
  // A new source starts from scratch, so a released blob URL is never shown again.
  <ImageForSource key={props.src} {...props} />
);
