import { manual, minutes } from "../../encounterEffects/spellVariants.js";
import { always, gain, hit, landed, left, onlyIf, save, self, shot, sourceEnd, sourceStart, targetEnd, targetStart, those, use, type CreatureUses } from "./shared.js";

export const summoned: CreatureUses = {
  "aberrant spirit|xphb": {
    "action/Claw (Slaad Only)": use([hit(landed())], left(sourceStart, "Block healing on the hit creature.")),
  },
  "beast of the land|xphb": {
    "action/Beast's Strike": use([hit(...onlyIf("it is Large or smaller, after a charge of 20 feet", landed()))], left(manual, "Clear on standing.", "prone")),
  },
  "beast of the sea|xphb": {
    "action/Beast's Strike": use([hit(landed())], left(manual, "Use the summoner’s spell save DC for escape and clear on release.", "grappled")),
  },
  "celestial spirit|xphb": {
    "action/Radiant Mace (Defender Only)": use([hit(), those(1, gain({ dice: { base: 1, sides: 10 } }))]),
  },
  "construct spirit|xphb": {
    "trait/Stony Lethargy (Stone Only)": use([save("wis", landed())], left(targetStart, "Halve speed and prevent opportunity attacks.")),
  },
  "draconic spirit|xphb": {
    "trait/Shared Resistances": use([those(1, always())], left(manual, "Give the summoner resistance to the selected type until the summon ends.")),
  },
  "fey spirit|xphb": {
    "bonus action/Fey Step": use([self(...onlyIf("its mood is Fuming", always("Fuming")), ...onlyIf("its mood is Tricksy", always("Tricksy"))), save("wis", landed("Mirthful"))], {
      Fuming: left(manual, "Advantage on the spirit’s next attack this turn. Clear on use or turn end."),
      Mirthful: left(minutes(1), "Charmed by both summoner and spirit. Clear on damage.", "charmed"),
      Tricksy: left(sourceEnd, "Mark the 10-foot Cube of magical Darkness."),
    }, "One of the three, by the spirit’s mood. The save is for Mirthful."),
  },
  "giant insect|xphb": {
    "action/Web Bolt (Spider Only)": use([shot(landed())], left(sourceStart, "Set speed to zero.")),
    "bonus action/Venomous Spew (Centipede Only)": use([save("con", landed())], left(sourceStart, undefined, "poisoned")),
  },
  "otherworldly steed|xphb": {
    "bonus action/Fell Glare (Fiend Only; Recharges after a Long Rest)": use([save("wis", landed())], left(manual, "Until the end of the summoner’s next turn.", "frightened")),
  },
  "undead spirit|xphb": {
    "action/Deathly Touch (Ghostly Only)": use([hit(landed())], left(targetEnd, undefined, "frightened")),
    "action/Rotting Claw (Putrid Only)": use([hit(...onlyIf("it is Poisoned", landed()))], left(targetEnd, undefined, "paralyzed")),
    "trait/Festering Aura (Putrid Only)": use([save("con", landed())], left(targetStart, "The summoner is exempt.", "poisoned")),
  },
};
