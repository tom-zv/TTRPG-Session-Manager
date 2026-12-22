import { useEffect, useState } from "react";
import type { IconType } from "react-icons";
import { loadGameIcon } from "./gameIconLoader.js";
import { GiRoundShield } from "react-icons/gi";
import { send } from "src/api/request.js";
import { catalogIcons } from "shared/domain/encounters/dnd5e/catalogIcons.js";
import source from "./icons.json?raw";

interface Drawing {
  title: string;
  credit: string;
  viewBox: string;
  fillRule: "evenodd" | "nonzero";
  d: string;
}
let drawings: Map<string, Drawing> | undefined;
function projectDrawing(key: string) {
  if (!key.startsWith("ttrpg:")) return;
  drawings ??= new Map(Object.entries((JSON.parse(source) as { icons: Record<string, Drawing> }).icons));
  return drawings.get(key);
}

export function iconName(key?: string) {
  if (!key) return "Plain token";
  if (key.startsWith("upload:")) return "Custom PNG";
  return projectDrawing(key)?.title ?? (catalogIcons.has(key)
    ? key.slice(2).replace(/([a-z])([A-Z0-9])/g, "$1 $2") : "Plain token");
}

export function iconCredit(key?: string) {
  if (!key || !catalogIcons.has(key)) return;
  return projectDrawing(key)?.credit ?? "Lorc, Delapouite and contributors, game-icons.net, CC BY 3.0";
}

function UploadedGlyph({ id }: { id: string }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const controller = new AbortController();
    let objectUrl: string | undefined;
    void send("/api/dnd5e/entities/icons/" + id, { signal: controller.signal }).then(async response => {
      if (!response.ok) return;
      const blob = await response.blob();
      if (controller.signal.aborted) return;
      objectUrl = URL.createObjectURL(blob);
      setUrl(objectUrl);
    }).catch(() => { /* The token stays in place on failure. */ });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [id]);
  return url ? <img src={url} alt="" onError={() => setUrl(undefined)} /> : <GiRoundShield />;
}

const loaded = new Map<string, IconType>();

function GameGlyph({ id }: { id: string }) {
  const [Icon, setIcon] = useState<IconType>(() => loaded.get(id) ?? GiRoundShield);
  useEffect(() => {
    if (Icon !== GiRoundShield) return;
    let active = true;
    void loadGameIcon(id).then(icon => {
      if (!icon) return;
      loaded.set(id, icon);
      if (active) setIcon(() => icon);
    }).catch(() => { /* Keep the plain token when the chunk is unavailable. */ });
    return () => { active = false; };
  }, [id, Icon]);
  return <Icon />;
}

/** Decorative only. Changing the key unmounts the old image before any new load. */
export function Glyph({ iconKey }: { iconKey?: string }) {
  if (iconKey && /^upload:[0-9a-f-]{36}$/.test(iconKey)) return <UploadedGlyph key={iconKey} id={iconKey} />;
  const drawing = iconKey && projectDrawing(iconKey);
  if (drawing) return <svg viewBox={drawing.viewBox} fill="currentColor">
    <path fillRule={drawing.fillRule} d={drawing.d} />
  </svg>;
  return iconKey && iconKey.startsWith("Gi") && catalogIcons.has(iconKey) && iconKey !== "GiRoundShield"
    ? <GameGlyph key={iconKey} id={iconKey} /> : <GiRoundShield />;
}
