import { createHash } from "node:crypto";
import { enumerateInventory } from "./inventory.js";
import type { EffectPreset } from "shared/DTO/effects/types.js";
import type { CastSpell } from "./castSpells.js";
import type { Candidate, scanInventory } from "./inventory.js";

/** A spell has no family: it holds what it does itself. An item does too, and is not read here. */
export const families = ["features", "monsters"] as const;
export type Family = typeof families[number];
export type Inventory = Awaited<ReturnType<typeof scanInventory>>;

/** One review per candidate, with separate decisions for each authored outcome. */
export type Outcome =
  | { key: string; excluded: string }
  | { key: string; effectKey: string; variantKey?: string; disambiguator?: string };

export interface EffectPack {
  family: Family;
  /** Pin the reviewed bytes, even when a prose change keeps all candidate IDs. */
  inputDigest: string;
  reviews: { candidateId: string; outcomes: Outcome[] }[];
  effects: { key: string; preset: EffectPreset }[];
}

/** A family module exports buildPack. Only its own partition is supplied for review, with what the spells it casts leave. */
export type BuildPack = (candidates: readonly Candidate[], castSpell: CastSpell) => EffectPack;

/** Standalone synthetic review for tests and downstream library consumers. */
export function fixturePack() {
  const monster = { name: "Glass Viper", source: "XMM", hp: { average: 7, formula: "2d6" },
    action: [{ name: "Gaze", entries: ["A target falls asleep."] }],
    legendaryGroup: { name: "Glass Den", source: "XMM" } };
  const data = { monster: [monster] };
  const inputDigest = createHash("sha256").update(JSON.stringify(data)).digest("hex");
  const inventory = { ...enumerateInventory([{ path: "fixture.json", data }]), ref: "fixture", inputDigest };
  const parent = "2024|xmm|monster|glass%20viper";
  const source = { candidateId: parent + "/action/gaze", disambiguator: "sleep" };
  const pack: EffectPack = {
    family: "monsters", inputDigest,
    reviews: [
      { candidateId: parent, outcomes: [{ key: "body", excluded: "Abilities reviewed separately" }] },
      { candidateId: source.candidateId, outcomes: [{ key: "sleep", effectKey: "sleep", disambiguator: "sleep" }] },
    ],
    effects: [{ key: "sleep", preset: { name: "Drowsy", sources: [source], duration: { kind: "manual" },
      reminders: [{ context: "damage", text: "Check whether the target wakes." }] } }],
  };
  return { inventory, pack, monster };
}
