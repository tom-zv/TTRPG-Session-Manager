import type { Ref } from "react";
import { FiTrendingUp } from "react-icons/fi";
import { Button } from "src/components/Button/Button.js";
import { usePcSheetAdapter } from "../adapter.js";
import styles from "./BuildShell.module.css";
import { startsAtOrigin } from "./buildStatus.js";
import { BuildStatusReader, type SheetBuildStatus } from "./BuildStatusScope.js";

type BuildChipProps = { onOpen?: () => void; ref?: Ref<HTMLButtonElement> };

/**
 * The sheet header's chip (design §4.2, D1): "Level up" when a level is available, else the open
 * decisions, else the marks; the other counts are in its name. It opens Build, which opens on the stop
 * it names. Hidden without a Build mode (`onOpen`), without `editBuild`, or with nothing to say.
 */
export function BuildChip(props: BuildChipProps) {
  return <BuildStatusReader>{status => <Chip {...props} status={status} />}</BuildStatusReader>;
}

function Chip({ onOpen, ref, status }: BuildChipProps & { status: SheetBuildStatus }) {
  const { sheet, context } = usePcSheetAdapter();
  // A character without a class has Level 1 available: the chip asks for the class and opens Build on it. A new
  // character starts at Origin instead, where Build opens (O3).
  const levelUp = status.available;
  const levelLabel = startsAtOrigin(sheet.build) ? "Start at Origin" : sheet.build.classes.length === 0 ? "Choose a class" : "Level up";
  if (!onOpen || !context.capabilities.editBuild) return null;
  const parts = [
    ...(levelUp ? [levelLabel] : []),
    ...(status.open > 0 ? [`${status.open} open`] : []),
    ...(status.custom > 0 ? [`${status.custom} custom`] : []),
  ];
  if (parts.length === 0) return null;
  const label = levelUp ? levelLabel : status.open > 0 ? `${status.open} open` : `${status.custom} custom`;
  return (
    <Button ref={ref} size="sm" variant="secondary" className={styles.chip} icon={<FiTrendingUp aria-hidden="true" />} aria-label={parts.join(", ")} onClick={onOpen}>
      {label}
    </Button>
  );
}
