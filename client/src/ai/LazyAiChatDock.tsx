import { lazy, Suspense } from "react";
import type { AiChatDockProps } from "./chat/ChatDock.js";

// The page stays as it is when this cannot load.
const Loaded = lazy(async () => ({
  default: await import("./chat/ChatDock.js").then(module => module.ChatDock, () => (_props: AiChatDockProps) => null),
}));

export const AiChatDock = (props: AiChatDockProps) => <Suspense fallback={null}><Loaded {...props} /></Suspense>;
