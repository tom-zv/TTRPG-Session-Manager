import type { PcSpell } from "shared/DTO/pcSheets/types.js";

/** TCE PDF 135 requires one creature. AU PDF 20 further distinguishes a spirit
 * with its own stat block. Spell effects, objects and area damage don't count. */
type Summon = "single" | "spirit" | "many" | { confirm: string };

const spirits = ["Summon Aberration", "Summon Beast", "Summon Celestial", "Summon Construct",
  "Summon Elemental", "Summon Fey", "Summon Fiend"];
const newFamiliar = { confirm: "I summoned a familiar instead of changing the form of one I already had." };
const named = { confirm: "This casting brought the named creature through the gate." };
const wish = { confirm: "This wish summoned or created exactly one creature." };
const chooseOne = { confirm: "I chose the option that summons just one creature." };
const spells = new Map<string, Map<string, Summon>>();

function include(source: string, kind: Summon, ...names: string[]) {
  const entries = spells.get(source) ?? new Map<string, Summon>();
  for (const name of names) entries.set(name, kind);
  spells.set(source, entries);
}

// PHB PDF 226–227, 241, 245, 266, 289 and XPHB PDF 256–257, 274, 279–281, 306–307, 324–328, 343.
// The revised Conjure series makes spell effects. Even the attack in Conjure Fey is the caster's.
for (const source of ["PHB", "XPHB"]) {
  include(source, "single", "Find Steed", "Planar Ally");
  include(source, newFamiliar, "Find Familiar");
  include(source, named, "Gate");
  include(source, wish, "Wish");
}
include("PHB", "single", "Conjure Celestial", "Conjure Elemental", "Conjure Fey");
include("PHB", chooseOne, "Conjure Animals", "Conjure Minor Elementals", "Conjure Woodland Beings");
include("XPHB", "single", "Giant Insect");
include("XPHB", "spirit", ...spirits, "Summon Dragon");

// PDF pages XGE 157, 159, 167–168, TCE 110–114, FTD 23–24, EFA 22 and AU 39, 47–48.
include("XGE", "single", "Find Greater Steed", "Infernal Calling", "Summon Greater Demon");
include("XGE", "many", "Summon Lesser Demons");
include("TCE", "spirit", ...spirits, "Summon Shadowspawn");
include("FTD", "spirit", "Summon Draconic Spirit");
include("EFA", "single", "Homunculus Servant");
include("AU", "single", "Battle Familiar");
include("AU", "spirit", "Summon Dinosaur", "Summon Plant");

export function conjuredCreature(spell: PcSpell, rank = spell.level): Summon | undefined {
  if (spell.magic?.school !== "conjuration" || !spell.source) return;
  const summon = spells.get(spell.source)?.get(spell.name);
  if (summon === chooseOne && rank >= (spell.name === "Conjure Animals" ? 5 : 6)) return "many";
  return summon;
}

export function codexPower(spell: PcSpell, rank = spell.level) {
  const kind = conjuredCreature(spell, rank);
  if (!kind || kind === "many") return;
  return {
    effect: "The summoned creature gains Advantage on attack rolls for 1 minute.",
    confirm: typeof kind === "object" ? kind.confirm : undefined,
  };
}
