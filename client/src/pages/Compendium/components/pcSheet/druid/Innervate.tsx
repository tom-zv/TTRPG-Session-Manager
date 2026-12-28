import { useState } from "react";
import type { PcRevisions } from "shared/DTO/pcSheets/types.js";
import { unusedInnervate } from "shared/domain/encounters/dnd5e/pcDruid/innervate.js";
import { Button } from "src/components/Button/Button.js";
import { ConfirmDialog } from "src/components/ConfirmDialog/ConfirmDialog.js";
import { canRun, usePcSheetAdapter } from "../adapter.js";
import { CommandNote } from "../CommandNote.js";
import { useCommand } from "../useCommand.js";
import styles from "./Druid.module.css";

export function InnervateSummary() {
  const { sheet } = usePcSheetAdapter();
  const count = unusedInnervate(sheet.play).length;
  return count ? <small className={styles.strip}>Innervate · {count} level 4 {count === 1 ? "slot" : "slots"} left.
    {" "}Choose Innervate when casting a prepared spell. Unused slots expire on a Long Rest.</small> : null;
}

type Confirmation = { expected: Pick<PcRevisions, "build" | "play">; release?: number };

/** Record only a casting from someone else. Self-targeting already records the slot with the cast. */
export function ReceivedInnervate() {
  const { sheet, context, inGrave } = usePcSheetAdapter();
  const command = useCommand();
  const [question, setQuestion] = useState<Confirmation>();
  if (inGrave || !canRun(context, "druid") || context.authority.kind === "other-scope"
    || context.authority.kind === "live" && !context.capabilities.liveActions) return null;
  const available = unusedInnervate(sheet.play);
  const recorded = !!sheet.play.innervate?.length;
  const last = available.findLast(grant => !grant.classId);
  const { build, play } = sheet.revisions;
  const remove = question?.release !== undefined;
  const confirm = () => {
    if (!question) return;
    setQuestion(undefined);
    const action = question.release === undefined
      ? { kind: "receiveInnervate", confirmed: true } as const
      : { kind: "releaseInnervate", at: question.release, confirmed: true } as const;
    void command.submit({ kind: "druid", action, expected: question.expected },
      { describe: () => remove ? "Removed one Innervate slot" : "Received a level 4 slot from Innervate" });
  };
  return (
    <section className={styles.strip} aria-label="Receiving Innervate">
      <div className={styles.row}>
        <Button size="sm" variant="ghost" disabled={command.locked} aria-haspopup="dialog"
          onClick={() => setQuestion({ expected: { build, play } })}>Receive Innervate</Button>
        {last && <Button size="sm" variant="ghost" disabled={command.locked} aria-haspopup="dialog"
          onClick={() => setQuestion({ expected: { build, play }, release: last.at })}>Remove received slot</Button>}
      </div>
      <CommandNote command={command} />
      <ConfirmDialog isOpen={!!question} onCancel={() => setQuestion(undefined)} onConfirm={confirm}
        title={remove ? "Remove an Innervate slot?" : "Did another caster use Innervate on you?"}
        confirmLabel={remove ? "Remove slot" : recorded ? "Confirm separate casting" : "Record slot"}
        message={remove ? "Remove your most recent unspent gift. This does not refund the caster."
          : <>Record a level 4 slot for {sheet.entity.name} until used on a prepared spell or a Long Rest.
            {" "}A self-cast is recorded automatically. Only this sheet changes.
            {recorded && <> You have {available.length} Innervate {available.length === 1 ? "slot" : "slots"} left.
              {" "}Confirm only a separate casting.</>}</>} />
    </section>
  );
}
