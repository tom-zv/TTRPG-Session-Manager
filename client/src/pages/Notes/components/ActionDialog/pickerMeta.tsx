import { Fragment, type ReactNode } from "react";
import { FiCloudRain, FiCrosshair, FiLayers, FiMusic, FiVolume2 } from "react-icons/fi";
import type { NoteEffectType } from "shared/domain/notes/types.js";
import styles from "./ActionDialog.module.css";

export const SINGLETON_TYPES: ReadonlySet<NoteEffectType> = new Set([
  "playlist",
  "ambience",
  "encounter",
]);

export function effectIcon(type: NoteEffectType): ReactNode {
  switch (type) {
    case "playlist":
      return <FiMusic aria-hidden="true" />;
    case "ambience":
      return <FiCloudRain aria-hidden="true" />;
    case "sfx":
      return <FiVolume2 aria-hidden="true" />;
    case "macro":
      return <FiLayers aria-hidden="true" />;
    case "encounter":
      return <FiCrosshair aria-hidden="true" />;
  }
}

export function effectSearchPlaceholder(scope?: NoteEffectType | "playlist-track"): string {
  switch (scope) {
    case "sfx":
      return "Find a sound…";
    case "playlist":
      return "Find a playlist…";
    case "ambience":
      return "Find an ambience…";
    case "macro":
      return "Find a macro…";
    case "encounter":
      return "Find an encounter…";
    case "playlist-track":
      return "Search track titles or number…";
    case undefined:
      return "Search all actions…";
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function highlightMatch(text: string, query: string, markClassName: string): ReactNode {
  const trimmed = query.trim();
  if (!trimmed || !text) return text;

  const seen = new Set<string>();
  const terms: string[] = [];
  for (const candidate of [trimmed, ...trimmed.split(/\s+/)]) {
    if (!candidate) continue;
    const key = candidate.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    terms.push(candidate);
  }
  if (terms.length === 0) return text;

  terms.sort((a, b) => b.length - a.length);
  const regex = new RegExp(`(${terms.map(escapeRegExp).join("|")})`, "gi");

  const parts: ReactNode[] = [];
  let lastIndex = 0;
  for (const match of text.matchAll(regex)) {
    const start = match.index ?? 0;
    const matched = match[0];
    if (!matched) continue;
    if (start > lastIndex) {
      parts.push(text.slice(lastIndex, start));
    }
    parts.push(
      <mark key={`${start}-${matched.length}`} className={markClassName}>
        {matched}
      </mark>,
    );
    lastIndex = start + matched.length;
  }

  if (parts.length === 0) return text;
  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
}

export function modifierKeyLabel(): "⌘" | "Ctrl" {
  if (typeof navigator !== "undefined" && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent)) {
    return "⌘";
  }
  return "Ctrl";
}

export interface KeyHint {
  keys: string[];
  label: string;
}

export interface KeyHintBarProps {
  hints: KeyHint[];
  className?: string;
}

export function KeyHintBar({ hints, className }: KeyHintBarProps) {
  if (hints.length === 0) return null;
  return (
    <div
      className={[styles.footerHints, className].filter(Boolean).join(" ")}
      aria-hidden="true"
    >
      {hints.map((hint, index) => (
        <Fragment key={`${hint.keys.join("+")}-${hint.label}`}>
          {index > 0 && <span className={styles.hintSep}>·</span>}
          <span className={styles.hintGroup}>
            <span className={styles.hintKeys}>
              {hint.keys.map((key, keyIndex) => (
                <kbd key={`${key}-${keyIndex}`} className={styles.kbd}>
                  {key}
                </kbd>
              ))}
            </span>
            <span>{hint.label}</span>
          </span>
        </Fragment>
      ))}
    </div>
  );
}
