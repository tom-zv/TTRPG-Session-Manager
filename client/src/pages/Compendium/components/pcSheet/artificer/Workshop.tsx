import { useRef, useState } from "react";
import { FiTool } from "react-icons/fi";
import { artificerCasting, artificerOf, artificerState, type Artificer } from "shared/domain/encounters/dnd5e/artificer/rules.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { canRun, usePcSheetAdapter, type PcSheetTabChange } from "../adapter.js";
import { usePcCatalogAdapter } from "../catalogAdapter.js";
import { CommandNote } from "../CommandNote.js";
import { useCommand } from "../useCommand.js";
import { type Desk } from "./Controls.js";
import { ArtificerActions, Plans } from "./Equipment.js";
import { Tools } from "./Tools.js";
import { SpellItems } from "./SpellItems.js";
import { Projects } from "./Projects.js";
import { Specialist } from "./Specialist.js";
import { Bonuses } from "./Casting.js";
import { Allies } from "./Allies.js";
import styles from "./Workshop.module.css";

type Page = "tools" | "actions" | "plans" | "specialist" | "spells" | "craft";

interface TriggerProps {
  start?: Page;
  onTabChange?: PcSheetTabChange;
  quick?: boolean;
  icon?: boolean;
}

export function ArtificerButton({ start = "actions", onTabChange, quick = false, icon = false }: TriggerProps) {
  const { sheet, context, inGrave } = usePcSheetAdapter();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const owner = artificerOf(sheet.build);
  if (!owner || inGrave || !canRun(context, "artificer")) return null;
  const label = "Artificer workshop";
  return (
    <>
      {icon ? <Button ref={trigger} size="sm" variant="ghost" iconOnly aria-label={label} title={label} aria-haspopup="dialog"
        onClick={() => setOpen(true)}><FiTool aria-hidden="true" /></Button>
        : <Button ref={trigger} size="sm" variant="ghost" icon={<FiTool aria-hidden="true" />} aria-haspopup="dialog"
          onClick={() => setOpen(true)}>{label}</Button>}
      {open && (
        <Dialog isOpen onClose={() => setOpen(false)} title={label} className={styles.dialog} returnFocusRef={trigger}>
          <Workshop owner={owner} start={start} quick={quick} onTabChange={onTabChange} close={() => setOpen(false)} />
        </Dialog>
      )}
    </>
  );
}

export function LiveFieldCue() {
  const { sheet, context } = usePcSheetAdapter();
  const owner = artificerOf(sheet.build);
  if (context.authority.kind !== "live" || !sheet.vitals.tempHp || !sheet.play.artificer?.field || owner?.model !== "Guardian") return null;
  return <p className={styles.hint}>Doffing Arcane Armor ends your {sheet.vitals.tempHp} remaining Defensive Field points. Remove them on the board.</p>;
}

function Workshop({ owner, quick, start, onTabChange, close }: {
  owner: Artificer; quick: boolean; start: Page; onTabChange?: PcSheetTabChange; close: () => void;
}) {
  const { sheet, context } = usePcSheetAdapter();
  const state = artificerState(sheet, owner);
  const command = useCommand();
  const [page, setPage] = useState(start);
  const tabs: [Page, string][] = [["actions", "Actions"]];
  if (owner.specialist) tabs.push(["specialist", owner.specialist]);
  if (owner.limit) tabs.push(["plans", "Plans"]);
  tabs.push(["spells", "Spells"], ["tools", "Tools"]);
  if (!quick) tabs.push(["craft", "Craft"]);
  const active = tabs.some(([id]) => page === id) ? page : "actions";
  const desk: Desk = {
    sheet, owner, state, casting: artificerCasting(sheet, owner), quick, locked: command.locked,
    openFeature: onTabChange ? feature => { close(); onTabChange("features", { featureId: feature.id }); } : undefined,
    run: action => {
      void command.submit({ kind: "artificer", action, expected: sheet.revisions }, {
        describe: fresh => fresh.play.artificer?.last,
      });
    },
  };
  return (
    <div className={styles.workshop}>
      <div className={styles.line} role="group" aria-label="Workshop sections">
        {tabs.map(([key, label]) => (
          <Button key={key} size="sm" variant={active === key ? "primary" : "ghost"} aria-pressed={active === key}
            onClick={() => setPage(key)}>{label}</Button>
        ))}
      </div>
      {context.authority.kind === "live" && <p className={styles.hint}>Handle movement, conditions and any manual HP adjustments on the live board.</p>}
      {state.last && <p className={styles.result} role="status">{state.last}</p>}
      <CommandNote command={command} />
      {active === "actions" && <><ArtificerActions desk={desk} /><Bonuses desk={desk} /><Allies desk={desk} servant /></>}
      {active === "specialist" && <Specialist desk={desk} />}
      {(active === "plans" || active === "spells" || active === "tools") && <CatalogPage desk={desk} page={active} />}
      {active === "craft" && <Projects key={state.project?.worked} desk={desk} />}
    </div>
  );
}

function CatalogPage({ desk, page }: { desk: Desk; page: "plans" | "spells" | "tools" }) {
  const catalog = usePcCatalogAdapter();
  const request = catalog?.useArtificer?.(desk.sheet);
  const loaded = { ...desk, options: request?.data };
  return (
    <>
      {request?.status === "loading" && <p role="status">Checking published items and spells…</p>}
      {request?.status === "error" && <p role="alert">{request.error} <Button size="sm" onClick={request.retry}>Retry</Button></p>}
      {!request && <p>Open the full character sheet to read this campaign’s catalog.</p>}
      {page === "plans" ? <Plans desk={loaded} /> : page === "tools" ? <Tools desk={loaded} /> : <SpellItems desk={loaded} />}
    </>
  );
}
