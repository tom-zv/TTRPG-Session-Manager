const fighterIdentity = { className: "Fighter", classSource: "XPHB", source: "XPHB" };
const championIdentity = { ...fighterIdentity, subclassShortName: "Champion", subclassSource: "XPHB" };
const clericSpells = {
  ability: { choose: ["int", "wis", "cha"] },
  known: { _: [{ choose: "level=0|class=Cleric", count: 2 }] },
  innate: { _: { daily: { 1: [{ choose: "level=1|class=Cleric" }] } } },
};

export function pcCatalogFixtures() {
  return {
    fighter: {
      class: [{
        name: "Fighter", source: "XPHB", edition: "one", hd: { number: 1, faces: 10 }, proficiency: ["str", "con"],
        primaryAbility: [{ str: true }, { dex: true }],
        startingProficiencies: { skills: [{ choose: { from: ["insight", "athletics", "history"], count: 2 } }], weapons: ["simple", "martial"] },
        multiclassing: { proficienciesGained: { armor: ["light", "medium"] } },
        classFeatures: [
          "Action Surge|Fighter|XPHB|2||First Action Surge",
          { classFeature: "Fighter Subclass|Fighter|XPHB|3", gainSubclassFeature: true },
          "Action Surge|Fighter|XPHB|17",
          "Action Surge|Fighter|XPHB|19",
        ],
      }],
      subclass: [
        {
          ...fighterIdentity, name: "Champion", shortName: "Champion",
          subclassFeatures: ["Champion|Fighter|XPHB|Champion|XPHB|3||Champion Features"],
        },
        {
          ...fighterIdentity, name: "Battle Master", shortName: "Battle Master",
          optionalfeatureProgression: [{ name: "Maneuvers", featureType: ["MV:B"], progression: { 3: 3, 7: 5 } }],
        },
        {
          name: "Purple Dragon Knight", shortName: "Banneret", className: "Fighter", classSource: "PHB", source: "SCAG",
          reprintedAs: ["Banneret|Fighter|XPHB|FRHoF"],
        },
        { ...fighterIdentity, name: "Banneret", shortName: "Banneret", source: "FRHoF" },
      ],
      classFeature: [
        { ...fighterIdentity, name: "Action Surge", level: 2, entries: ["Take a second action."] },
        { ...fighterIdentity, name: "Action Surge", level: 17, entries: ["Use Action Surge twice before resting."] },
        { ...fighterIdentity, name: "Fighter Subclass", level: 3, entries: ["Choose a Fighter specialization."] },
      ],
      subclassFeature: [
        {
          ...championIdentity, name: "Champion", level: 3,
          entries: ["Train for physical excellence.", {
            type: "entries", entries: [{ type: "refSubclassFeature", subclassFeature: "Improved Critical|Fighter|XPHB|Champion|XPHB|3" }],
          }],
        },
        { ...championIdentity, name: "Improved Critical", level: 3, entries: ["Your attack can critically hit on a 19."] },
      ],
    },
    warlock: {
      class: [{
        name: "Warlock", source: "XPHB", edition: "one", hd: { number: 1, faces: 8 },
        primaryAbility: [{ cha: true }],
        casterProgression: "pact", spellcastingAbility: "cha",
        cantripProgression: [2, 2, 2, 3, 3], preparedSpellsProgression: [2, 3, 4, 5, 6],
        optionalfeatureProgression: [{ name: "Eldritch Invocations", featureType: ["EI"], progression: [1, 3, 3, 3, 5] }],
      }],
    },
    races: {
      race: [{
        name: "Elf", source: "XPHB", size: ["M"], speed: 30, darkvision: 60,
        entries: [{ type: "entries", name: "Darkvision", entries: ["Darkvision to 60 feet."] }],
        _versions: [{
          name: "Elf; Drow Lineage", source: "XPHB", darkvision: 120,
          _mod: { entries: { mode: "replaceArr", replace: "Darkvision", items: { name: "Darkvision", entries: ["Darkvision to 120 feet."] } } },
          additionalSpells: [{ known: { 1: ["dancing lights|xphb#c"] } }],
        }],
      }, {
        name: "Human", source: "XPHB", feats: [{ anyFromCategory: { category: ["O"], count: 1 } }],
        skillProficiencies: [{ any: 1 }],
      }, {
        name: "Elf", source: "PHB", size: ["M"], speed: 30,
        entries: [{ name: "Darkvision", entries: ["Legacy vision."] }],
      }],
      subrace: [{
        name: "Moon Elf", source: "XPHB", raceName: "Elf", raceSource: "PHB", darkvision: 60,
        entries: [{ name: "Pale Vision", entries: ["Vision under moonlight."], data: { overwrite: "Darkvision" } }],
      }],
    },
    backgrounds: {
      background: [{
        name: "Acolyte", source: "XPHB",
        ability: [
          { choose: { weighted: { from: ["int", "wis", "cha"], weights: [2, 1] } } },
          { choose: { weighted: { from: ["int", "wis", "cha"], weights: [1, 1, 1] } } },
        ],
        feats: [{ "magic initiate; cleric|xphb": true }], skillProficiencies: [{ insight: true, religion: true }],
        toolProficiencies: [{ "calligrapher's supplies": true }],
        startingEquipment: [{ A: [{ item: "holy symbol|xphb" }] }],
        entries: [{ type: "list", items: [
          { type: "item", name: "Feat:", entry: "{@feat Magic Initiate|XPHB} (Cleric)" },
          { type: "item", name: "Duties:", entry: "Care for a local sanctuary." },
        ] }],
      }, { name: "Acolyte", source: "PHB", reprintedAs: ["Acolyte|XPHB"] }],
    },
    feats: {
      feat: [
        {
          name: "Magic Initiate", source: "XPHB", category: "O",
          entries: [{ name: "Cantrips", entries: ["Choose spells from a class list."] }],
          _versions: [{
            name: "Magic Initiate; Cleric", source: "XPHB",
            _mod: { entries: { mode: "replaceArr", replace: "Cantrips", items: { name: "Cantrips", entries: ["Choose from the {@filter Cleric|spells|level=0;1|class=Cleric} list."] } } },
            additionalSpells: [clericSpells],
          }],
        },
        { name: "Archery", source: "XPHB", category: "FS" },
        { name: "Alert", source: "XPHB", category: "O", entries: ["Stay ready."] },
        { name: "Alert", source: "PHB", reprintedAs: ["Alert|XPHB"] },
      ],
    },
    optionalFeatures: {
      optionalfeature: [
        {
          name: "Agonizing Blast", source: "XPHB", featureType: ["EI"],
          prerequisite: [{
            spell: [{ choose: "level=0|class=Warlock", entry: "a Warlock Cantrip That Deals Damage" }],
            level: { level: 2, class: { name: "Warlock", source: "XPHB" } },
          }],
          entries: [
            "Choose one of your known {@filter Warlock cantrips|spells|level=0|class=Warlock|damage type=force;fire} that deals damage.",
            "Apply the bonus to {@fancyTag the chosen cantrip|option|the spell you chose}.",
          ],
          consumes: { name: "Invocation" },
        },
        { name: "Archery", source: "PHB", featureType: ["FS:F"], reprintedAs: [{ uid: "Archery|XPHB", tag: "feat" }] },
      ],
    },
  };
}

export function pcCatalogFixtureInputs(fixtures = pcCatalogFixtures()) {
  const { fighter, warlock, ...sources } = fixtures;
  return { ...sources, classFiles: [{ file: "class/fighter.json", data: fighter }, { file: "class/warlock.json", data: warlock }] };
}
