import type { Reopening } from "../../LiveEncounter/Console/useCorrections.js";
import { turnText } from "./causes.js";
import { shownEffectName, type Board } from "./useEffectPicker.js";

/** Opens an action that was undone in Activity as a draft on this board. An open one is set aside for it like for any other. */
export function reopeningOn({ targets, editor, viewer, members, basis, effects }: Board): Reopening | undefined {
  if (!targets) return undefined;
  const effect = targets.draft?.action === "effect" ? editor : undefined;
  return {
    ready: targets.ready && !targets.paused, runId: targets.gm?.runId, reserve: targets.reserve,
    noRoom: ({ link }) => targets.noRoom(link, effect),
    open: (input, about) => {
      const now = input.link && targets.gm?.linked(input.link)?.now;
      if (!now) return targets.reopen(input, about, undefined, effect);
      const { app, due } = now;
      const name = shownEffectName(viewer, members, app);
      // Two effects of one name are told apart as in the view of their target.
      const twin = effects?.applications.some(other => other.id !== app.id && shownEffectName(viewer, members, other) === name);
      return targets.reopen(input, about, { name: twin ? `${name} · #${app.id}` : name, when: due ? turnText({ members, viewer, basis }, due) : undefined }, effect);
    },
  };
}
