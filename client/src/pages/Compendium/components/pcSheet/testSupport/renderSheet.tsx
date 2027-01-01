import { useMemo, useState, type ReactElement, type ReactNode } from "react";
import type { PcSheet, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import { planLevelPreparation } from "shared/domain/encounters/dnd5e/pcLevelPreparation.js";
import { applyPcSheetCommand, type PcCommandOptions } from "shared/domain/encounters/dnd5e/pcResources.js";
import { renderWithProviders, type ProviderOptions } from "src/test/render.js";
import { PcSheetAdapterContext, type PcBuildChange, type PcCommandOutcome, type PcSheetAdapter } from "../adapter.js";
import { PcCommandScope } from "../useCommand.js";
import { reprojectSheet } from "./fixtures.js";

/** Applies a command the way the server would, with step 01's planner, and reprojects the result. */
export function applyLocally(sheet: PcSheet, command: PcSheetCommand, options?: PcCommandOptions): PcCommandOutcome {
  const result = applyPcSheetCommand(sheet, command, options);
  if (!result.ok) {
    return result.issue.kind === "invalid"
      ? { kind: "invalid", issues: result.issue.issues.map(issue => ({ path: issue.field, message: issue.message })) }
      : { kind: "conflict", sheet, reason: result.issue.message };
  }
  const { change, revisions } = result;
  return {
    kind: "ok",
    sheet: reprojectSheet(sheet, {
      play: change.play ?? sheet.play,
      currentHp: change.currentHp ?? (sheet.context.authority.kind === "persistent" ? sheet.vitals.currentHp : undefined),
      inventory: change.items ?? sheet.inventory.items,
      revisions,
    }),
  };
}

export function saveLocally(sheet: PcSheet, change: PcBuildChange): PcCommandOutcome {
  if (change.expectedRevision !== sheet.revisions.build) return { kind: "conflict", sheet, reason: "The character has changed." };
  const revisions = { ...sheet.revisions, build: sheet.revisions.build + 1 };
  const next = reprojectSheet(sheet, { build: change.build, revisions });
  if (!change.levelPreparation) return { kind: "ok", sheet: next };
  if (change.levelPreparation.expectedPlay !== sheet.revisions.play) return { kind: "conflict", sheet, reason: "Review your spell choices." };
  const planned = planLevelPreparation(sheet.build, next, change.levelPreparation);
  if ("issue" in planned) return { kind: "invalid", issues: [{ path: "levelPreparation", message: planned.issue }] };
  return { kind: "ok", sheet: reprojectSheet(next, { play: planned.play, revisions: { ...revisions, play: revisions.play + 1 } }) };
}

export type RenderSheetOptions = {
  sheet: PcSheet;
  role?: PcSheetAdapter["role"];
  /** Answers a command; defaults to `applyLocally` against the current sheet. */
  run?: (command: PcSheetCommand, current: PcSheet) => Promise<PcCommandOutcome> | PcCommandOutcome;
  saveBuild?: (change: PcBuildChange, current: PcSheet) => Promise<PcCommandOutcome> | PcCommandOutcome;
  /** Answers a re-read; a returned sheet replaces the displayed one, as a host's read would. */
  refresh?: (current: PcSheet) => Promise<PcSheet | void> | PcSheet | void;
  rollDie?: (sides: number) => number;
  /** Whether the host lets the reader change what is worn. */
  editsInventory?: boolean;
  /** App providers, e.g. a signed-in `user` and `campaigns` for catalog lookups. */
  providers?: ProviderOptions;
};

type Recorder = {
  runs: PcSheetCommand[];
  saves: PcBuildChange[];
  refreshes: number;
};

/**
 * Renders `ui` inside a fake `PcSheetAdapterContext`. Like a host, the harness replaces the
 * displayed sheet only when an outcome carrying a sheet (`ok`/`conflict`) resolves.
 */
export function renderSheet(ui: ReactNode | ((adapter: PcSheetAdapter) => ReactNode), options: RenderSheetOptions) {
  const recorder: Recorder = { runs: [], saves: [], refreshes: 0 };
  // The canonical sheet, ahead of the rendered one until React commits an outcome.
  const latest = { current: options.sheet };

  const Harness = (): ReactElement => {
    const [sheet, setSheet] = useState(options.sheet);

    const adapter = useMemo<PcSheetAdapter>(() => {
      const settle = (outcome: PcCommandOutcome) => {
        if (outcome.kind === "ok" || outcome.kind === "conflict") {
          latest.current = outcome.sheet;
          setSheet(outcome.sheet);
        }
        return outcome;
      };
      return {
        sheet,
        context: sheet.context,
        role: options.role ?? "owner",
        inventoryEdit: options.editsInventory ? {
          viewer: { userId: 1, isGm: false, campaignId: 1 },
          save: async ({ items, expectedRevision }) => {
            const revision = (expectedRevision ?? 0) + 1;
            // The server reads the rules of each row anew. No save carries them.
            const rulesOf = (rowId?: string) => latest.current.inventory.items.find(row => row.rowId === rowId)?.rules;
            const next = reprojectSheet(latest.current, { inventory: items.map((item, index) => ({ ...item, rowId: item.rowId ?? `new-${index}`, rules: rulesOf(item.rowId) })), revisions: { ...latest.current.revisions, inventory: revision } });
            settle({ kind: "ok", sheet: next });
            return next.inventory;
          },
        } : undefined,
        run: async command => {
          recorder.runs.push(command);
          return settle(await (options.run ? options.run(command, latest.current) : applyLocally(latest.current, command)));
        },
        saveBuild: async change => {
          recorder.saves.push(change);
          return settle(await (options.saveBuild ? options.saveBuild(change, latest.current) : saveLocally(latest.current, change)));
        },
        latest: () => latest.current,
        refresh: async () => {
          recorder.refreshes += 1;
          const read = await options.refresh?.(latest.current);
          if (read) {
            latest.current = read;
            setSheet(read);
          }
        },
        rollDie: options.rollDie,
      };
    }, [sheet]);

    return (
      <PcSheetAdapterContext.Provider value={adapter}>
        {/* Like the frame, one command gate for everything on the sheet. */}
        <PcCommandScope>{typeof ui === "function" ? ui(adapter) : ui}</PcCommandScope>
      </PcSheetAdapterContext.Provider>
    );
  };

  const result = renderWithProviders(<Harness />, options.providers);
  return { ...result, recorder };
}

/** A promise the test resolves by hand, for observing a pending command. */
export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => {
    resolve = done;
  });
  return { promise, resolve };
}
