import { createContext, useContext, type ReactNode } from "react";
import { useBuildStatus } from "./useBuildStatus.js";

export type SheetBuildStatus = ReturnType<typeof useBuildStatus>;
const StatusContext = createContext<SheetBuildStatus | null>(null);

/** Keep the same catalog reader mounted across the sheet and Build. */
export function BuildStatusScope({ children }: { children: ReactNode }) {
  const status = useBuildStatus();
  return <StatusContext value={status}>{children}</StatusContext>;
}

/** A standalone chip or Build view can also supply its own reader. */
type ReaderProps = { children: (status: SheetBuildStatus) => ReactNode };

function StandaloneReader({ children }: ReaderProps) {
  return children(useBuildStatus());
}

export function BuildStatusReader({ children }: ReaderProps) {
  const status = useContext(StatusContext);
  return status ? children(status) : <StandaloneReader>{children}</StandaloneReader>;
}
