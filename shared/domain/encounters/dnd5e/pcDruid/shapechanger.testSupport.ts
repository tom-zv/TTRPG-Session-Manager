import type { PcFeature, PcSheet } from "shared/DTO/pcSheets/types.js";
import { projectPcSheet } from "../pcSheet.js";
import { counter, druidFixture } from "./fixture.testSupport.js";
import { EFA_SHIFTER_MARK, FLUID_FORMS_MARK } from "./shapechanger.js";

export function acquired(own: PcSheet, wizard = false) {
  const { build, entity, context } = own;
  const source = { name: "Boon of Fluid Forms", book: "FRHoF", catalogId: 39, applied: [FLUID_FORMS_MARK] };
  const feature: PcFeature = { name: source.name, source, id: "fluid" as PcFeature["id"], category: "feat", choices: [], paragraphs: [] };
  const entry = build.classes[0];
  return projectPcSheet({
    entity, context, play: own.play, build: {
      ...build,
      classes: wizard ? [{ ...entry, origin: { name: "Wizard", book: "XPHB", choices: [] }, subclass: undefined }] : build.classes,
      features: [...build.features, feature],
      pools: [...wizard ? [] : build.pools, {
        id: counter("fluid"), source, label: "Shapechanger", resourceKey: "shapechanger", capacity: 1, recovery: [{ on: "long", kind: "all" }],
      }],
    },
  });
}

export function shifter(lineage = "Beasthide", book = "EFA") {
  const base = acquired(druidFixture(19, "moon"));
  const species = { name: "Shifter", catalogId: 98, book, choices: [] };
  const name = `Shifter – ${lineage}`;
  const source = { name, book, catalogId: 99, applied: [EFA_SHIFTER_MARK] };
  const feature: PcFeature = { name, source, id: "lineage" as PcFeature["id"], category: "species", choices: [], paragraphs: [],
    from: { ref: "species", choice: "lineage" } };
  return projectPcSheet({ ...base, inventory: [], build: {
    ...base.build, species, features: [...base.build.features, feature],
    pools: [...base.build.pools, { id: counter("shift"), source: species, label: "Shifting", resourceKey: "shifting", capacity: 6,
      recovery: [{ on: "long", kind: "all" }] }],
  } });
}
