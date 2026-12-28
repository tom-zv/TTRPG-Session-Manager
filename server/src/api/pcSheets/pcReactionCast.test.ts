import { expect, test } from "vitest";
import type { PcClassId, PcPlayState, PcSpellId } from "shared/DTO/pcSheets/types.js";
import { initialPcPlayState } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { reactionCast, reverseReactionCasts } from "./pcReactionCast.js";

test("reversing a reaction restores a Libram disguise without writing inventory history or rolling back copied spells", () => {
  const classId = "wizard" as PcClassId;
  const rowId = "libram";
  const play = (spells: string[], active?: true): PcPlayState => ({
    ...initialPcPlayState(), wizards: [{ classId, volumes: [{ rowId, spells: spells as PcSpellId[], ...(active && { semblance: active }) }] }],
  });
  const journal = reactionCast(play(["page-one"], true), play(["page-one"]), 1)!;
  expect(JSON.stringify(journal)).not.toContain("page-one");
  const history = [JSON.parse(JSON.stringify(journal)) as typeof journal];
  const newer = play(["page-one", "page-two"]);
  const restored = reverseReactionCasts(newer, 1, history, false);
  expect(restored).toEqual(play(["page-one", "page-two"], true));
  expect(reverseReactionCasts(restored, 1, history, true)).toEqual(newer);
  expect(reverseReactionCasts(newer, 2, history, false)).toBe(newer);
});
