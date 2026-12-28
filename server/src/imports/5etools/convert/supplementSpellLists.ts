import { asArray, isRecord } from "./primitives.js";

// The generated lookup also uses classVariant for lists printed in a spell's own supplement.
// Only reviewed matches on these revised classes count. In particular, TCE's spell table is
// separate from its optional additions to the legacy PHB classes. Superseded spells already
// have a direct entry on the newer printing. Never infer access for another class or setting.
interface SupplementList {
  classSource: "XPHB" | "EFA";
  className: string;
  spells: Record<string, Set<string>>;
}

const lists: SupplementList[] = [
  {
    classSource: "XPHB", className: "Wizard",
    spells: {
      xge: new Set([
        "abi-dalzim's horrid wilting", "absorb elements", "aganazzar's scorcher", "catapult", "cause fear",
        "control flames", "control winds", "create bonfire", "create homunculus", "crown of stars",
        "danse macabre", "dawn", "dust devil", "earth tremor", "earthbind", "elemental bane", "enemies abound",
        "erupting earth", "far step", "flame arrows", "frostbite", "gust", "immolation", "infernal calling",
        "infestation", "investiture of flame", "investiture of ice", "investiture of stone",
        "investiture of wind", "life transference", "maddening darkness", "mass polymorph",
        "maximilian's earthen grasp", "melf's minute meteors", "mental prison", "mighty fortress", "mold earth",
        "psychic scream", "pyrotechnics", "scatter", "shadow blade", "shape water", "sickening radiance",
        "skill empowerment", "skywrite", "snare", "snilloc's snowball swarm", "soul cage", "storm sphere",
        "summon greater demon", "summon lesser demons", "tenser's transformation", "thunder step", "tidal wave",
        "tiny servant", "transmute rock", "wall of light", "wall of sand", "wall of water", "warding wind",
        "watery sphere", "whirlwind",
      ]),
      tce: new Set([
        "dream of the blue veil", "intellect fortress", "spirit shroud", "summon shadowspawn",
        "tasha's caustic brew", "tasha's mind whip", "tasha's otherworldly guise",
      ]),
      ftd: new Set([
        "ashardalon's stride", "draconic transformation", "fizban's platinum shield", "nathair's mischief",
        "raulothim's psychic lance", "rime's binding ice",
      ]),
      bmt: new Set(["antagonize", "spirit of death", "spray of cards"]),
    },
  },
  {
    classSource: "XPHB", className: "Druid",
    spells: {
      xge: new Set([
        "absorb elements", "beast bond", "bones of the earth", "control flames", "control winds",
        "create bonfire", "druid grove", "dust devil", "earth tremor", "earthbind", "elemental bane",
        "erupting earth", "flame arrows", "frostbite", "guardian of nature", "gust", "healing spirit",
        "infestation", "investiture of flame", "investiture of ice", "investiture of stone",
        "investiture of wind", "maelstrom", "magic stone", "mold earth", "primal savagery", "primordial ward",
        "shape water", "skywrite", "snare", "tidal wave", "transmute rock", "wall of water", "warding wind",
        "watery sphere", "whirlwind", "wrath of nature",
      ]),
      ftd: new Set(["draconic transformation"]),
    },
  },
  {
    classSource: "XPHB", className: "Paladin",
    spells: {
      xge: new Set(["ceremony", "find greater steed", "holy weapon"]),
      tce: new Set(["spirit shroud"]),
    },
  },
  {
    classSource: "EFA", className: "Artificer",
    spells: {
      xge: new Set([
        "absorb elements", "catapult", "create bonfire", "elemental bane", "flame arrows", "frostbite",
        "magic stone", "pyrotechnics", "skill empowerment", "skywrite", "snare", "tiny servant", "transmute rock",
      ]),
      ftd: new Set(["ashardalon's stride"]),
    },
  },
];

export function supplementSpellLists(variants: unknown, name: string, source: string) {
  if (!isRecord(variants)) return [];
  const book = source.toLowerCase();
  const spell = name.toLowerCase();
  return lists.filter(({ className, classSource, spells }) => {
    const classes = variants[classSource];
    if (!isRecord(classes) || !Object.hasOwn(spells, book) || !spells[book].has(spell)) return false;
    const match = classes[className];
    return isRecord(match) && asArray(match.definedInSources).some(value => typeof value === "string" && value.toLowerCase() === book);
  });
}
