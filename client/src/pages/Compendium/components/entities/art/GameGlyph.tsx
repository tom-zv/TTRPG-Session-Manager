import { useEffect, useState, type ReactNode } from "react";
import type { IconType } from "react-icons";
import { loadGameIcon } from "./gameIconLoader.js";

const loaded = new Map<string, IconType>();

/** A Game Icon by key. The placeholder shows until it loads, and stays if it cannot. */
export function GameGlyph({ id, placeholder }: { id: string; placeholder: ReactNode }) {
  const [Icon, setIcon] = useState<IconType | undefined>(() => loaded.get(id));
  useEffect(() => {
    if (Icon) return;
    let active = true;
    void loadGameIcon(id).then(icon => {
      if (!icon) return;
      loaded.set(id, icon);
      if (active) setIcon(() => icon);
    }).catch(() => { /* Keep the placeholder when the chunk is unavailable. */ });
    return () => { active = false; };
  }, [id, Icon]);
  return Icon ? <Icon /> : placeholder;
}
