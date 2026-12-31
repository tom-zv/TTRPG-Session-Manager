import type { ReactNode } from "react";
import type { PaladinAction, PaladinState } from "shared/DTO/pcSheets/paladin.js";
import type { PcSheet, PcSheetCommand, PcSpellView } from "shared/DTO/pcSheets/types.js";
import type { pcCastChoices } from "../CastPopover.js";
import { applyPcSheetCommand, previewPcSheetCommand } from "shared/domain/encounters/dnd5e/pcResources.js";
import type { PaladinCatalog } from "shared/domain/encounters/dnd5e/pcPaladin/choices.js";
import { validatePcSheetCommand } from "shared/domain/encounters/dnd5e/pcSheetValidation.js";
import type { Paladin } from "shared/domain/encounters/dnd5e/pcPaladin/traits.js";
import { Button } from "src/components/Button/Button.js";
import { usePcSheetAdapter } from "../../adapter.js";
import type { CommandState } from "../../useCommand.js";
import styles from "./Paladin.module.css";

export interface Controls {
  sheet: PcSheet;
  paladin: Paladin;
  state: PaladinState;
  command: CommandState;
  castChoices: typeof pcCastChoices;
  spell?: PcSpellView;
}

export function Amount({ label, value, change, min = 0, max }: {
  label: string; value: string; change: (value: string) => void; min?: number; max?: number;
}) {
  return (
    <label className={styles.field}>
      {label}
      <input type="number" inputMode="numeric" value={value} min={min} max={max}
        onChange={event => change(event.target.value)} />
    </label>
  );
}

export function Roll({ label, sides, value, change }: { label: string; sides: number; value: string; change: (value: string) => void }) {
  const { rollDie } = usePcSheetAdapter();
  return <div className={styles.row}>
    <Amount label={label} value={value} change={change} min={1} max={sides} />
    {rollDie && <Button size="sm" onClick={() => change(String(rollDie(sides)))}>Roll 1d{sides}</Button>}
  </div>;
}

function actionIssue(sheet: PcSheet, request: PcSheetCommand, catalog?: PaladinCatalog): string | undefined {
  const checked = validatePcSheetCommand(request);
  if (!checked.ok) return checked.issues[0]?.message;
  const preview = catalog ? applyPcSheetCommand(sheet, request, { paladinCatalog: catalog }) : previewPcSheetCommand(sheet, request);
  if (!preview.ok) return preview.issue.kind === "conflict" ? preview.issue.message : preview.issue.issues[0]?.message;
}

const done: Record<PaladinAction["kind"], string> = {
  prepare: "Prepared spell replaced.", blessed: "Cantrip replaced.", arcane: "Cantrip replaced.", mastery: "Weapon masteries saved.",
  inscribe: "Rune inscribed.", element: "Elemental Shielding changed.", summon: "Steed summoned.", steedHp: "Steed HP updated.",
  steedCounter: "Steed counter updated.", riderDied: "Steed removed.",
};

export function Commit({ controls: { sheet, command }, action, children, issue, secondary = false, onDone, catalog }: {
  controls: Pick<Controls, "sheet" | "command">; action: PaladinAction; children: ReactNode; issue?: string; secondary?: boolean; onDone?: () => void;
  catalog?: PaladinCatalog;
}) {
  const request = { kind: "paladin", expected: { build: sheet.revisions.build, play: sheet.revisions.play }, action } as const;
  const reason = issue || actionIssue(sheet, request, catalog);
  const send = async () => {
    if (reason || command.locked) return;
    const response = await command.submit(request, { describe: () => done[action.kind] });
    if (response?.kind === "ok") onDone?.();
  };
  return (
    <div className={styles.commit}>
      <Button variant={secondary ? "secondary" : "primary"} size={secondary ? "sm" : undefined}
        disabled={!!reason || command.locked} onClick={() => void send()}
        onKeyDown={event => { if (event.repeat && event.key === "Enter") event.preventDefault(); }}>
        {children}
      </Button>
      {reason && <small>{reason}</small>}
    </div>
  );
}
