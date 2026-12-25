import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { LuImageOff, LuX } from "react-icons/lu";
import type { AiPicture } from "shared/domain/ai/chat.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { getAiPicture } from "../aiApi.js";
import { AI_KEYS } from "../keys.js";
import styles from "./Message.module.css";

interface ThumbProps {
  name: string;
  /** Undefined while its bytes are read. */
  url: string | undefined;
  onRemove?: () => void;
}

/** A small picture, which opens large. */
const Thumb = ({ name, url, onRemove }: ThumbProps) => {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <span className={styles.image} data-small={onRemove !== undefined || undefined}>
      <button type="button" className={styles.imageOpen} aria-label={`Show ${name}`} disabled={!url} onClick={() => setIsOpen(true)}>
        {url && <img src={url} alt="" />}
      </button>
      {onRemove && (
        <button type="button" className={styles.imageRemove} aria-label={`Remove ${name}`} onClick={onRemove}>
          <LuX aria-hidden="true" />
        </button>
      )}
      <Dialog isOpen={isOpen} onClose={() => setIsOpen(false)} title={name}>
        {url && <img className={styles.imageLarge} src={url} alt={name} />}
      </Dialog>
    </span>
  );
};

/** A picture of a sent message. It is read with the sign-in, so it cannot stand in `src` by its address. */
const StoredThumb = ({ userId, chatId, picture }: { userId: number; chatId: string; picture: AiPicture }) => {
  const { data, isError } = useQuery({
    queryKey: AI_KEYS.picture(userId, chatId, picture.id),
    queryFn: ({ signal }) => getAiPicture(chatId, picture.id, signal),
    // Nothing of it stays behind a chat that is not shown.
    gcTime: 0,
    retry: false,
  });
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!data) return;
    const made = URL.createObjectURL(data);
    // The address lives as long as this picture is on the screen, which only an effect knows.
    // oxlint-disable-next-line react/react-compiler
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [data]);
  if (isError) return <span className={styles.image} role="img" aria-label={`${picture.name} could not be read`} title={`${picture.name} could not be read`}><LuImageOff aria-hidden="true" /></span>;
  return <Thumb name={picture.name} url={url} />;
};

export const StoredPictures = ({ userId, chatId, pictures }: { userId: number; chatId: string; pictures: AiPicture[] }) => (
  <div className={styles.images}>
    {pictures.map(picture => <StoredThumb key={picture.id} userId={userId} chatId={chatId} picture={picture} />)}
  </div>
);

export const AddedPictures = ({ pictures, onRemove }: { pictures: { id: string; name: string; url: string }[]; onRemove: (id: string) => void }) => (
  <div className={styles.images}>
    {pictures.map(picture => <Thumb key={picture.id} name={picture.name} url={picture.url} onRemove={() => onRemove(picture.id)} />)}
  </div>
);
