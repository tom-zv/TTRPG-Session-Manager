/*
 * The agents' marks are from the owner's fork of obsidian-agent-client (Copyright 2025-2026 RAIT-09,
 * Apache-2.0, see licenses/obsidian-agent-client/). Changed: drawn as this app's own component.
 */
import type { ReactNode } from "react";
import {
  LuBookOpen, LuFolderOpen, LuGlobe, LuHammer, LuMessageCircleMore, LuPencil, LuSearch, LuSquareTerminal, LuTrash,
} from "react-icons/lu";
import type { AiToolKind } from "shared/domain/ai/chat.js";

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
};
const OTHER_MARK = <path d="M3 5l3 3-3 3M8.5 11.5H13" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />;

export const ProviderIcon = ({ providerId, size = 14 }: { providerId: string; size?: number }) => (
  <svg aria-hidden="true" width={size} height={size} viewBox="0 0 16 16" fill="none">
    {PROVIDER_MARKS[providerId] ?? OTHER_MARK}
  </svg>
);
