import { useEffect, useRef, useState } from "react";
import type { AiPromptDTO } from "shared/DTO/ai/chats.js";
import { addAiPicture } from "../aiApi.js";

/** A picture added to a message that is not sent. It is kept in memory only. */
export interface AddedPicture {
  id: string;
  name: string;
  url: string;
  file: File;
  /** Its id at the server, once it is there: sending again does not add it again. */
  saved?: string;
}

const NONE: AddedPicture[] = [];
const drop = (pictures: readonly AddedPicture[]) => pictures.forEach(picture => URL.revokeObjectURL(picture.url));

/** The pictures waiting to be sent, by tab. */
export function usePictures() {
  const [byTab, setByTab] = useState<Readonly<Record<string, AddedPicture[]>>>({});
  const all = useRef(byTab);
  useEffect(() => () => Object.values(all.current).forEach(drop), []);

  const update = (next: typeof byTab) => {
    all.current = next;
    setByTab(next);
  };
  const removeWhere = (tab: string, isGone: (picture: AddedPicture) => boolean) => {
    const list = all.current[tab];
    if (!list?.some(isGone)) return;
    drop(list.filter(isGone));
    update({ ...all.current, [tab]: list.filter(picture => !isGone(picture)) });
  };

  return {
    of: (tab: string) => byTab[tab] ?? NONE,
    add: (tab: string, files: readonly File[]) => {
      const added = files.map(file => ({ id: crypto.randomUUID(), name: file.name || "Pasted picture", url: URL.createObjectURL(file), file }));
      update({ ...all.current, [tab]: [...(all.current[tab] ?? NONE), ...added] });
    },
    remove: (tab: string, id: string) => removeWhere(tab, picture => picture.id === id),
    /** Those that a message took. */
    removeSent: (tab: string, ids: AiPromptDTO["pictures"]) => removeWhere(tab, picture => ids?.includes(picture.saved ?? "") === true),
    forget: (tab: string) => removeWhere(tab, () => true),
    /** Keep the same objects that save fills in, even for pictures removed meanwhile. */
    move: (from: string, to: string, sent: AddedPicture[], leaveNew: boolean) => {
      const { [from]: current = NONE, ...rest } = all.current;
      for (const picture of sent) {
        if (!current.includes(picture)) picture.url = URL.createObjectURL(picture.file);
      }
      const later = current.filter(picture => !sent.includes(picture));
      update(leaveNew ? { ...rest, [from]: later, [to]: sent } : { ...rest, [to]: [...sent, ...later] });
    },
    /** Adds to the chat those that are not there yet and answers the ids of all, in order. */
    save: async (chatId: string, pictures: readonly AddedPicture[]): Promise<string[]> => {
      const ids: string[] = [];
      for (const picture of pictures) {
        picture.saved ??= (await addAiPicture(chatId, picture.file)).id;
        ids.push(picture.saved);
      }
      return ids;
    },
  };
}
