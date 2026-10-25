import { FiTrendingUp } from "react-icons/fi";
import { Button } from "src/components/Button/Button.js";
import { usePcSheetAdapter } from "../adapter.js";
import { useBuildStatus } from "./useBuildStatus.js";

/**
 * The sheet header's chip (design §4.2, D1): "Level up" when a level is available, else the open
 * decisions, else the marks; the other counts are in its name. It opens Build, which opens on the stop
 * it names. Hidden without a Build mode (`onOpen`), without `editBuild`, or with nothing to say.
 */
export function BuildChip({ onOpen }: { onOpen?: () => void }) {
  const { context } = usePcSheetAdapter();
  const status = useBuildStatus();
  // A character without a class has Level 1 available: the chip opens Build on it as on any level.
  const levelUp = status.available;
  if (!onOpen || !context.capabilities.editBuild) return null;
  const parts = [
    ...(levelUp ? ["Level up"] : []),
    ...(status.open > 0 ? [`${status.open} open`] : []),
    ...(status.offPath > 0 ? [`${status.offPath} off the path`] : []),
  ];
  if (parts.length === 0) return null;
  const label = levelUp ? "Level up" : status.open > 0 ? `${status.open} open` : `${status.offPath} off path`;
  return (
    <Button size="sm" variant="secondary" icon={<FiTrendingUp aria-hidden="true" />} aria-label={parts.join(", ")} onClick={onOpen}>
      {label}
    </Button>
  );
}
