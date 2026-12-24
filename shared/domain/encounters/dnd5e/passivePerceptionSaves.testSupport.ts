import type { PcBuild } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "./entity.js";
import type { UpdateEntityRequest } from "./entityValidation.js";

// Saves of a character in the Compendium editor. The client test opens a character that shows `shown`, makes each step's
// `edit` and expects its `body`; the server test brings a level 3 character to `shown`, sends the same bodies and expects `saved`.

interface PassivePerceptionStep {
  /** `perception`: the skill's new modifier, or null to remove it. `passive`: the text typed in Senses, "" ticks automatic. */
  edit: { perception?: string | null; passive?: string };
  /** The number the editor shows before the save. */
  reads: number;
  /** A player types this number on the sheet after the draft was opened, before the save. */
  meanwhile?: number;
  /** What the save holds of skills and passive Perception, and nothing else of the two. */
  body: Pick<UpdateEntityRequest, "skills" | "passivePerception">;
  /** `automatic`: what the sheet gives without the typed number, as the save's answer says. */
  saved: { shows: number; typed: number | null; automatic: number };
}

interface PassivePerceptionSave {
  name: string;
  /** The saved sheet behind `shown`. Absent: a character made by its player, whose sheet was never saved. */
  sheet?: Pick<PcBuild, "skills" | "passivePerceptionOverride">;
  /** Holds a feat with +5 to passive Perception. */
  observant?: true;
  wis: number;
  shown: Pick<DnD5eEntityDetails, "skills" | "passivePerception"> & Required<Pick<DnD5eEntityDetails, "passivePerceptionState">>;
  /** The saves of one open editor, in order. */
  steps: readonly PassivePerceptionStep[];
}

const typed = (modifier: string, passive: number): NonNullable<PassivePerceptionSave["sheet"]> =>
  ({ skills: { perception: { totalOverride: modifier } }, passivePerceptionOverride: passive });
const trained = { skills: { perception: { rank: "proficient" } }, passivePerceptionOverride: null } satisfies PassivePerceptionSave["sheet"];

/** Automatic numbers of 12, and of 18 with the feat. */
const automatic = { sheet: trained, wis: 10, shown: { skills: { perception: "+2" }, passivePerception: 12, passivePerceptionState: { typed: false, automatic: 12 } } } as const;
const observant = {
  sheet: trained, observant: true, wis: 12, shown: { skills: { perception: "+3" }, passivePerception: 18, passivePerceptionState: { typed: false, automatic: 18 } },
} as const;
/** Typed: 15 over an automatic 12, 15 over an automatic 15, and the 13 that is 10 + Perception under the feat's 18. */
const typed15 = { sheet: typed("+2", 15), wis: 10, shown: { skills: { perception: "+2" }, passivePerception: 15, passivePerceptionState: { typed: true, automatic: 12 } } } as const;
const typedSame = { sheet: typed("+5", 15), wis: 10, shown: { skills: { perception: "+5" }, passivePerception: 15, passivePerceptionState: { typed: true, automatic: 15 } } } as const;
const observant13 = {
  sheet: { ...trained, passivePerceptionOverride: 13 }, observant: true, wis: 12,
  shown: { skills: { perception: "+3" }, passivePerception: 13, passivePerceptionState: { typed: true, automatic: 18 } },
} as const;

export const PASSIVE_PERCEPTION_SAVES: readonly PassivePerceptionSave[] = [
  {
    name: "the number shown before is typed after the training is removed", ...automatic,
    steps: [{ edit: { perception: null, passive: "12" }, reads: 12, body: { skills: {}, passivePerception: 12 }, saved: { shows: 12, typed: 12, automatic: 10 } }],
  },
  {
    name: "the number a feat gave is typed after the training is removed", ...observant,
    steps: [{ edit: { perception: null, passive: "18" }, reads: 18, body: { skills: {}, passivePerception: 18 }, saved: { shows: 18, typed: 18, automatic: 16 } }],
  },
  {
    name: "10 + Perception is typed over a higher number a feat gives", ...observant,
    steps: [{ edit: { passive: "13" }, reads: 13, body: { passivePerception: 13 }, saved: { shows: 13, typed: 13, automatic: 18 } }],
  },
  {
    name: "Perception changes under a typed 10 + Perception that a feat's bonus is not in", ...observant13,
    steps: [{ edit: { perception: "+5" }, reads: 13, body: { skills: { perception: "+5" } }, saved: { shows: 13, typed: 13, automatic: 20 } }],
  },
  {
    name: "Perception changes under an automatic number that has a feat's bonus", ...observant,
    steps: [{ edit: { perception: "+5" }, reads: 20, body: { skills: { perception: "+5" } }, saved: { shows: 20, typed: null, automatic: 20 } }],
  },
  {
    name: "Perception changes under a typed number that equals the automatic one", ...typedSame,
    steps: [{ edit: { perception: "+7" }, reads: 15, body: { skills: { perception: "+7" } }, saved: { shows: 15, typed: 15, automatic: 17 } }],
  },
  {
    name: "Perception changes and a typed number that equals the automatic one is made automatic", ...typedSame,
    steps: [{ edit: { perception: "+7", passive: "" }, reads: 17, body: { skills: { perception: "+7" }, passivePerception: null }, saved: { shows: 17, typed: null, automatic: 17 } }],
  },
  {
    name: "Perception changes under an automatic number", ...automatic,
    steps: [{ edit: { perception: null }, reads: 10, body: { skills: {} }, saved: { shows: 10, typed: null, automatic: 10 } }],
  },
  {
    name: "Perception changes under another typed number", ...typed15,
    steps: [{ edit: { perception: "+4" }, reads: 15, body: { skills: { perception: "+4" } }, saved: { shows: 15, typed: 15, automatic: 14 } }],
  },
  {
    name: "a typed number is made automatic", ...typed15,
    steps: [{ edit: { passive: "" }, reads: 12, body: { passivePerception: null }, saved: { shows: 12, typed: null, automatic: 12 } }],
  },
  {
    name: "a typed number under a feat's bonus is made automatic", ...observant13,
    steps: [{ edit: { passive: "" }, reads: 18, body: { passivePerception: null }, saved: { shows: 18, typed: null, automatic: 18 } }],
  },
  {
    name: "another field is saved over a typed number", ...typed15,
    steps: [{ edit: {}, reads: 15, body: {}, saved: { shows: 15, typed: 15, automatic: 12 } }],
  },
  {
    name: "a player types a number while the draft is open, and the draft changes Perception", ...automatic,
    steps: [{ edit: { perception: "+4" }, reads: 14, meanwhile: 20, body: { skills: { perception: "+4" } }, saved: { shows: 20, typed: 20, automatic: 14 } }],
  },
  {
    name: "a character without a stored number gets Perception", wis: 10,
    shown: { skills: {}, passivePerceptionState: { typed: false, automatic: 10 } },
    // Without a saved sheet the stat block's number is all there is.
    steps: [{ edit: { perception: "+4" }, reads: 14, body: { skills: { perception: "+4" } }, saved: { shows: 14, typed: null, automatic: 14 } }],
  },
  {
    name: "saves in a row: Perception, a typed number, Perception, automatic", ...observant,
    steps: [
      { edit: { perception: "+5" }, reads: 20, body: { skills: { perception: "+5" } }, saved: { shows: 20, typed: null, automatic: 20 } },
      { edit: { passive: "15" }, reads: 15, body: { passivePerception: 15 }, saved: { shows: 15, typed: 15, automatic: 20 } },
      { edit: { perception: "+7" }, reads: 15, body: { skills: { perception: "+7" } }, saved: { shows: 15, typed: 15, automatic: 22 } },
      { edit: { passive: "" }, reads: 22, body: { passivePerception: null }, saved: { shows: 22, typed: null, automatic: 22 } },
    ],
  },
  {
    name: "saves in a row: a player's number is kept by the first and made automatic by the second", ...automatic,
    steps: [
      { edit: { perception: "+4" }, reads: 14, meanwhile: 20, body: { skills: { perception: "+4" } }, saved: { shows: 20, typed: 20, automatic: 14 } },
      { edit: { passive: "" }, reads: 14, body: { passivePerception: null }, saved: { shows: 14, typed: null, automatic: 14 } },
    ],
  },
];
