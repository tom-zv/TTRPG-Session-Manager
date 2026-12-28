import { randomUUID } from "node:crypto";
import type { PoolConnection } from "mysql2/promise";
import type { PaladinChoice } from "shared/DTO/pcSheets/paladin.js";
import type { PcSheet, PcSheetCommand, PcSpellId } from "shared/DTO/pcSheets/types.js";
import { pcCastingOptionId } from "shared/domain/encounters/dnd5e/pcAcquire/casting.js";
import { pcMasteryOwnerIds } from "shared/domain/encounters/dnd5e/pcMastery.js";
import type { PaladinCatalog } from "shared/domain/encounters/dnd5e/pcPaladin/choices.js";
import { cantripList, paladinOf } from "shared/domain/encounters/dnd5e/pcPaladin/traits.js";
import { pcSpellListOwners } from "shared/domain/encounters/dnd5e/pcSpellLists.js";
import { applyPcSheetCommand } from "shared/domain/encounters/dnd5e/pcResources.js";
import { projectPcSheet } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { dnd5eEntityDbToDomain } from "src/api/compendium/entities/dnd5e/dnd5eEntityTransformer.js";
import { attachItemRules } from "src/api/compendium/entities/dnd5e/dnd5eInventoryModel.js";
import { fetchListOptionIds, fetchSpellById } from "src/api/compendium/spells/spellModel.js";
import { expandedSpellIds } from "src/api/compendium/spells/spellService.js";
import { inventoryViewer, type LockedSheet, type PcSheetViewer } from "./pcSheetAccess.js";
import { rejected } from "./pcSheetView.js";
import { acquiredSpell, BuildResolver, spellFits } from "./pcBuildResolver.js";

/** Only a player-visible printing can be newly chosen. Hidden held awards still reserve their weapon kinds. */
async function paladinCatalog(
  connection: PoolConnection, viewer: PcSheetViewer, sheet: PcSheet, action: PaladinChoice,
): Promise<PaladinCatalog> {
  const { build } = sheet;
  const paladin = paladinOf(build);
  const id = paladin?.entry.origin.catalogId;
  if (!paladin || !id) return {};
  const resolver = new BuildResolver(connection, viewer);
  const option = await resolver.option(id);
  if (!option || (option.metadata.paladin !== "paladin" && option.metadata.paladin !== "deathKnight") || option.origin !== "imported") return {};
  if (action.kind === "mastery") {
    const options = new Map([[id, option]]);
    for (const ownerId of pcMasteryOwnerIds(build)) {
      if (ownerId === id) continue;
      const held = await resolver.ownedDetail(ownerId);
      if (held) options.set(ownerId, held);
    }
    return { options };
  }
  const scope = { isGm: false, campaignId: viewer.campaignId };
  const { spellId } = action;
  const found = await fetchSpellById(connection, spellId, scope);
  if (!found?.spell.import_key || found.spell.locally_edited) return {};
  if (action.kind === "blessed" || action.kind === "arcane") {
    const styleId = paladin.traits[action.kind]?.source.catalogId;
    const style = styleId && await resolver.option(styleId);
    if (!style || style.origin !== "imported" || style.metadata.paladin !== action.kind
      || !spellFits({ levels: [0], classes: [cantripList(action.kind)] }, found)) return {};
    return { options: new Map([[style.id, style]]), spell: { ...acquiredSpell(found), id: randomUUID() as PcSpellId, availability: "learned" } };
  }
  const list = pcCastingOptionId(paladin.entry);
  if (!list) return {};
  if (!(await fetchListOptionIds(connection, scope, { spellId })).includes(list)
    && !(await expandedSpellIds(connection, scope, list, pcSpellListOwners(build, paladin.entry))).includes(spellId)) return {};
  return { spell: { ...acquiredSpell(found), id: randomUUID() as PcSpellId, availability: "preparable" } };
}

/** The caller holds the build lock and stores both domains in this transaction, including the stat block. */
export async function paladinChoiceOnLockedSheet(
  connection: PoolConnection, viewer: PcSheetViewer, locked: LockedSheet, action: PaladinChoice,
  expected: Extract<PcSheetCommand, { kind: "paladin" }>["expected"],
) {
  const input = projectPcSheet({
    entity: dnd5eEntityDbToDomain(locked.entity), build: locked.row.build, play: locked.row.play, currentHp: locked.currentHp,
    inventory: await attachItemRules(connection, locked.inventory.items, inventoryViewer(viewer)),
    revisions: { build: locked.row.buildRevision, play: locked.row.playRevision, inventory: locked.inventory.revision }, context: locked.context,
  });
  const catalog = await paladinCatalog(connection, viewer, input, action);
  const outcome = applyPcSheetCommand(input, { kind: "paladin", expected, action }, { paladinCatalog: catalog });
  if (!outcome.ok) throw await rejected(connection, locked, viewer, outcome.issue);
  return { build: outcome.change.build ?? input.build, play: outcome.change.play };
}
