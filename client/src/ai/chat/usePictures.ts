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
  useEffect(() => { all.current = byTab; }, [byTab]);
  useEffect(() => () => Object.values(all.current).forEach(drop), []);

  const update = (tab: string, change: (pictures: AddedPicture[]) => AddedPicture[]) =>
    setByTab(now => ({ ...now, [tab]: change(now[tab] ?? NONE) }));
  const removeWhere = (tab: string, isGone: (picture: AddedPicture) => boolean) =>
    setByTab(now => {
      const list = now[tab];
      if (!list?.some(isGone)) return now;
      drop(list.filter(isGone));
      return { ...now, [tab]: list.filter(picture => !isGone(picture)) };
    });

  return {
    of: (tab: string) => byTab[tab] ?? NONE,
    add: (tab: string, files: readonly File[]) => {
      const added = files.map(file => ({ id: crypto.randomUUID(), name: file.name || "Pasted picture", url: URL.createObjectURL(file), file }));
      update(tab, pictures => [...pictures, ...added]);
    },
    remove: (tab: string, id: string) => removeWhere(tab, picture => picture.id === id),
    /** Those that a message took. */
    removeSent: (tab: string, ids: AiPromptDTO["pictures"]) => removeWhere(tab, picture => ids?.includes(picture.saved ?? "") === true),
    forget: (tab: string) => removeWhere(tab, () => true),
    /** A chat that was not made yet has its id now. With `only`, the others stay where they are. */
    move: (from: string, to: string, only?: readonly AddedPicture[]) => setByTab(({ [from]: moved, ...rest }) => {
      if (!moved) return rest;
      const goes = ({ id }: AddedPicture) => !only || only.some(picture => picture.id === id);
      return { ...rest, [to]: moved.filter(goes), [from]: moved.filter(picture => !goes(picture)) };
    }),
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
