// Real 5etools entries for the PC builder fixtures (step 10-r7), copied verbatim from 5etools-src
// data/ at commit 01b77a4f43acd1de2822250d1046f1a4d83334ec: XPHB Elf (Drow, High Elf, Wood Elf lineages), Human and Dragonborn (all 10 lineages), XPHB Entertainer, SCAG
// Urban Bounty Hunter, XPHB Musician, Skilled and Alert, XPHB Bard (class features to level 3, College of Lore)
// and XPHB Monk (class features to level 3). Only whole entries were filtered; none was edited.
// Regenerate with the extraction recorded in .agents/plans/compendium/pc-builder/steps/10-r7.report.md.

export function pcBuilderRealInputs() {
  const fixtures = {
    "races": {
      "race": [
        {
          "name": "Elf",
          "source": "XPHB",
          "page": 189,
          "srd52": true,
          "basicRules2024": true,
          "edition": "one",
          "creatureTypes": [
            "humanoid"
          ],
          "size": [
            "M"
          ],
          "speed": 30,
          "darkvision": 60,
          "traitTags": [
            "Improved Resting"
          ],
          "skillProficiencies": [
            {
              "choose": {
                "from": [
                  "insight",
                  "perception",
                  "survival"
                ]
              }
            }
          ],
          "soundClip": {
            "type": "internal",
            "path": "races/elf.opus"
          },
          "additionalSpells": [
            {
              "name": "Drow",
              "innate": {
                "3": {
                  "daily": {
                    "1": [
                      "faerie fire|xphb"
                    ]
                  }
                },
                "5": {
                  "daily": {
                    "1": [
                      "darkness|xphb"
                    ]
                  }
                }
              },
              "ability": {
                "choose": [
                  "int",
                  "wis",
                  "cha"
                ]
              },
              "known": {
                "1": [
                  "dancing lights|xphb#c"
                ]
              }
            },
            {
              "name": "High Elf",
              "innate": {
                "3": {
                  "daily": {
                    "1": [
                      "detect magic|xphb"
                    ]
                  }
                },
                "5": {
                  "daily": {
                    "1": [
                      "misty step|xphb"
                    ]
                  }
                }
              },
              "ability": {
                "choose": [
                  "int",
                  "wis",
                  "cha"
                ]
              },
              "known": {
                "1": {
                  "_": [
                    {
                      "choose": "level=0|class=Wizard"
                    }
                  ]
                }
              }
            },
            {
              "name": "Wood Elf",
              "innate": {
                "3": {
                  "daily": {
                    "1": [
                      "longstrider|xphb"
                    ]
                  }
                },
                "5": {
                  "daily": {
                    "1": [
                      "pass without trace|xphb"
                    ]
                  }
                }
              },
              "ability": {
                "choose": [
                  "int",
                  "wis",
                  "cha"
                ]
              },
              "known": {
                "1": [
                  "druidcraft|xphb#c"
                ]
              }
            }
          ],
          "sizeEntry": {
            "type": "item",
            "name": "Size:",
            "entries": [
              "Medium (about 5-6 feet tall)"
            ]
          },
          "entries": [
            {
              "type": "entries",
              "name": "Darkvision",
              "entries": [
                "You have {@sense Darkvision|XPHB} with a range of 60 feet."
              ]
            },
            {
              "type": "entries",
              "name": "Elven Lineage",
              "entries": [
                "You are part of a lineage that grants you supernatural abilities. Choose a lineage from the Elven Lineages table. You gain the level 1 benefit of that lineage.",
                "When you reach character levels 3 and 5, you learn a higher-level spell, as shown on the table. You always have that spell prepared. You can cast it once without a spell slot, and you regain the ability to cast it in that way when you finish a {@variantrule Long Rest|XPHB}. You can also cast the spell using any spell slots you have of the appropriate level.",
                "Intelligence, Wisdom, or Charisma is your spellcasting ability for the spells you cast with this trait (choose the ability when you select the lineage).",
                {
                  "type": "table",
                  "caption": "Elven Lineages",
                  "colLabels": [
                    "Lineage",
                    "Level 1",
                    "Level 3",
                    "Level 5"
                  ],
                  "colStyles": [
                    "col-2",
                    "col-6",
                    "col-2",
                    "col-2"
                  ],
                  "rows": [
                    [
                      "Drow",
                      "The range of your {@sense Darkvision|XPHB} increases to 120 feet. You also know the {@spell Dancing Lights|XPHB} cantrip.",
                      "{@spell Faerie Fire|XPHB}",
                      "{@spell Darkness|XPHB}"
                    ],
                    [
                      "High Elf",
                      "You know the {@spell Prestidigitation|XPHB} cantrip. Whenever you finish a {@variantrule Long Rest|XPHB}, you can replace that cantrip with a different {@filter cantrip from the Wizard spell list|spells|level=0|class=Wizard}.",
                      "{@spell Detect Magic|XPHB}",
                      "{@spell Misty Step|XPHB}"
                    ],
                    [
                      "Wood Elf",
                      "Your {@variantrule Speed|XPHB} increases to 35 feet. You also know the {@spell Druidcraft|XPHB} cantrip.",
                      "{@spell Longstrider|XPHB}",
                      "{@spell Pass without Trace|XPHB}"
                    ]
                  ]
                }
              ]
            },
            {
              "type": "entries",
              "name": "Fey Ancestry",
              "entries": [
                "You have {@variantrule Advantage|XPHB} on saving throws you make to avoid or end the {@condition Charmed|XPHB} condition."
              ]
            },
            {
              "type": "entries",
              "name": "Keen Senses",
              "entries": [
                "You have proficiency in the {@skill Insight|XPHB}, {@skill Perception|XPHB}, or {@skill Survival|XPHB} skill."
              ]
            },
            {
              "type": "entries",
              "name": "Trance",
              "entries": [
                "You don't need to sleep, and magic can't put you to sleep. You can finish a {@variantrule Long Rest|XPHB} in 4 hours if you spend those hours in a trancelike meditation, during which you retain consciousness."
              ]
            }
          ],
          "hasFluff": true,
          "hasFluffImages": true,
          "_versions": [
            {
              "name": "Elf; Drow Lineage",
              "source": "XPHB",
              "_mod": {
                "entries": [
                  {
                    "mode": "replaceArr",
                    "replace": "Elven Lineage",
                    "items": {
                      "name": "Elven Lineage (Drow)",
                      "type": "entries",
                      "entries": [
                        "You are part of a lineage that grants you supernatural abilities. The range of your {@sense Darkvision|XPHB} increases to 120 feet. You also know the {@spell Dancing Lights|XPHB} cantrip.",
                        "When you reach character level 3, you learn the {@spell Faerie Fire|XPHB} spell. When you reach character level 5, you also learn the {@spell Darkness|XPHB} spell. You always have these spells prepared, and you can cast each spell once without a spell slot. Once you cast either of these spells with this trait, you can't cast that spell with it again until you finish a {@variantrule Long Rest|XPHB}. You can also cast the spell using any spell slots you have of the appropriate level.",
                        "Intelligence, Wisdom, or Charisma is your spellcasting ability for the spells you cast with this trait (choose the ability when you select the lineage)."
                      ]
                    }
                  },
                  {
                    "mode": "replaceArr",
                    "replace": "Darkvision",
                    "items": {
                      "name": "Darkvision",
                      "type": "entries",
                      "entries": [
                        "You have {@sense Darkvision|XPHB} with a range of 120 feet."
                      ]
                    }
                  }
                ]
              },
              "darkvision": 120,
              "additionalSpells": [
                {
                  "innate": {
                    "3": {
                      "daily": {
                        "1": [
                          "faerie fire|xphb"
                        ]
                      }
                    },
                    "5": {
                      "daily": {
                        "1": [
                          "darkness|xphb"
                        ]
                      }
                    }
                  },
                  "ability": {
                    "choose": [
                      "int",
                      "wis",
                      "cha"
                    ]
                  },
                  "known": {
                    "1": [
                      "dancing lights|xphb#c"
                    ]
                  }
                }
              ]
            },
            {
              "name": "Elf; High Elf Lineage",
              "source": "XPHB",
              "_mod": {
                "entries": {
                  "mode": "replaceArr",
                  "replace": "Elven Lineage",
                  "items": {
                    "name": "Elven Lineage (High Elf)",
                    "type": "entries",
                    "entries": [
                      "You are part of a lineage that grants you supernatural abilities. You know the {@spell Prestidigitation|XPHB} cantrip. Whenever you finish a {@variantrule Long Rest|XPHB}, you can replace that cantrip with a different {@filter cantrip from the Wizard spell list|spells|level=0|class=Wizard}.",
                      "When you reach character level 3, you learn the {@spell Detect Magic|XPHB} spell. When you reach character level 5, you also learn the {@spell Misty Step|XPHB} spell. You always have these spells prepared, and you can cast each spell once without a spell slot. Once you cast either of these spells with this trait, you can't cast that spell with it again until you finish a {@variantrule Long Rest|XPHB}. You can also cast the spell using any spell slots you have of the appropriate level.",
                      "Intelligence, Wisdom, or Charisma is your spellcasting ability for the spells you cast with this trait (choose the ability when you select the lineage)."
                    ]
                  }
                }
              },
              "additionalSpells": [
                {
                  "innate": {
                    "3": {
                      "daily": {
                        "1": [
                          "detect magic|xphb"
                        ]
                      }
                    },
                    "5": {
                      "daily": {
                        "1": [
                          "misty step|xphb"
                        ]
                      }
                    }
                  },
                  "ability": {
                    "choose": [
                      "int",
                      "wis",
                      "cha"
                    ]
                  },
                  "known": {
                    "1": {
                      "_": [
                        {
                          "choose": "level=0|class=Wizard"
                        }
                      ]
                    }
                  }
                }
              ]
            },
            {
              "name": "Elf; Wood Elf Lineage",
              "source": "XPHB",
              "_mod": {
                "entries": {
                  "mode": "replaceArr",
                  "replace": "Elven Lineage",
                  "items": {
                    "name": "Elven Lineage (Wood Elf)",
                    "type": "entries",
                    "entries": [
                      "You are part of a lineage that grants you supernatural abilities. Your {@variantrule Speed|XPHB} increases to 35 feet. You also know the {@spell Druidcraft|XPHB} cantrip.",
                      "When you reach character level 3, you learn the {@spell Longstrider|XPHB} spell. When you reach character level 5, you also learn the {@spell Pass without Trace|XPHB} spell. You always have these spells prepared, and you can cast each spell once without a spell slot. Once you cast either of these spells with this trait, you can't cast that spell with it again until you finish a {@variantrule Long Rest|XPHB}. You can also cast the spell using any spell slots you have of the appropriate level.",
                      "Intelligence, Wisdom, or Charisma is your spellcasting ability for the spells you cast with this trait (choose the ability when you select the lineage)."
                    ]
                  }
                }
              },
              "speed": 35,
              "additionalSpells": [
                {
                  "innate": {
                    "3": {
                      "daily": {
                        "1": [
                          "longstrider|xphb"
                        ]
                      }
                    },
                    "5": {
                      "daily": {
                        "1": [
                          "pass without trace|xphb"
                        ]
                      }
                    }
                  },
                  "ability": {
                    "choose": [
                      "int",
                      "wis",
                      "cha"
                    ]
                  },
                  "known": {
                    "1": [
                      "druidcraft|xphb#c"
                    ]
                  }
                }
              ]
            }
          ]
        },
        {
          "name": "Human",
          "source": "XPHB",
          "page": 194,
          "srd52": true,
          "basicRules2024": true,
          "edition": "one",
          "creatureTypes": [
            "humanoid"
          ],
          "size": [
            "S",
            "M"
          ],
          "speed": 30,
          "feats": [
            {
              "anyFromCategory": {
                "category": [
                  "O"
                ],
                "count": 1
              }
            }
          ],
          "skillProficiencies": [
            {
              "any": 1
            }
          ],
          "soundClip": {
            "type": "internal",
            "path": "races/human.opus"
          },
          "sizeEntry": {
            "type": "item",
            "name": "Size:",
            "entries": [
              "Medium (about 4-7 feet tall) or Small (about 2-4 feet tall), chosen when you select this species"
            ]
          },
          "entries": [
            {
              "type": "entries",
              "name": "Resourceful",
              "entries": [
                "You gain {@variantrule Heroic Inspiration|XPHB} whenever you finish a {@variantrule Long Rest|XPHB}."
              ]
            },
            {
              "type": "entries",
              "name": "Skillful",
              "entries": [
                "You gain proficiency in one skill of your choice."
              ]
            },
            {
              "type": "entries",
              "name": "Versatile",
              "entries": [
                "You gain an {@filter Origin feat|feats|category=o} of your choice (see {@book chapter 5|XPHB|5}). {@feat Skilled|XPHB} is recommended."
              ]
            }
          ],
          "hasFluff": true,
          "hasFluffImages": true
        },
        {
          "name": "Dragonborn",
          "source": "XPHB",
          "page": 187,
          "srd52": true,
          "basicRules2024": true,
          "edition": "one",
          "creatureTypes": [
            "humanoid"
          ],
          "size": [
            "M"
          ],
          "speed": 30,
          "darkvision": 60,
          "resist": [
            {
              "choose": {
                "from": [
                  "acid",
                  "lightning",
                  "fire",
                  "poison",
                  "cold"
                ]
              }
            }
          ],
          "soundClip": {
            "type": "internal",
            "path": "races/dragonborn.opus"
          },
          "sizeEntry": {
            "type": "item",
            "name": "Size:",
            "entries": [
              "Medium (about 5-7 feet tall)"
            ]
          },
          "entries": [
            {
              "type": "entries",
              "name": "Draconic Ancestry",
              "entries": [
                "Your lineage stems from a dragon progenitor. Choose the kind of dragon from the Draconic Ancestors table. Your choice affects your Breath Weapon and {@variantrule Damage|XPHB} {@variantrule Resistance|XPHB} traits as well as your appearance.",
                {
                  "type": "table",
                  "caption": "Draconic Ancestors",
                  "colLabels": [
                    "Dragon",
                    "Damage Type"
                  ],
                  "colStyles": [
                    "col-6",
                    "col-6"
                  ],
                  "rows": [
                    [
                      "Black",
                      "Acid"
                    ],
                    [
                      "Blue",
                      "Lightning"
                    ],
                    [
                      "Brass",
                      "Fire"
                    ],
                    [
                      "Bronze",
                      "Lightning"
                    ],
                    [
                      "Copper",
                      "Acid"
                    ],
                    [
                      "Gold",
                      "Fire"
                    ],
                    [
                      "Green",
                      "Poison"
                    ],
                    [
                      "Red",
                      "Fire"
                    ],
                    [
                      "Silver",
                      "Cold"
                    ],
                    [
                      "White",
                      "Cold"
                    ]
                  ]
                }
              ]
            },
            {
              "type": "entries",
              "name": "Breath Weapon",
              "entries": [
                "When you take the {@action Attack|XPHB} action on your turn, you can replace one of your attacks with an exhalation of magical energy in either a 15-foot {@variantrule Cone [Area of Effect]|XPHB|Cone} or a 30-foot {@variantrule Line [Area of Effect]|XPHB|Line} that is 5 feet wide (choose the shape each time). Each creature in that area must make a Dexterity saving throw ({@dc 8} plus your Constitution modifier and {@variantrule Proficiency|XPHB|Proficiency Bonus}). On a failed save, a creature takes {@damage 1d10} damage of the type determined by your Draconic Ancestry trait. On a successful save, a creature takes half as much damage. This damage increases by {@damage 1d10} when you reach character levels 5 ({@damage 2d10}), 11 ({@damage 3d10}), and 17 ({@damage 4d10}).",
                "You can use this Breath Weapon a number of times equal to your {@variantrule Proficiency|XPHB|Proficiency Bonus}, and you regain all expended uses when you finish a {@variantrule Long Rest|XPHB}."
              ]
            },
            {
              "type": "entries",
              "name": "Damage Resistance",
              "entries": [
                "You have {@variantrule Resistance|XPHB} to the damage type determined by your Draconic Ancestry trait."
              ]
            },
            {
              "type": "entries",
              "name": "Darkvision",
              "entries": [
                "You have {@sense Darkvision|XPHB} with a range of 60 feet."
              ]
            },
            {
              "type": "entries",
              "name": "Draconic Flight",
              "entries": [
                "When you reach character level 5, you can channel draconic magic to give yourself temporary flight. As a {@variantrule Bonus Action|XPHB}, you sprout spectral wings on your back that last for 10 minutes or until you retract the wings (no action required) or have the {@condition Incapacitated|XPHB} condition. During that time, you have a {@variantrule Fly Speed|XPHB} equal to your {@variantrule Speed|XPHB}. Your wings appear to be made of the same energy as your Breath Weapon. Once you use this trait, you can't use it again until you finish a {@variantrule Long Rest|XPHB}."
              ]
            }
          ],
          "hasFluff": true,
          "hasFluffImages": true,
          "_versions": [
            {
              "_abstract": {
                "name": "Dragonborn ({{color}})",
                "source": "XPHB",
                "_mod": {
                  "entries": [
                    {
                      "mode": "removeArr",
                      "names": "Draconic Ancestry"
                    },
                    {
                      "mode": "replaceArr",
                      "replace": "Breath Weapon",
                      "items": {
                        "type": "entries",
                        "name": "Breath Weapon",
                        "entries": [
                          "When you take the {@action Attack|XPHB} action on your turn, you can replace one of your attacks with an exhalation of magical energy in either a 15-foot {@variantrule Cone [Area of Effect]|XPHB|Cone} or a 30-foot {@variantrule Line [Area of Effect]|XPHB|Line} that is 5 feet wide (choose the shape each time). Each creature in that area must make a Dexterity saving throw ({@dc 8} plus your Constitution modifier and {@variantrule Proficiency|XPHB|Proficiency Bonus}). On a failed save, a creature takes {@damage 1d10} {{damageType}} damage. On a successful save, a creature takes half as much damage. This damage increases by {@damage 1d10} when you reach character levels 5 ({@damage 2d10}), 11 ({@damage 3d10}), and 17 ({@damage 4d10}).",
                          "You can use this Breath Weapon a number of times equal to your {@variantrule Proficiency|XPHB|Proficiency Bonus}, and you regain all expended uses when you finish a {@variantrule Long Rest|XPHB}."
                        ]
                      }
                    },
                    {
                      "mode": "replaceArr",
                      "replace": "Damage Resistance",
                      "items": {
                        "type": "entries",
                        "name": "Damage Resistance",
                        "entries": [
                          "You have {@variantrule Resistance|XPHB} to {{damageType}} damage."
                        ]
                      }
                    }
                  ]
                }
              },
              "_implementations": [
                {
                  "_variables": {
                    "color": "Black",
                    "damageType": "Acid"
                  },
                  "resist": [
                    "acid"
                  ]
                },
                {
                  "_variables": {
                    "color": "Blue",
                    "damageType": "Lightning"
                  },
                  "resist": [
                    "lightning"
                  ]
                },
                {
                  "_variables": {
                    "color": "Brass",
                    "damageType": "Fire"
                  },
                  "resist": [
                    "fire"
                  ]
                },
                {
                  "_variables": {
                    "color": "Bronze",
                    "damageType": "Lightning"
                  },
                  "resist": [
                    "lightning"
                  ]
                },
                {
                  "_variables": {
                    "color": "Copper",
                    "damageType": "Acid"
                  },
                  "resist": [
                    "acid"
                  ]
                },
                {
                  "_variables": {
                    "color": "Gold",
                    "damageType": "Fire"
                  },
                  "resist": [
                    "fire"
                  ]
                },
                {
                  "_variables": {
                    "color": "Green",
                    "damageType": "Poison"
                  },
                  "resist": [
                    "poison"
                  ]
                },
                {
                  "_variables": {
                    "color": "Red",
                    "damageType": "Fire"
                  },
                  "resist": [
                    "fire"
                  ]
                },
                {
                  "_variables": {
                    "color": "Silver",
                    "damageType": "Cold"
                  },
                  "resist": [
                    "cold"
                  ]
                },
                {
                  "_variables": {
                    "color": "White",
                    "damageType": "Cold"
                  },
                  "resist": [
                    "cold"
                  ]
                }
              ]
            }
          ]
        }
      ]
    },
    "backgrounds": {
      "background": [
        {
          "name": "Entertainer",
          "source": "XPHB",
          "page": 180,
          "edition": "one",
          "ability": [
            {
              "choose": {
                "weighted": {
                  "from": [
                    "str",
                    "dex",
                    "cha"
                  ],
                  "weights": [
                    2,
                    1
                  ]
                }
              }
            },
            {
              "choose": {
                "weighted": {
                  "from": [
                    "str",
                    "dex",
                    "cha"
                  ],
                  "weights": [
                    1,
                    1,
                    1
                  ]
                }
              }
            }
          ],
          "feats": [
            {
              "musician|xphb": true
            }
          ],
          "skillProficiencies": [
            {
              "acrobatics": true,
              "performance": true
            }
          ],
          "toolProficiencies": [
            {
              "anyMusicalInstrument": 1
            }
          ],
          "startingEquipment": [
            {
              "A": [
                {
                  "equipmentType": "instrumentMusical"
                },
                {
                  "item": "costume|xphb",
                  "quantity": 2
                },
                {
                  "item": "mirror|xphb"
                },
                {
                  "item": "perfume|xphb"
                },
                {
                  "item": "traveler's clothes|xphb"
                },
                {
                  "value": 1100
                }
              ],
              "B": [
                {
                  "value": 5000
                }
              ]
            }
          ],
          "entries": [
            {
              "type": "list",
              "style": "list-hang-notitle",
              "items": [
                {
                  "type": "item",
                  "name": "Ability Scores:",
                  "entry": "Strength, Dexterity, Charisma"
                },
                {
                  "type": "item",
                  "name": "Feat:",
                  "entry": "{@feat Musician|XPHB}"
                },
                {
                  "type": "item",
                  "name": "Skill Proficiencies:",
                  "entry": "{@skill Acrobatics|XPHB}, {@skill Performance|XPHB}"
                },
                {
                  "type": "item",
                  "name": "Tool Proficiency:",
                  "entry": "Choose one kind of {@item Musical Instrument|XPHB}"
                },
                {
                  "type": "item",
                  "name": "Equipment:",
                  "entry": "Choose A or B: (A) {@item Musical Instrument|XPHB} (same as above), {@item Costume|XPHB|2 Costumes}, {@item Mirror|XPHB}, {@item Perfume|XPHB}, {@item Traveler's Clothes|XPHB}, 11 GP; or (B) 50 GP"
                }
              ]
            }
          ],
          "hasFluff": true,
          "hasFluffImages": true
        },
        {
          "name": "Urban Bounty Hunter",
          "source": "SCAG",
          "page": 153,
          "skillProficiencies": [
            {
              "choose": {
                "from": [
                  "deception",
                  "insight",
                  "persuasion",
                  "stealth"
                ],
                "count": 2
              }
            }
          ],
          "toolProficiencies": [
            {
              "choose": {
                "from": [
                  "gaming set",
                  "musical instrument",
                  "thieves' tools"
                ],
                "count": 2
              }
            }
          ],
          "startingEquipment": [
            {
              "_": [
                {
                  "item": "pouch|phb",
                  "containsValue": 2000
                }
              ]
            }
          ],
          "entries": [
            {
              "type": "list",
              "style": "list-hang-notitle",
              "items": [
                {
                  "type": "item",
                  "name": "Skill Proficiencies:",
                  "entry": "Choose two from among {@skill Deception}, {@skill Insight}, {@skill Persuasion}, and {@skill Stealth}"
                },
                {
                  "type": "item",
                  "name": "Tool Proficiencies:",
                  "entry": "Choose two from among one type of {@filter gaming set|items|source=phb|miscellaneous=mundane|type=gaming set}, one {@filter musical instrument|items|source=phb|miscellaneous=mundane|type=instrument}, and {@item thieves' tools|phb}"
                },
                {
                  "type": "item",
                  "name": "Equipment:",
                  "entry": "A set of clothes appropriate to your duties and a {@item pouch|phb} containing 20 gp"
                }
              ]
            },
            {
              "type": "entries",
              "name": "Feature: Ear to the Ground",
              "entries": [
                "You are in frequent contact with people in the segment of society that your chosen quarries move through. These people might be associated with the criminal underworld, the rough-and-tumble folk of the streets, or members of high society. This connection comes in the form of a contact in any city you visit, a person who provides information about the people and places of the local area."
              ],
              "data": {
                "isFeature": true
              }
            },
            {
              "type": "entries",
              "name": "Suggested Characteristics",
              "entries": [
                "Use the tables for the {@background criminal} background in the Player's Handbook as the basis for your bounty hunter's traits and motivations, modifying the entries when appropriate to suit your identity as a bounty hunter.",
                "For instance, your bond might involve other bounty hunters or the organizations or individuals that employ you. Your ideal could be associated with your determination always to catch your quarry or your desire to maintain your reputation for being dependable."
              ]
            }
          ],
          "hasFluff": true
        }
      ]
    },
    "feats": {
      "feat": [
        {
          "name": "Musician",
          "source": "XPHB",
          "page": 201,
          "category": "O",
          "toolProficiencies": [
            {
              "anyMusicalInstrument": 3
            }
          ],
          "entries": [
            "You gain the following benefits.",
            {
              "type": "entries",
              "name": "Instrument Training",
              "entries": [
                "You gain proficiency with three Musical Instruments of your choice."
              ]
            },
            {
              "type": "entries",
              "name": "Encouraging Song",
              "entries": [
                "As you finish a {@variantrule Short Rest|XPHB|Short} or {@variantrule Long Rest|XPHB}, you can play a song on a {@item Musical Instrument|XPHB} with which you have proficiency and give {@variantrule Heroic Inspiration|XPHB} to allies who hear the song. The number of allies you can affect in this way equals your {@variantrule Proficiency|XPHB|Proficiency Bonus}."
              ]
            }
          ]
        },
        {
          "name": "Skilled",
          "source": "XPHB",
          "page": 201,
          "srd52": true,
          "basicRules2024": true,
          "category": "O",
          "repeatable": true,
          "repeatableHidden": true,
          "skillToolLanguageProficiencies": [
            {
              "choose": [
                {
                  "from": [
                    "anySkill",
                    "anyTool"
                  ],
                  "count": 3
                }
              ]
            }
          ],
          "entries": [
            "You gain proficiency in any combination of three {@table Skill List; Skills|XPHB|skills} or {@filter tools|items|type=tool;artisan's tools;instrument;gaming set} of your choice.",
            {
              "type": "entries",
              "name": "Repeatable",
              "entries": [
                "You can take this feat more than once."
              ]
            }
          ]
        },
        {
          "name": "Alert",
          "source": "XPHB",
          "page": 200,
          "srd52": true,
          "basicRules2024": true,
          "category": "O",
          "entries": [
            "You gain the following benefits.",
            {
              "type": "entries",
              "name": "Initiative Proficiency",
              "entries": [
                "When you roll {@variantrule Initiative|XPHB}, you can add your {@variantrule Proficiency|XPHB|Proficiency Bonus} to the roll."
              ]
            },
            {
              "type": "entries",
              "name": "Initiative Swap",
              "entries": [
                "Immediately after you roll {@variantrule Initiative|XPHB}, you can swap your {@variantrule Initiative|XPHB} with the {@variantrule Initiative|XPHB} of one willing ally in the same combat. You can't make this swap if you or the ally has the {@condition Incapacitated|XPHB} condition."
              ]
            }
          ]
        }
      ]
    },
    "bard": {
      "class": [
        {
          "name": "Bard",
          "source": "XPHB",
          "page": 58,
          "srd52": true,
          "basicRules2024": true,
          "edition": "one",
          "primaryAbility": [
            {
              "cha": true
            }
          ],
          "hd": {
            "number": 1,
            "faces": 8
          },
          "proficiency": [
            "dex",
            "cha"
          ],
          "spellcastingAbility": "cha",
          "casterProgression": "full",
          "preparedSpellsProgression": [
            4,
            5,
            6,
            7,
            9,
            10,
            11,
            12,
            14,
            15,
            16,
            16,
            17,
            17,
            18,
            18,
            19,
            20,
            21,
            22
          ],
          "preparedSpellsChange": "level",
          "cantripProgression": [
            2,
            2,
            2,
            3,
            3,
            3,
            3,
            3,
            3,
            4,
            4,
            4,
            4,
            4,
            4,
            4,
            4,
            4,
            4,
            4
          ],
          "additionalSpells": [
            {
              "expanded": {
                "10": [
                  {
                    "all": "level=1;2;3;4;5|class=Cleric;Druid;Wizard"
                  }
                ],
                "s6": [
                  {
                    "all": "level=6|class=Cleric;Druid;Wizard"
                  }
                ],
                "s7": [
                  {
                    "all": "level=7|class=Cleric;Druid;Wizard"
                  }
                ],
                "s8": [
                  {
                    "all": "level=8|class=Cleric;Druid;Wizard"
                  }
                ],
                "s9": [
                  {
                    "all": "level=9|class=Cleric;Druid;Wizard"
                  }
                ]
              },
              "prepared": {
                "20": [
                  "power word heal|xphb",
                  "power word kill|xphb"
                ]
              }
            }
          ],
          "featProgression": [
            {
              "name": "Epic Boon",
              "category": [
                "EB"
              ],
              "progression": {
                "19": 1
              }
            }
          ],
          "startingProficiencies": {
            "skills": [
              {
                "any": 3
              }
            ],
            "weapons": [
              "simple"
            ],
            "tools": [
              "Choose three {@item Musical Instrument|XPHB|Musical Instruments}"
            ],
            "toolProficiencies": [
              {
                "anyMusicalInstrument": 3
              }
            ],
            "armor": [
              "light"
            ],
            "armorProficiencies": [
              {
                "light": true
              }
            ]
          },
          "startingEquipment": {
            "additionalFromBackground": true,
            "defaultData": [
              {
                "A": [
                  {
                    "item": "leather armor|xphb"
                  },
                  {
                    "item": "dagger|xphb",
                    "quantity": 2
                  },
                  {
                    "equipmentType": "instrumentMusical"
                  },
                  {
                    "item": "entertainer's pack|xphb"
                  },
                  {
                    "value": 1900
                  }
                ],
                "B": [
                  {
                    "value": 9000
                  }
                ]
              }
            ],
            "entries": [
              "{@i Choose A or B:} (A) {@item Leather Armor|XPHB}, 2 {@item Dagger|XPHB}, {@item Musical Instrument|XPHB} of your choice, {@item Entertainer's Pack|XPHB}, 19 GP; or (B) 90 GP"
            ]
          },
          "multiclassing": {
            "proficienciesGained": {
              "skills": [
                {
                  "choose": {
                    "from": [
                      "athletics",
                      "acrobatics",
                      "sleight of hand",
                      "stealth",
                      "arcana",
                      "history",
                      "investigation",
                      "nature",
                      "religion",
                      "animal handling",
                      "insight",
                      "medicine",
                      "perception",
                      "survival",
                      "deception",
                      "intimidation",
                      "performance",
                      "persuasion"
                    ],
                    "count": 1
                  }
                }
              ],
              "tools": [
                "Choose one {@item Musical Instrument|XPHB}"
              ],
              "toolProficiencies": [
                {
                  "anyMusicalInstrument": 1
                }
              ],
              "armor": [
                "light"
              ],
              "armorProficiencies": [
                {
                  "light": true
                }
              ]
            }
          },
          "classTableGroups": [
            {
              "colLabels": [
                "Bardic Die",
                "{@filter Cantrips|spells|level=0|class=bard}",
                "{@filter Prepared Spells|spells|level=!0|class=bard}"
              ],
              "rows": [
                [
                  {
                    "type": "dice",
                    "toRoll": [
                      {
                        "number": 1,
                        "faces": 6
                      }
                    ],
                    "rollable": true
                  },
                  2,
                  4
                ],
                [
                  {
                    "type": "dice",
                    "toRoll": [
                      {
                        "number": 1,
                        "faces": 6
                      }
                    ],
                    "rollable": true
                  },
                  2,
                  5
                ],
                [
                  {
                    "type": "dice",
                    "toRoll": [
                      {
                        "number": 1,
                        "faces": 6
                      }
                    ],
                    "rollable": true
                  },
                  2,
                  6
                ],
                [
                  {
                    "type": "dice",
                    "toRoll": [
                      {
                        "number": 1,
                        "faces": 6
                      }
                    ],
                    "rollable": true
                  },
                  3,
                  7
                ],
                [
                  {
                    "type": "dice",
                    "toRoll": [
                      {
                        "number": 1,
                        "faces": 8
                      }
                    ],
                    "rollable": true
                  },
                  3,
                  9
                ],
                [
                  {
                    "type": "dice",
                    "toRoll": [
                      {
                        "number": 1,
                        "faces": 8
                      }
                    ],
                    "rollable": true
                  },
                  3,
                  10
                ],
                [
                  {
                    "type": "dice",
                    "toRoll": [
                      {
                        "number": 1,
                        "faces": 8
                      }
                    ],
                    "rollable": true
                  },
                  3,
                  11
                ],
                [
                  {
                    "type": "dice",
                    "toRoll": [
                      {
                        "number": 1,
                        "faces": 8
                      }
                    ],
                    "rollable": true
                  },
                  3,
                  12
                ],
                [
                  {
                    "type": "dice",
                    "toRoll": [
                      {
                        "number": 1,
                        "faces": 8
                      }
                    ],
                    "rollable": true
                  },
                  3,
                  14
                ],
                [
                  {
                    "type": "dice",
                    "toRoll": [
                      {
                        "number": 1,
                        "faces": 10
                      }
                    ],
                    "rollable": true
                  },
                  4,
                  15
                ],
                [
                  {
                    "type": "dice",
                    "toRoll": [
                      {
                        "number": 1,
                        "faces": 10
                      }
                    ],
                    "rollable": true
                  },
                  4,
                  16
                ],
                [
                  {
                    "type": "dice",
                    "toRoll": [
                      {
                        "number": 1,
                        "faces": 10
                      }
                    ],
                    "rollable": true
                  },
                  4,
                  16
                ],
                [
                  {
                    "type": "dice",
                    "toRoll": [
                      {
                        "number": 1,
                        "faces": 10
                      }
                    ],
                    "rollable": true
                  },
                  4,
                  17
                ],
                [
                  {
                    "type": "dice",
                    "toRoll": [
                      {
                        "number": 1,
                        "faces": 10
                      }
                    ],
                    "rollable": true
                  },
                  4,
                  17
                ],
                [
                  {
                    "type": "dice",
                    "toRoll": [
                      {
                        "number": 1,
                        "faces": 12
                      }
                    ],
                    "rollable": true
                  },
                  4,
                  18
                ],
                [
                  {
                    "type": "dice",
                    "toRoll": [
                      {
                        "number": 1,
                        "faces": 12
                      }
                    ],
                    "rollable": true
                  },
                  4,
                  18
                ],
                [
                  {
                    "type": "dice",
                    "toRoll": [
                      {
                        "number": 1,
                        "faces": 12
                      }
                    ],
                    "rollable": true
                  },
                  4,
                  19
                ],
                [
                  {
                    "type": "dice",
                    "toRoll": [
                      {
                        "number": 1,
                        "faces": 12
                      }
                    ],
                    "rollable": true
                  },
                  4,
                  20
                ],
                [
                  {
                    "type": "dice",
                    "toRoll": [
                      {
                        "number": 1,
                        "faces": 12
                      }
                    ],
                    "rollable": true
                  },
                  4,
                  21
                ],
                [
                  {
                    "type": "dice",
                    "toRoll": [
                      {
                        "number": 1,
                        "faces": 12
                      }
                    ],
                    "rollable": true
                  },
                  4,
                  22
                ]
              ]
            },
            {
              "title": "Spell Slots per Spell Level",
              "colLabels": [
                "{@filter 1|spells|level=1|class=bard}",
                "{@filter 2|spells|level=2|class=bard}",
                "{@filter 3|spells|level=3|class=bard}",
                "{@filter 4|spells|level=4|class=bard}",
                "{@filter 5|spells|level=5|class=bard}",
                "{@filter 6|spells|level=6|class=bard}",
                "{@filter 7|spells|level=7|class=bard}",
                "{@filter 8|spells|level=8|class=bard}",
                "{@filter 9|spells|level=9|class=bard}"
              ],
              "rowsSpellProgression": [
                [
                  2,
                  0,
                  0,
                  0,
                  0,
                  0,
                  0,
                  0,
                  0
                ],
                [
                  3,
                  0,
                  0,
                  0,
                  0,
                  0,
                  0,
                  0,
                  0
                ],
                [
                  4,
                  2,
                  0,
                  0,
                  0,
                  0,
                  0,
                  0,
                  0
                ],
                [
                  4,
                  3,
                  0,
                  0,
                  0,
                  0,
                  0,
                  0,
                  0
                ],
                [
                  4,
                  3,
                  2,
                  0,
                  0,
                  0,
                  0,
                  0,
                  0
                ],
                [
                  4,
                  3,
                  3,
                  0,
                  0,
                  0,
                  0,
                  0,
                  0
                ],
                [
                  4,
                  3,
                  3,
                  1,
                  0,
                  0,
                  0,
                  0,
                  0
                ],
                [
                  4,
                  3,
                  3,
                  2,
                  0,
                  0,
                  0,
                  0,
                  0
                ],
                [
                  4,
                  3,
                  3,
                  3,
                  1,
                  0,
                  0,
                  0,
                  0
                ],
                [
                  4,
                  3,
                  3,
                  3,
                  2,
                  0,
                  0,
                  0,
                  0
                ],
                [
                  4,
                  3,
                  3,
                  3,
                  2,
                  1,
                  0,
                  0,
                  0
                ],
                [
                  4,
                  3,
                  3,
                  3,
                  2,
                  1,
                  0,
                  0,
                  0
                ],
                [
                  4,
                  3,
                  3,
                  3,
                  2,
                  1,
                  1,
                  0,
                  0
                ],
                [
                  4,
                  3,
                  3,
                  3,
                  2,
                  1,
                  1,
                  0,
                  0
                ],
                [
                  4,
                  3,
                  3,
                  3,
                  2,
                  1,
                  1,
                  1,
                  0
                ],
                [
                  4,
                  3,
                  3,
                  3,
                  2,
                  1,
                  1,
                  1,
                  0
                ],
                [
                  4,
                  3,
                  3,
                  3,
                  2,
                  1,
                  1,
                  1,
                  1
                ],
                [
                  4,
                  3,
                  3,
                  3,
                  3,
                  1,
                  1,
                  1,
                  1
                ],
                [
                  4,
                  3,
                  3,
                  3,
                  3,
                  2,
                  1,
                  1,
                  1
                ],
                [
                  4,
                  3,
                  3,
                  3,
                  3,
                  2,
                  2,
                  1,
                  1
                ]
              ]
            }
          ],
          "classFeatures": [
            "Bardic Inspiration|Bard|XPHB|1",
            "Spellcasting|Bard|XPHB|1",
            "Expertise|Bard|XPHB|2",
            "Jack of All Trades|Bard|XPHB|2",
            {
              "classFeature": "Bard Subclass|Bard|XPHB|3",
              "gainSubclassFeature": true
            },
            "Ability Score Improvement|Bard|XPHB|4",
            "Font of Inspiration|Bard|XPHB|5",
            {
              "classFeature": "Subclass Feature|Bard|XPHB|6",
              "gainSubclassFeature": true
            },
            "Countercharm|Bard|XPHB|7",
            "Ability Score Improvement|Bard|XPHB|8",
            "Expertise|Bard|XPHB|9",
            "Magical Secrets|Bard|XPHB|10",
            "Ability Score Improvement|Bard|XPHB|12",
            {
              "classFeature": "Subclass Feature|Bard|XPHB|14",
              "gainSubclassFeature": true
            },
            "Ability Score Improvement|Bard|XPHB|16",
            "Superior Inspiration|Bard|XPHB|18",
            "Epic Boon|Bard|XPHB|19",
            "Words of Creation|Bard|XPHB|20"
          ],
          "subclassTitle": "Bard Subclass",
          "hasFluff": true,
          "hasFluffImages": true
        }
      ],
      "subclass": [
        {
          "name": "College of Lore",
          "shortName": "Lore",
          "source": "XPHB",
          "className": "Bard",
          "classSource": "XPHB",
          "page": 66,
          "srd52": true,
          "basicRules2024": true,
          "edition": "one",
          "additionalSpells": [
            {
              "prepared": {
                "6": [
                  {
                    "choose": "level=0;1;2;3|class=Cleric;Druid;Wizard"
                  },
                  {
                    "choose": "level=0;1;2;3|class=Cleric;Druid;Wizard"
                  }
                ]
              }
            }
          ],
          "subclassFeatures": [
            "College of Lore|Bard|XPHB|Lore|XPHB|3",
            "Magical Discoveries|Bard|XPHB|Lore|XPHB|6",
            "Peerless Skill|Bard|XPHB|Lore|XPHB|14"
          ],
          "hasFluffImages": true
        }
      ],
      "classFeature": [
        {
          "name": "Bardic Inspiration",
          "source": "XPHB",
          "page": 59,
          "srd52": true,
          "basicRules2024": true,
          "className": "Bard",
          "classSource": "XPHB",
          "level": 1,
          "entries": [
            "You can supernaturally inspire others through words, music, or dance. This inspiration is represented by your Bardic Inspiration die, which is a {@dice d6}.",
            {
              "type": "entries",
              "entries": [
                {
                  "type": "entries",
                  "name": "Using Bardic Inspiration",
                  "entries": [
                    "As a {@variantrule Bonus Action|XPHB}, you can inspire another creature within 60 feet of yourself who can see or hear you. That creature gains one of your Bardic Inspiration dice. A creature can have only one Bardic Inspiration die at a time.",
                    "Once within the next hour when the creature fails a {@variantrule D20 Test|XPHB}, the creature can roll the Bardic Inspiration die and add the number rolled to the {@dice d20}, potentially turning the failure into a success. A Bardic Inspiration die is expended when it's rolled."
                  ]
                },
                {
                  "type": "entries",
                  "name": "Number of Uses",
                  "entries": [
                    "You can confer a Bardic Inspiration die a number of times equal to your Charisma modifier (minimum of once), and you regain all expended uses when you finish a {@variantrule Long Rest|XPHB}."
                  ]
                },
                {
                  "type": "entries",
                  "name": "At Higher Levels",
                  "entries": [
                    "Your Bardic Inspiration die changes when you reach certain Bard levels, as shown in the Bardic Die column of the Bard Features table. The die becomes a {@dice d8} at level 5, a {@dice d10} at level 10, and a {@dice d12} at level 15."
                  ]
                }
              ]
            }
          ]
        },
        {
          "name": "Spellcasting",
          "source": "XPHB",
          "page": 59,
          "srd52": true,
          "basicRules2024": true,
          "className": "Bard",
          "classSource": "XPHB",
          "level": 1,
          "entries": [
            "You have learned to cast spells through your bardic arts. See {@book chapter 7|XPHB|7} for the rules on spellcasting. The information below details how you use those rules with Bard spells, which appear in the {@filter Bard spell list|spells|class=Bard} later in the class's description.",
            {
              "type": "entries",
              "entries": [
                {
                  "type": "entries",
                  "name": "Cantrips",
                  "entries": [
                    "You know two cantrips of your choice from the {@filter Bard spell list|spells|class=Bard}. {@spell Dancing Lights|XPHB} and {@spell Vicious Mockery|XPHB} are recommended.",
                    "Whenever you gain a Bard level, you can replace one of your cantrips with another cantrip of your choice from the {@filter Bard spell list|spells|class=Bard}.",
                    "When you reach Bard levels 4 and 10, you learn another cantrip of your choice from the {@filter Bard spell list|spells|class=Bard}, as shown in the Cantrips column of the Bard Features table."
                  ]
                },
                {
                  "type": "entries",
                  "name": "Spell Slots",
                  "entries": [
                    "The Bard Features table shows how many spell slots you have to cast your level 1+ spells. You regain all expended slots when you finish a {@variantrule Long Rest|XPHB}."
                  ]
                },
                {
                  "type": "entries",
                  "name": "Prepared Spells of Level 1+",
                  "entries": [
                    "You prepare the list of level 1+ spells that are available for you to cast with this feature. To start, choose four level 1 spells from the {@filter Bard spell list|spells|class=Bard}. {@spell Charm Person|XPHB}, {@spell Color Spray|XPHB}, {@spell Dissonant Whispers|XPHB}, and {@spell Healing Word|XPHB} are recommended.",
                    "The number of spells on your list increases as you gain Bard levels, as shown in the Prepared Spells column of the Bard Features table. Whenever that number increases, choose additional spells from the {@filter Bard spell list|spells|class=Bard} until the number of spells on your list matches the number on the table. The chosen spells must be of a level for which you have spell slots. For example, if you're a level 3 Bard, your list of prepared spells can include six spells of levels 1 and 2 in any combination.",
                    "If another Bard feature gives you spells that you always have prepared, those spells don't count against the number of spells you can prepare with this feature, but those spells otherwise count as Bard spells for you."
                  ]
                },
                {
                  "type": "entries",
                  "name": "Changing Your Prepared Spells",
                  "entries": [
                    "Whenever you gain a Bard level, you can replace one spell on your list with another Bard spell for which you have spell slots."
                  ]
                },
                {
                  "type": "entries",
                  "name": "Spellcasting Ability",
                  "entries": [
                    "Charisma is your spellcasting ability for your Bard spells."
                  ]
                },
                {
                  "type": "entries",
                  "name": "Spellcasting Focus",
                  "entries": [
                    "You can use a {@item Musical Instrument|XPHB} as a {@variantrule Spellcasting Focus|XPHB} for your Bard spells."
                  ]
                }
              ]
            }
          ]
        },
        {
          "name": "Expertise",
          "source": "XPHB",
          "page": 60,
          "srd52": true,
          "basicRules2024": true,
          "className": "Bard",
          "classSource": "XPHB",
          "level": 2,
          "entries": [
            "You gain {@variantrule Expertise|XPHB} in two of your skill proficiencies of your choice. {@skill Performance|XPHB} and {@skill Persuasion|XPHB} are recommended if you have proficiency in them.",
            "At Bard level 9, you gain {@variantrule Expertise|XPHB} in two more of your skill proficiencies of your choice."
          ]
        },
        {
          "name": "Jack of All Trades",
          "source": "XPHB",
          "page": 60,
          "srd52": true,
          "basicRules2024": true,
          "className": "Bard",
          "classSource": "XPHB",
          "level": 2,
          "entries": [
            "You can add half your {@variantrule Proficiency|XPHB|Proficiency Bonus} (round down) to any ability check you make that uses a skill proficiency you lack and that doesn't otherwise use your {@variantrule Proficiency|XPHB|Proficiency Bonus}.",
            "For example, if you make a Strength ({@skill Athletics|XPHB}) check and lack {@skill Athletics|XPHB} proficiency, you can add half your {@variantrule Proficiency|XPHB|Proficiency Bonus} to the check.",
            {
              "type": "inset",
              "name": "A Bard's Repertoire",
              "entries": [
                "Does your Bard beat a {@item drum|XPHB} while chanting the deeds of ancient heroes? Strum a {@item lute|XPHB} while crooning romantic tunes? Perform arias of stirring power? Recite dramatic monologues from classic tragedies? Use the rhythm of a folk dance to coordinate the movement of allies in battle? Compose naughty limericks?",
                "When you play a Bard, consider the style of artistic performance you favor, the moods you might invoke, and the themes that inspire your own creations. Are your poems inspired by moments of natural beauty, or are they brooding reflections on loss? Do you prefer lofty hymns or rowdy tavern songs? Are you drawn to laments for the fallen or celebrations of joy? Do you dance merry jigs or perform elaborate interpretive choreography? Do you focus on one style of performance or strive to master them all?"
              ]
            }
          ]
        },
        {
          "name": "Bard Subclass",
          "source": "XPHB",
          "page": 60,
          "srd52": true,
          "basicRules2024": true,
          "className": "Bard",
          "classSource": "XPHB",
          "level": 3,
          "entries": [
            "You gain a Bard subclass of your choice. A subclass is a specialization that grants you features at certain Bard levels. For the rest of your career, you gain each of your subclass's features that are of your Bard level or lower."
          ]
        }
      ],
      "subclassFeature": [
        {
          "name": "College of Lore",
          "source": "XPHB",
          "page": 66,
          "srd52": true,
          "basicRules2024": true,
          "className": "Bard",
          "classSource": "XPHB",
          "subclassShortName": "Lore",
          "subclassSource": "XPHB",
          "level": 3,
          "entries": [
            "{@i Plumb the Depths of Magical Knowledge}",
            "Bards of the College of Lore collect spells and secrets from diverse sources, such as scholarly tomes, mystical rites, and peasant tales. The college's members gather in libraries and universities to share their lore with one another. They also meet at festivals or affairs of state, where they can expose corruption, unravel lies, and poke fun at self-important figures of authority.",
            {
              "type": "refSubclassFeature",
              "subclassFeature": "Bonus Proficiencies|Bard|XPHB|Lore|XPHB|3"
            },
            {
              "type": "refSubclassFeature",
              "subclassFeature": "Cutting Words|Bard|XPHB|Lore|XPHB|3"
            }
          ]
        },
        {
          "name": "Bonus Proficiencies",
          "source": "XPHB",
          "page": 66,
          "srd52": true,
          "basicRules2024": true,
          "className": "Bard",
          "classSource": "XPHB",
          "subclassShortName": "Lore",
          "subclassSource": "XPHB",
          "level": 3,
          "header": 2,
          "entries": [
            "You gain proficiency with three skills of your choice."
          ]
        },
        {
          "name": "Cutting Words",
          "source": "XPHB",
          "page": 66,
          "srd52": true,
          "basicRules2024": true,
          "className": "Bard",
          "classSource": "XPHB",
          "subclassShortName": "Lore",
          "subclassSource": "XPHB",
          "level": 3,
          "header": 2,
          "entries": [
            "You learn to use your wit to supernaturally distract, confuse, and otherwise sap the confidence and competence of others. When a creature that you can see within 60 feet of yourself makes a damage roll or succeeds on an ability check or attack roll, you can take a {@variantrule Reaction|XPHB} to expend one use of your Bardic Inspiration; roll your Bardic Inspiration die, and subtract the number rolled from the creature's roll, reducing the damage or potentially turning the success into a failure."
          ]
        }
      ]
    },
    "monk": {
      "class": [
        {
          "name": "Monk",
          "source": "XPHB",
          "page": 100,
          "srd52": true,
          "basicRules2024": true,
          "edition": "one",
          "primaryAbility": [
            {
              "dex": true,
              "wis": true
            }
          ],
          "hd": {
            "number": 1,
            "faces": 8
          },
          "proficiency": [
            "str",
            "dex"
          ],
          "featProgression": [
            {
              "name": "Epic Boon",
              "category": [
                "EB"
              ],
              "progression": {
                "19": 1
              }
            }
          ],
          "startingProficiencies": {
            "skills": [
              {
                "choose": {
                  "from": [
                    "acrobatics",
                    "athletics",
                    "history",
                    "insight",
                    "religion",
                    "stealth"
                  ],
                  "count": 2
                }
              }
            ],
            "weapons": [
              "simple",
              "Martial weapons that have the {@filter Light|items|type=martial weapon|property=light} property"
            ],
            "weaponProficiencies": [
              {
                "simple": true,
                "all": {
                  "fromFilter": "type=martial weapon|property=light"
                }
              }
            ],
            "tools": [
              "Choose one type of {@item Artisan's Tools|XPHB} or {@item Musical Instrument|XPHB}"
            ],
            "toolProficiencies": [
              {
                "anyArtisansTool": 1
              },
              {
                "anyMusicalInstrument": 1
              }
            ]
          },
          "startingEquipment": {
            "additionalFromBackground": true,
            "defaultData": [
              {
                "A": [
                  {
                    "item": "spear|xphb"
                  },
                  {
                    "item": "dagger|xphb",
                    "quantity": 5
                  },
                  {
                    "equipmentTypes": [
                      "instrumentMusical",
                      "toolArtisan"
                    ]
                  },
                  {
                    "item": "explorer's pack|xphb"
                  },
                  {
                    "value": 1100
                  }
                ],
                "B": [
                  {
                    "value": 5000
                  }
                ]
              }
            ],
            "entries": [
              "{@i Choose A or B:} (A) {@item Spear|XPHB}, 5 {@item Dagger|XPHB|Daggers}, {@item Artisan's Tools|XPHB} or {@item Musical Instrument|XPHB} chosen for the tool proficiency above, {@item Explorer's Pack|XPHB}, and 11 GP; or (B) 50 GP"
            ]
          },
          "multiclassing": {},
          "classTableGroups": [
            {
              "colLabels": [
                "Martial Arts",
                "Focus Points",
                "Unarmored Movement"
              ],
              "rows": [
                [
                  {
                    "type": "dice",
                    "toRoll": [
                      {
                        "number": 1,
                        "faces": 6
                      }
                    ],
                    "rollable": true
                  },
                  0,
                  {
                    "type": "bonusSpeed",
                    "value": 0
                  }
                ],
                [
                  {
                    "type": "dice",
                    "toRoll": [
                      {
                        "number": 1,
                        "faces": 6
                      }
                    ],
                    "rollable": true
                  },
                  2,
                  {
                    "type": "bonusSpeed",
                    "value": 10
                  }
                ],
                [
                  {
                    "type": "dice",
                    "toRoll": [
                      {
                        "number": 1,
                        "faces": 6
                      }
                    ],
                    "rollable": true
                  },
                  3,
                  {
                    "type": "bonusSpeed",
                    "value": 10
                  }
                ],
                [
                  {
                    "type": "dice",
                    "toRoll": [
                      {
                        "number": 1,
                        "faces": 6
                      }
                    ],
                    "rollable": true
                  },
                  4,
                  {
                    "type": "bonusSpeed",
                    "value": 10
                  }
                ],
                [
                  {
                    "type": "dice",
                    "toRoll": [
                      {
                        "number": 1,
                        "faces": 8
                      }
                    ],
                    "rollable": true
                  },
                  5,
                  {
                    "type": "bonusSpeed",
                    "value": 10
                  }
                ],
                [
                  {
                    "type": "dice",
                    "toRoll": [
                      {
                        "number": 1,
                        "faces": 8
                      }
                    ],
                    "rollable": true
                  },
                  6,
                  {
                    "type": "bonusSpeed",
                    "value": 15
                  }
                ],
                [
                  {
                    "type": "dice",
                    "toRoll": [
                      {
                        "number": 1,
                        "faces": 8
                      }
                    ],
                    "rollable": true
                  },
                  7,
                  {
                    "type": "bonusSpeed",
                    "value": 15
                  }
                ],
                [
                  {
                    "type": "dice",
                    "toRoll": [
                      {
                        "number": 1,
                        "faces": 8
                      }
                    ],
                    "rollable": true
                  },
                  8,
                  {
                    "type": "bonusSpeed",
                    "value": 15
                  }
                ],
                [
                  {
                    "type": "dice",
                    "toRoll": [
                      {
                        "number": 1,
                        "faces": 8
                      }
                    ],
                    "rollable": true
                  },
                  9,
                  {
                    "type": "bonusSpeed",
                    "value": 15
                  }
                ],
                [
                  {
                    "type": "dice",
                    "toRoll": [
                      {
                        "number": 1,
                        "faces": 8
                      }
                    ],
                    "rollable": true
                  },
                  10,
                  {
                    "type": "bonusSpeed",
                    "value": 20
                  }
                ],
                [
                  {
                    "type": "dice",
                    "toRoll": [
                      {
                        "number": 1,
                        "faces": 10
                      }
                    ],
                    "rollable": true
                  },
                  11,
                  {
                    "type": "bonusSpeed",
                    "value": 20
                  }
                ],
                [
                  {
                    "type": "dice",
                    "toRoll": [
                      {
                        "number": 1,
                        "faces": 10
                      }
                    ],
                    "rollable": true
                  },
                  12,
                  {
                    "type": "bonusSpeed",
                    "value": 20
                  }
                ],
                [
                  {
                    "type": "dice",
                    "toRoll": [
                      {
                        "number": 1,
                        "faces": 10
                      }
                    ],
                    "rollable": true
                  },
                  13,
                  {
                    "type": "bonusSpeed",
                    "value": 20
                  }
                ],
                [
                  {
                    "type": "dice",
                    "toRoll": [
                      {
                        "number": 1,
                        "faces": 10
                      }
                    ],
                    "rollable": true
                  },
                  14,
                  {
                    "type": "bonusSpeed",
                    "value": 25
                  }
                ],
                [
                  {
                    "type": "dice",
                    "toRoll": [
                      {
                        "number": 1,
                        "faces": 10
                      }
                    ],
                    "rollable": true
                  },
                  15,
                  {
                    "type": "bonusSpeed",
                    "value": 25
                  }
                ],
                [
                  {
                    "type": "dice",
                    "toRoll": [
                      {
                        "number": 1,
                        "faces": 10
                      }
                    ],
                    "rollable": true
                  },
                  16,
                  {
                    "type": "bonusSpeed",
                    "value": 25
                  }
                ],
                [
                  {
                    "type": "dice",
                    "toRoll": [
                      {
                        "number": 1,
                        "faces": 12
                      }
                    ],
                    "rollable": true
                  },
                  17,
                  {
                    "type": "bonusSpeed",
                    "value": 25
                  }
                ],
                [
                  {
                    "type": "dice",
                    "toRoll": [
                      {
                        "number": 1,
                        "faces": 12
                      }
                    ],
                    "rollable": true
                  },
                  18,
                  {
                    "type": "bonusSpeed",
                    "value": 30
                  }
                ],
                [
                  {
                    "type": "dice",
                    "toRoll": [
                      {
                        "number": 1,
                        "faces": 12
                      }
                    ],
                    "rollable": true
                  },
                  19,
                  {
                    "type": "bonusSpeed",
                    "value": 30
                  }
                ],
                [
                  {
                    "type": "dice",
                    "toRoll": [
                      {
                        "number": 1,
                        "faces": 12
                      }
                    ],
                    "rollable": true
                  },
                  20,
                  {
                    "type": "bonusSpeed",
                    "value": 30
                  }
                ]
              ]
            }
          ],
          "classFeatures": [
            "Martial Arts|Monk|XPHB|1",
            "Unarmored Defense|Monk|XPHB|1",
            "Monk's Focus|Monk|XPHB|2",
            "Unarmored Movement|Monk|XPHB|2",
            "Uncanny Metabolism|Monk|XPHB|2",
            "Deflect Attacks|Monk|XPHB|3",
            {
              "classFeature": "Monk Subclass|Monk|XPHB|3",
              "gainSubclassFeature": true
            },
            "Ability Score Improvement|Monk|XPHB|4",
            "Slow Fall|Monk|XPHB|4",
            "Extra Attack|Monk|XPHB|5",
            "Stunning Strike|Monk|XPHB|5",
            "Empowered Strikes|Monk|XPHB|6",
            {
              "classFeature": "Subclass Feature|Monk|XPHB|6",
              "gainSubclassFeature": true
            },
            "Evasion|Monk|XPHB|7",
            "Ability Score Improvement|Monk|XPHB|8",
            "Acrobatic Movement|Monk|XPHB|9",
            "Heightened Focus|Monk|XPHB|10",
            "Self-Restoration|Monk|XPHB|10",
            {
              "classFeature": "Subclass Feature|Monk|XPHB|11",
              "gainSubclassFeature": true
            },
            "Ability Score Improvement|Monk|XPHB|12",
            "Deflect Energy|Monk|XPHB|13",
            "Disciplined Survivor|Monk|XPHB|14",
            "Perfect Focus|Monk|XPHB|15",
            "Ability Score Improvement|Monk|XPHB|16",
            {
              "classFeature": "Subclass Feature|Monk|XPHB|17",
              "gainSubclassFeature": true
            },
            "Superior Defense|Monk|XPHB|18",
            "Epic Boon|Monk|XPHB|19",
            "Body and Mind|Monk|XPHB|20"
          ],
          "subclassTitle": "Monk Subclass",
          "hasFluff": true,
          "hasFluffImages": true
        }
      ],
      "subclass": [],
      "classFeature": [
        {
          "name": "Bonus Unarmed Strike",
          "source": "XPHB",
          "page": 101,
          "srd52": true,
          "basicRules2024": true,
          "className": "Monk",
          "classSource": "XPHB",
          "level": 1,
          "header": 2,
          "entries": [
            "You can make an {@variantrule Unarmed Strike|XPHB} as a {@variantrule Bonus Action|XPHB}."
          ]
        },
        {
          "name": "Dexterous Attacks",
          "source": "XPHB",
          "page": 101,
          "srd52": true,
          "basicRules2024": true,
          "className": "Monk",
          "classSource": "XPHB",
          "level": 1,
          "header": 2,
          "entries": [
            "You can use your Dexterity modifier instead of your Strength modifier for the attack and damage rolls of your Unarmed Strikes and Monk weapons. In addition, when you use the Grapple or Shove option of your {@variantrule Unarmed Strike|XPHB}, you can use your Dexterity modifier instead of your Strength modifier to determine the save DC."
          ]
        },
        {
          "name": "Martial Arts",
          "source": "XPHB",
          "page": 101,
          "srd52": true,
          "basicRules2024": true,
          "className": "Monk",
          "classSource": "XPHB",
          "level": 1,
          "entries": [
            "Your practice of martial arts gives you mastery of combat styles that use your {@variantrule Unarmed Strike|XPHB} and Monk weapons, which are the following:",
            {
              "type": "list",
              "items": [
                "{@filter Simple Melee Weapons|items|type=simple weapon;melee weapon=sand}",
                "{@filter Martial Melee Weapons that have the Light property|items|type=martial weapon;melee weapon=sand|property=light}"
              ]
            },
            "You gain the following benefits while you are unarmed or wielding only Monk weapons and you aren't wearing armor or wielding a {@item Shield|XPHB}.",
            {
              "type": "entries",
              "entries": [
                {
                  "type": "refClassFeature",
                  "classFeature": "Bonus Unarmed Strike|Monk|XPHB|1"
                },
                {
                  "type": "refClassFeature",
                  "classFeature": "Martial Arts Die|Monk|XPHB|1"
                },
                {
                  "type": "refClassFeature",
                  "classFeature": "Dexterous Attacks|Monk|XPHB|1"
                }
              ]
            }
          ]
        },
        {
          "name": "Martial Arts Die",
          "source": "XPHB",
          "page": 101,
          "srd52": true,
          "basicRules2024": true,
          "className": "Monk",
          "classSource": "XPHB",
          "level": 1,
          "header": 2,
          "entries": [
            "You can roll {@damage 1d6} in place of the normal damage of your {@variantrule Unarmed Strike|XPHB} or Monk weapons. This die changes as you gain Monk levels, as shown in the Martial Arts column of the Monk Features table."
          ]
        },
        {
          "name": "Unarmored Defense",
          "source": "XPHB",
          "page": 101,
          "srd52": true,
          "basicRules2024": true,
          "className": "Monk",
          "classSource": "XPHB",
          "level": 1,
          "entries": [
            "While you aren't wearing armor or wielding a {@item Shield|XPHB}, your base {@variantrule Armor Class|XPHB} equals 10 plus your Dexterity and Wisdom modifiers."
          ]
        },
        {
          "name": "Flurry of Blows",
          "source": "XPHB",
          "page": 101,
          "srd52": true,
          "basicRules2024": true,
          "className": "Monk",
          "classSource": "XPHB",
          "level": 2,
          "header": 2,
          "consumes": {
            "name": "Focus Point"
          },
          "entries": [
            "You can expend 1 Focus Point to make two Unarmed Strikes as a {@variantrule Bonus Action|XPHB}."
          ]
        },
        {
          "name": "Monk's Focus",
          "source": "XPHB",
          "page": 101,
          "srd52": true,
          "basicRules2024": true,
          "className": "Monk",
          "classSource": "XPHB",
          "level": 2,
          "entries": [
            "Your focus and martial training allow you to harness a well of extraordinary energy within yourself. This energy is represented by Focus Points. Your Monk level determines the number of points you have, as shown in the Focus Points column of the Monk Features table.",
            "You can expend these points to enhance or fuel certain Monk features. You start knowing three such features: Flurry of Blows, Patient Defense, and Step of the Wind, each of which is detailed below.",
            "When you expend a Focus Point, it is unavailable until you finish a {@variantrule Short Rest|XPHB|Short} or {@variantrule Long Rest|XPHB}, at the end of which you regain all your expended points.",
            "Some features that use Focus Points require your target to make a saving throw. The save DC equals 8 plus your Wisdom modifier and {@variantrule Proficiency|XPHB|Proficiency Bonus}.",
            {
              "type": "entries",
              "entries": [
                {
                  "type": "refClassFeature",
                  "classFeature": "Flurry of Blows|Monk|XPHB|2"
                },
                {
                  "type": "refClassFeature",
                  "classFeature": "Patient Defense|Monk|XPHB|2"
                },
                {
                  "type": "refClassFeature",
                  "classFeature": "Step of the Wind|Monk|XPHB|2"
                }
              ]
            }
          ]
        },
        {
          "name": "Patient Defense",
          "source": "XPHB",
          "page": 101,
          "srd52": true,
          "basicRules2024": true,
          "className": "Monk",
          "classSource": "XPHB",
          "level": 2,
          "header": 2,
          "consumes": {
            "name": "Focus Point"
          },
          "entries": [
            "You can take the {@action Disengage|XPHB} action as a {@variantrule Bonus Action|XPHB}. Alternatively, you can expend 1 Focus Point to take both the {@action Disengage|XPHB} and the {@action Dodge|XPHB} actions as a {@variantrule Bonus Action|XPHB}."
          ]
        },
        {
          "name": "Step of the Wind",
          "source": "XPHB",
          "page": 101,
          "srd52": true,
          "basicRules2024": true,
          "className": "Monk",
          "classSource": "XPHB",
          "level": 2,
          "header": 2,
          "consumes": {
            "name": "Focus Point"
          },
          "entries": [
            "You can take the {@action Dash|XPHB} action as a {@variantrule Bonus Action|XPHB}. Alternatively, you can expend 1 Focus Point to take both the {@action Disengage|XPHB} and {@action Dash|XPHB} actions as a {@variantrule Bonus Action|XPHB}, and your jump distance is doubled for the turn."
          ]
        },
        {
          "name": "Unarmored Movement",
          "source": "XPHB",
          "page": 102,
          "srd52": true,
          "basicRules2024": true,
          "className": "Monk",
          "classSource": "XPHB",
          "level": 2,
          "entries": [
            "Your speed increases by 10 feet while you aren't wearing armor or wielding a {@item Shield|XPHB}. This bonus increases when you reach certain Monk levels, as shown on the Monk Features table."
          ]
        },
        {
          "name": "Uncanny Metabolism",
          "source": "XPHB",
          "page": 102,
          "srd52": true,
          "basicRules2024": true,
          "className": "Monk",
          "classSource": "XPHB",
          "level": 2,
          "entries": [
            "When you roll {@variantrule Initiative|XPHB}, you can regain all expended Focus Points. When you do so, roll your Martial Arts die, and regain a number of {@variantrule Hit Points|XPHB} equal to your Monk level plus the number rolled.",
            "Once you use this feature, you can't use it again until you finish a {@variantrule Long Rest|XPHB}."
          ]
        },
        {
          "name": "Deflect Attacks",
          "source": "XPHB",
          "page": 102,
          "srd52": true,
          "basicRules2024": true,
          "className": "Monk",
          "classSource": "XPHB",
          "level": 3,
          "consumes": {
            "name": "Focus Point"
          },
          "entries": [
            "When an attack roll hits you and its damage includes Bludgeoning, Piercing, or Slashing damage, you can take a {@variantrule Reaction|XPHB} to reduce the attack's total damage against you. The reduction equals {@dice 1d10} plus your Dexterity modifier and Monk level.",
            "If you reduce the damage to 0, you can expend 1 Focus Point to redirect some of the attack's force. If you do so, choose a creature you can see within 5 feet of yourself if the attack was a melee attack or a creature you can see within 60 feet of yourself that isn't behind {@variantrule Cover|XPHB|Total Cover} if the attack was a ranged attack. That creature must succeed on a Dexterity saving throw or take damage equal to two rolls of your Martial Arts die plus your Dexterity modifier. The damage is the same type dealt by the attack."
          ]
        },
        {
          "name": "Monk Subclass",
          "source": "XPHB",
          "page": 103,
          "srd52": true,
          "basicRules2024": true,
          "className": "Monk",
          "classSource": "XPHB",
          "level": 3,
          "entries": [
            "You gain a Monk subclass of your choice. A subclass is a specialization that grants you features at certain Monk levels. For the rest of your career, you gain each of your subclass's features that are of your Monk level or lower."
          ]
        }
      ],
      "subclassFeature": []
    }
  };
  const { bard, monk, ...sources } = fixtures;
  return { ...sources, optionalFeatures: { optionalfeature: [] }, classFiles: [{ file: "class/class-bard.json", data: bard }, { file: "class/class-monk.json", data: monk }] };
}

// Verbatim PHB Halfling and SCAG Ghostwise from the same 5etools-src mirror revision
// (01b77a4f43acd1de2822250d1046f1a4d83334ec) for cross-source lineage import checks (P8-speed R3).
export function pcBuilderGhostwiseInputs() {
  return {
    classFiles: [],
    backgrounds: { background: [] },
    feats: { feat: [] },
    optionalFeatures: { optionalfeature: [] },
    races: {
      race: [
        {
          "name": "Halfling",
          "source": "PHB",
          "page": 26,
          "srd": true,
          "basicRules": true,
          "reprintedAs": [
            "Halfling|XPHB"
          ],
          "size": [
            "S"
          ],
          "speed": 25,
          "ability": [
            {
              "dex": 2
            }
          ],
          "heightAndWeight": {
            "baseHeight": 31,
            "heightMod": "2d4",
            "baseWeight": 35
          },
          "age": {
            "mature": 20,
            "max": 250
          },
          "languageProficiencies": [
            {
              "common": true,
              "halfling": true
            }
          ],
          "soundClip": {
            "type": "internal",
            "path": "races/halfling.opus"
          },
          "entries": [
            {
              "type": "entries",
              "name": "Age",
              "entries": [
                "A halfling reaches adulthood at the age of 20 and generally lives into the middle of his or her second century."
              ]
            },
            {
              "type": "entries",
              "name": "Size",
              "entries": [
                "Halflings average about 3 feet tall and weigh about 40 pounds. Your size is Small."
              ]
            },
            {
              "type": "entries",
              "name": "Lucky",
              "entries": [
                "When you roll a 1 on an attack roll, ability check, or saving throw, you can reroll the die and must use the new roll."
              ]
            },
            {
              "type": "entries",
              "name": "Brave",
              "entries": [
                "You have advantage on saving throws against being {@condition frightened}."
              ]
            },
            {
              "type": "entries",
              "name": "Halfling Nimbleness",
              "entries": [
                "You can move through the space of any creature that is of a size larger than yours."
              ]
            },
            {
              "type": "entries",
              "name": "Languages",
              "entries": [
                "You can speak, read, and write Common and Halfling. The Halfling language isn't secret, but halflings are loath to share it with others. They write very little, so they don't have a rich body of literature. Their oral tradition, however, is very strong. Almost all halflings speak Common to converse with the people in whose lands they dwell or through which they are traveling."
              ]
            }
          ],
          "hasFluff": true,
          "hasFluffImages": true
        }
      ],
      subrace: [
        {
          "name": "Ghostwise",
          "source": "SCAG",
          "raceName": "Halfling",
          "raceSource": "PHB",
          "page": 110,
          "ability": [
            {
              "wis": 1
            }
          ],
          "entries": [
            {
              "type": "entries",
              "name": "Silent Speech",
              "entries": [
                "You can speak telepathically to any creature within 30 feet of you. The creature understands you only if the two of you share a language. You can speak telepathically in this way to one creature at a time."
              ]
            }
          ],
          "hasFluff": true,
          "hasFluffImages": true
        }
      ]
    }
  };
}
