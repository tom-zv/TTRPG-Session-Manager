import { useState, type ReactNode } from "react";
import type { PaladinAction, PaladinState } from "shared/DTO/pcSheets/paladin.js";
import type { PcPoolId, PcSheet, PcSheetCommand, PcSpellView } from "shared/DTO/pcSheets/types.js";
import { devoutOptions, usesChannel } from "shared/domain/encounters/dnd5e/pcPaladin/devout.js";
import type { CastPopover, pcCastChoices } from "../CastPopover.js";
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
  BoardCast?: typeof CastPopover;
  swift?: boolean;
  spell?: PcSpellView;
}

export function Amount({ label, value, change, min = 0, max, placeholder }: {
  label: string; value: string; change: (value: string) => void; min?: number; max?: number; placeholder?: string;
}) {
  return (
    <label className={styles.field}>
      {label}
      <input type="number" inputMode="numeric" value={value} min={min} max={max} placeholder={placeholder}
        onChange={event => change(event.target.value)} />
    </label>
  );
}

export function Name({ label, value, change }: { label: string; value: string; change: (value: string) => void }) {
  return <label className={styles.field}>{label}
    <input type="text" value={value} maxLength={80} autoComplete="off" onChange={event => change(event.target.value)} />
  </label>;
}

export function Toggle({ checked, change, children }: { checked: boolean; change: (checked: boolean) => void; children: ReactNode }) {
  return <label className={styles.toggle}><input type="checkbox" checked={checked} onChange={event => change(event.target.checked)} /> {children}</label>;
}

export function Roll({ label, count = 1, sides, value, change }: {
  label: string; count?: number; sides: number; value: string; change: (value: string) => void;
}) {
  const { rollDie } = usePcSheetAdapter();
  return <div className={styles.row}>
    <Amount label={label} value={value} change={change} min={count} max={sides * count} />
    {rollDie && <Button size="sm" onClick={() => change(String(Array.from({ length: count }, () => rollDie(sides)).reduce((a, b) => a + b, 0)))}>
      Roll {count}d{sides}
    </Button>}
  </div>;
}

export function actionIssue(sheet: PcSheet, request: PcSheetCommand, catalog?: PaladinCatalog): string | undefined {
  const checked = validatePcSheetCommand(request);
  if (!checked.ok) return checked.issues[0]?.message;
  const preview = catalog ? applyPcSheetCommand(sheet, request, { paladinCatalog: catalog }) : previewPcSheetCommand(sheet, request);
  if (!preview.ok) return preview.issue.kind === "conflict" ? preview.issue.message : preview.issue.issues[0]?.message;
}

export function Commit({ controls, action, children, issue, secondary = false, onDone, catalog }: {
  controls: Pick<Controls, "sheet" | "command">; action: PaladinAction; children: ReactNode; issue?: string; secondary?: boolean; onDone?: () => void;
  catalog?: PaladinCatalog;
}) {
  const { sheet, command } = controls;
  const [devout, setDevout] = useState<PcPoolId>();
  const channel = usesChannel(action);
  const amulets = channel ? devoutOptions(sheet) : [];
  const unavailable = channel && devout && !amulets.some(item => item.id === devout);
  const request = { kind: "paladin", expected: { build: sheet.revisions.build, play: sheet.revisions.play },
    action: channel && devout ? { ...action, devout } : action } as const;
  const reason = issue || actionIssue(sheet, request, catalog);
  const send = async () => {
    if (reason || command.locked) return;
    const response = await command.submit(request, {
      describe: next => action.kind === "turn" ? "Turn updated." : action.kind === "end" ? "Effect ended."
        : action.kind === "steedCounter" ? "Steed counter updated."
        : next.play.paladin?.last?.lines.join(". "),
    });
    if (response?.kind === "ok") {
      setDevout(undefined);
      onDone?.();
    }
  };
  return (
    <div className={styles.commit}>
      {(amulets.length > 0 || unavailable) && <label className={styles.field}>Pay for Channel Divinity
        <select value={devout ?? ""} onChange={event => setDevout((event.target.value || undefined) as PcPoolId | undefined)}>
          <option value="">Use a class charge</option>
          {unavailable && <option value={devout} disabled>Selected amulet unavailable</option>}
          {amulets.map(item => <option key={item.id} value={item.id} disabled={!item.current}>
            {item.source.name} · {item.current ? "1 use until dawn" : "Spent until dawn"}
          </option>)}
        </select>
      </label>}
      <Button variant={secondary ? "secondary" : "primary"} size={secondary ? "sm" : undefined}
        disabled={!!reason || command.locked} onClick={() => void send()}
        onKeyDown={event => { if (event.repeat && event.key === "Enter") event.preventDefault(); }}>
        {children}
      </Button>
      {reason && <small>{reason}</small>}
    </div>
  );
}
