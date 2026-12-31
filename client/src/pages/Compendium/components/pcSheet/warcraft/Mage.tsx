import { useRef, useState } from "react";
import type { PcSpellView } from "shared/DTO/pcSheets/types.js";
import { mageFeats } from "shared/domain/encounters/dnd5e/pcWarcraft/identity.js";
import { clearcastingCantrip, clearcastingTrigger } from "shared/domain/encounters/dnd5e/pcWarcraft/mage.js";
import { pcIncapacitated } from "shared/domain/encounters/dnd5e/pcConditions.js";
import { Button } from "src/components/Button/Button.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { MageEffects, type MagePanel } from "./MageDamage.js";
import { CommandNote } from "../CommandNote.js";
import { useCommand } from "../useCommand.js";
import { canRun, usePcSheetAdapter } from "../adapter.js";
import { useReactionBlock } from "../play/ReactionUse.js";
import { CastPopover, pcCastChoices } from "../play/CastPopover.js";
import { Check, Group } from "../wizard/controls.js";
import styles from "../wizard/Wizard.module.css";

function Clearcasting({ spell, at }: { spell: Pick<PcSpellView, "name">; at: number }) {
  const { sheet, context, reactions, wizardBoard } = usePcSheetAdapter();
  const [critical, confirm] = useState(false);
  const [pick, choose] = useState<{ spell: PcSpellView; anchor: HTMLElement }>();
  const authority = context.authority;
  const issue = useReactionBlock() ?? (!canRun(context, "cast") || pcIncapacitated(sheet.vitals) ? "Casting is unavailable."
    : authority.kind !== "persistent" && !wizardBoard ? "Use the bound character’s quick sheet on the encounter board."
    : authority.kind === "live" && (reactions?.spent ?? authority.combat.reactionSpent) ? "Reaction already spent."
    : sheet.calculated.untrainedArmor?.reason);
  const spells = !issue && sheet.calculated.spells.filter(row => clearcastingCantrip(row)
    && pcCastChoices(sheet, row.sourceId, row.id).some(choice => choice.payment.kind !== "ritual"));
  return <Group title="Clearcasting · Reaction">
    {issue || !spells || !spells.length ? <p>{issue ?? "No Action cantrip is available."}</p> : <>
      <Check checked={critical} onChange={confirm}>I scored a Critical Hit with {spell.name}.</Check>
      <div className={styles.row}>
        {spells.map(row => <Button size="sm" key={row.sourceId + "/" + row.id} disabled={!critical || reactions?.locked}
          aria-haspopup="dialog" onClick={event => choose({ spell: row, anchor: event.currentTarget })}>
          {row.name} · {sheet.build.spellSources.find(source => source.id === row.sourceId)?.origin.name}
        </Button>)}
        {pick && critical && !reactions?.locked && spells.some(row => row.id === pick.spell.id && row.sourceId === pick.spell.sourceId)
          && <CastPopover anchor={pick.anchor} sourceId={pick.spell.sourceId} spellId={pick.spell.id} clearcasting={{ at, critical: true }}
            onClose={() => choose(undefined)} />}
      </div>
    </>}
  </Group>;
}

export function MageTools() {
  const { sheet, context, inGrave } = usePcSheetAdapter();
  const anchor = useRef<HTMLButtonElement>(null);
  const command = useCommand();
  const [open, display] = useState(false);
  if (inGrave || !canRun(context, "warcraft")) return null;
  const feats = mageFeats(sheet.build);
  if (!feats.clearcasting && !feats.streak && !feats.frost) return null;
  const trigger = clearcastingTrigger(sheet);
  const cast = sheet.play.mageCast;
  const run: MagePanel["run"] = async action => {
    const outcome = await command.submit({ kind: "warcraft", action: { kind: "mage", action },
      expected: { build: sheet.revisions.build, play: sheet.revisions.play } });
    return outcome?.kind === "ok";
  };
  const close = () => { display(false); command.dismiss(); };
  return <>
    <Button size="sm" ref={anchor} aria-haspopup="dialog" onClick={() => display(true)}>
      {trigger ? "Clearcasting · " + trigger.name : "Mage feats"}
      {!!sheet.play.mage?.burning?.length && " · " + sheet.play.mage.burning.length + " burning"}
    </Button>
    {open && <Dialog isOpen title="Mage feats" onClose={close} returnFocusRef={anchor} keepScrollOnReturn>
      <div className={styles.dialog}>
        <div className={styles.body} key={cast?.at}>
          {trigger && cast ? <Clearcasting spell={trigger} at={cast.at} />
            : feats.clearcasting && <p>After a spell attack scores a Critical Hit, use your Reaction to cast an Action cantrip.</p>}
          <MageEffects panel={{ sheet, run, locked: command.locked }} />
        </div>
        <div className={styles.footer}>
          <div role="status">{command.note ? <CommandNote command={command} /> : command.pending && "Saving…"}</div>
          <Button onClick={close}>Done</Button>
        </div>
      </div>
    </Dialog>}
  </>;
}
