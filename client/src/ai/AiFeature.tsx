import type { ReactNode } from "react";
import { useAiSwitch } from "./useAiSwitch.js";

/**
 * The door of everything built on AI: renders its children only for a GM who has AI switched on.
 * Give it a lazy component, so nobody else downloads the feature either.
 */
export const AiFeature = ({ children }: { children: ReactNode }) => (useAiSwitch().enabled ? <>{children}</> : null);
