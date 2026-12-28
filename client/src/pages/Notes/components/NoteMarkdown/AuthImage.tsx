import { useEffect, useState, type FC } from "react";
import { send } from "src/api/request.js";
import { useGallery } from "src/pages/Gallery/index.js";
import { ShareActions } from "src/pages/Gallery/components/ShareActions.js";
import { galleryApi } from "src/pages/Gallery/api/gallery.js";
import type { GalleryScope } from "src/pages/Gallery/query/keys.js";
import { bearerHeaders } from "src/api/requestHeaders.js";
import styles from "./NoteMarkdown.module.css";

const ASSET_PREFIX = "/api/notes/asset?";

interface AuthImageProps {
  shareable?: boolean;
  src?: string;
  alt?: string;
  width?: number | string;
}

function ImageForSource({ src = "", alt = "", width, shareable, remote }: AuthImageProps & { remote: GalleryScope | null }) {
  const { scope, preview } = useGallery();
  const [bytes, setBytes] = useState<Blob>();
  const isAsset = src.startsWith(ASSET_PREFIX);
  // undefined while loading, null once loading or decoding failed.
  const [url, setUrl] = useState<string | null | undefined>(isAsset || remote ? undefined : src || null);

  useEffect(() => {
    if (!isAsset && !remote) return;
    const controller = new AbortController();
    let objectUrl: string | undefined;
    void (async () => {
      try {
        const blob = remote ? await galleryApi(remote).preview(src, controller.signal) : await (async () => {
          const response = await send(src, {
            headers: bearerHeaders(), signal: controller.signal,
          });
          if (!response.ok) throw new Error("Image unavailable");
          return response.blob();
        })();
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setBytes(blob);
        setUrl(objectUrl);
      } catch {
        if (controller.signal.aborted) return;
        setBytes(undefined);
        setUrl(remote ? src : null);
      }
    })();
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [isAsset, src, remote]);

  if (url === undefined) return <span className={styles.imagePending} aria-busy="true" />;
  if (url === null) {
    return (
      <span role="img" aria-label={`${alt} (image unavailable)`.trim()} className={styles.imageUnavailable}>
        {alt}
      </span>
    );
  }
  const image = <img src={url} alt={alt} width={width} onError={() => setUrl(null)} />;
  if (!shareable || !scope?.gm) return image;
  return <span className={styles.galleryArt}>
    <button className={styles.previewArt} type="button" aria-label="Preview image" onClick={() => preview({ local: url })}>{image}</button>
    {bytes && <ShareActions key={`${scope.campaignId}:${url}`} scope={scope} source={bytes} compact />}
  </span>;
}

/**
 * Vault images cannot use a plain `<img src>`: the asset route wants the bearer header. Fetch the
 * bytes, show a blob URL and release it when the image goes away. An empty or missing `src` (an
 * unresolved link, or one the URL filter dropped) and any failure show the alt text instead.
 */
export const AuthImage: FC<AuthImageProps> = props => {
  const { scope } = useGallery();
  // The remote snapshot belongs to this campaign. Never retain the previous blob or send
  // command while the next one loads, even when the remote address is the same.
  const remote = props.shareable && scope?.gm && /^https?:\/\//i.test(props.src ?? "") ? scope : null;
  return <ImageForSource key={`${remote?.campaignId}:${props.src}`} {...props} remote={remote} />;
};
