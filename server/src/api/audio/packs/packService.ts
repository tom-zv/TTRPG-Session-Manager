import { PACK_ROLES, type AudioPack, type CreateAudioPack } from "shared/audio/packs.js";
import { ConflictError, NotFoundError } from "src/api/HttpErrors.js";
import { audioPool, withTransaction, type SqlExecutor } from "src/db.js";
import packModel from "./packModel.js";
import { packsToDTO } from "./packTransformer.js";

async function listPacks(): Promise<AudioPack[]> {
  return packsToDTO(await packModel.readPacks(audioPool));
}

async function getPack(id: number, db: SqlExecutor = audioPool): Promise<AudioPack> {
  const [pack] = packsToDTO(await packModel.readPacks(db, id));
  if (!pack) throw new NotFoundError("Sound pack not found");
  return pack;
}

async function createPack({ name, collectionIds }: CreateAudioPack): Promise<AudioPack> {
  return withTransaction(audioPool, async db => {
    // Lock by primary key before writing anything. A concurrent collection delete either
    // wins first (409) or waits for the slots to commit and clears just its own reference.
    const roles = [...PACK_ROLES].sort((a, b) => collectionIds[a] - collectionIds[b]);
    const targets = [];
    for (const role of roles) {
      const target = await packModel.lockCollection(db, collectionIds[role]);
      if (target?.type !== role) throw new ConflictError("A selected collection is no longer available");
      targets.push(target);
    }
    const id = await packModel.insertPack(db, name);
    await packModel.insertSlots(db, id, targets);
    return getPack(id, db);
  });
}

async function deletePack(id: number): Promise<void> {
  await withTransaction(audioPool, async db => {
    // Lock the parent before checking eligibility so a legacy link cannot be added in between.
    if (!await packModel.lockPack(db, id)) throw new NotFoundError("Sound pack not found");
    await getPack(id, db);
    await packModel.deletePack(db, id);
  });
}

export default { listPacks, getPack, createPack, deletePack };
