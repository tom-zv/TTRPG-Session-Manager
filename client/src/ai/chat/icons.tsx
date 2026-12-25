/*
 * The agents' marks are from the owner's fork of obsidian-agent-client (Copyright 2025-2026 RAIT-09,
 * Apache-2.0, see licenses/obsidian-agent-client/). Changed: drawn as this app's own component.
 */
import type { ReactNode } from "react";
import {
  LuBookOpen, LuFolderOpen, LuGlobe, LuHammer, LuMessageCircleMore, LuPencil, LuSearch, LuSquareTerminal, LuTrash,
} from "react-icons/lu";
import type { AiModelOption, AiToolKind } from "shared/domain/ai/chat.js";

const KIND_ICONS: Record<AiToolKind, ReactNode> = {
  read: <LuBookOpen aria-hidden="true" />,
  edit: <LuPencil aria-hidden="true" />,
  delete: <LuTrash aria-hidden="true" />,
  move: <LuFolderOpen aria-hidden="true" />,
  search: <LuSearch aria-hidden="true" />,
  run: <LuSquareTerminal aria-hidden="true" />,
  think: <LuMessageCircleMore aria-hidden="true" />,
  fetch: <LuGlobe aria-hidden="true" />,
  other: <LuHammer aria-hidden="true" />,
};
export const ToolIcon = ({ kind }: { kind: AiToolKind }) => KIND_ICONS[kind];

/** In one colour, and not the makers' logos. */
const PROVIDER_MARKS: Record<string, ReactNode> = {
  claude: (
    <g stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
      <path d="M8 2v12M2 8h12M3.75 3.75l8.5 8.5M12.25 3.75l-8.5 8.5" />
    </g>
  ),
  antigravity: <path d="M8 2.25L13.25 13.25H10.6L8 7.5L5.4 13.25H2.75L8 2.25Z" fill="currentColor" />,
  codex: (
    <g stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round">
      <path d="M8 1.75L13.4 4.88V11.12L8 14.25L2.6 11.12V4.88Z" />
      <circle cx="8" cy="8" r="2.25" />
    </g>
  ),
};
const OTHER_MARK = <path d="M3 5l3 3-3 3M8.5 11.5H13" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />;

export const ProviderIcon = ({ providerId, size = 14 }: { providerId: string; size?: number }) => (
  <svg aria-hidden="true" width={size} height={size} viewBox="0 0 16 16" fill="none">
    {PROVIDER_MARKS[providerId] ?? OTHER_MARK}
  </svg>
);

/** The efforts that are a name and no strength. */
const NAMED = new Set(["default", "auto", "max"]);
export const isNamedEffort = (value: string): boolean => NAMED.has(value);
const BARS_HEIGHT = 10;

/** Signal bars for an effort, or its name where it stands outside the scale. */
export const EffortGlyph = ({ option, value }: { option: AiModelOption; value: string }) => {
  if (option.kind === "switch") return null;
  const levels = option.choices.filter(choice => !NAMED.has(choice.id));
  if (levels.length < 2) return null;
  if (NAMED.has(value)) return <span>{option.choices.find(choice => choice.id === value)?.label}</span>;
  const filled = levels.findIndex(choice => choice.id === value);
  const step = Math.max(1, Math.round(BARS_HEIGHT / 2 / (levels.length - 1)));
  const width = 4 * levels.length - 2;
  return (
    <svg aria-hidden="true" width={width} height={BARS_HEIGHT} viewBox={`0 0 ${width} ${BARS_HEIGHT}`} fill="currentColor">
      {levels.map((choice, index) => {
        const height = BARS_HEIGHT - (levels.length - 1 - index) * step;
        return <rect key={choice.id} x={index * 4} y={BARS_HEIGHT - height} width="2" height={height} rx="0.5" opacity={index <= filled ? 1 : 0.3} />;
      })}
    </svg>
  );
};
