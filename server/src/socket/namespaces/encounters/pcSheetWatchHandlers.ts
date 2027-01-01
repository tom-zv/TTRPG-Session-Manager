import { dnd5ePool } from "src/db.js";
import { readPcSheetRow } from "src/api/pcSheets/pcSheetModel.js";
import { readLivePc } from "src/services/encounters/dnd5e/pcEncounterAuthority.js";
import { pcGrantedEffects } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { isVisibleTo } from "shared/domain/encounters/dnd5e/view.js";
import type { Namespace, Socket } from "socket.io";
import type { UserDB } from "src/api/users/types.js";
import { canWatchPcSheet } from "src/api/pcSheets/pcSheetAccess.js";
import { setPcSheetListeners } from "src/api/pcSheets/pcSheetChanges.js";
import { PcSheetSocketEvents, type PcSheetChanged, type PcSheetWatchAck, type PcSheetWatchRequest } from "shared/sockets/encounters/socketEvents.js";
import { emitMemberReactionsChanged, emitNumbersChanged, emitReactionsChanged } from "./encounterBroadcasts.js";
import { toAck } from "./encounterReplies.js";

interface Watch extends PcSheetWatchRequest {
  admitted: boolean;
}

type WatchFilter = (watch: Watch, user: UserDB) => boolean;

const validId = (value: unknown) => Number.isSafeInteger(value) && Number(value) > 0;
const validWatchId = (value: unknown) => typeof value === "string" && /^[\w-]{1,80}$/.test(value);
const unavailable = { success: false, error: "Character not found", unavailable: true } satisfies PcSheetWatchAck;

function watchRequest(value: unknown): value is PcSheetWatchRequest {
  if (value === null || typeof value !== "object") return false;
  const { watchId, campaignId, entityId } = value as Record<string, unknown>;
  return validWatchId(watchId) && validId(campaignId) && validId(entityId);
}

export function initPcSheetWatchHandlers(namespace: Namespace): void {
  const watching = new Map<Socket, Map<string, Watch>>();

  const notify = (filter: WatchFilter, reason: PcSheetChanged["reason"]) => {
    for (const [socket, watches] of watching) {
      const user = socket.data.user as UserDB;
      const affected = [...watches.values()].filter(watch => watch.admitted && filter(watch, user));
      if (!affected.length) continue;
      void (async () => {
        let signal: PcSheetChanged["reason"] | undefined;
        for (const watch of affected) {
          const allowed = await canWatchPcSheet(user, watch.campaignId, watch.entityId);
          if (!socket.connected || watches.get(watch.watchId) !== watch) continue;
          if (!allowed) {
            watches.delete(watch.watchId);
            signal = "sheet";
          } else {
            signal ??= reason;
          }
        }
        if (signal) socket.emit(PcSheetSocketEvents.CHANGED, { reason: signal } satisfies PcSheetChanged);
      })().catch(error => console.error("PC sheet watch refresh failed", error));
    }
  };

  const report = (error: unknown) => console.error("Reactions refresh signal failed", error);

  // A sheet can be open without a joined board. Changes to a neighbour's equipment or ability to act
  // can change its lines even while the watched character's own revision stays put.
  const neighbours = async (entityId: number, vitals: boolean) => {
    if (![...watching.values()].some(watches => [...watches.values()].some(watch => watch.admitted && watch.entityId !== entityId))) return;
    const row = await readPcSheetRow(dnd5ePool, entityId);
    // A build edit can also remove a line. A hit only matters to a bearer.
    if (vitals && (!row.build || !pcGrantedEffects(row.build).changes?.some(reason => reason.rows.some(change => "reach" in change)))) return;
    const live = await readLivePc(dnd5ePool, entityId, row);
    if (!live) return;
    const members = live.snapshot.entityStates;
    notify((watch, user) => watch.entityId !== entityId && watch.campaignId === live.campaignId
      && members.some(member => member.templateId === watch.entityId)
      && members.some(member => member.templateId === entityId && isVisibleTo({ isGm: !!user.is_gm, userId: user.id }, member)), "sheet");
  };

  setPcSheetListeners({
    changed: change => {
      void neighbours(change.entityId, change.reason === "live-vitals").catch(report);
      notify((watch, user) => watch.entityId === change.entityId &&
        (change.reason === "sheet" ||
          (watch.campaignId === change.campaignId && (!change.gmOnly || user.is_gm))), change.reason);
      if (change.reason === "sheet") {
        emitNumbersChanged(namespace, change.entityId);
        void emitReactionsChanged(namespace, change.entityId).catch(report);
      }
    },
    campaignChanged: (campaignId, userId) => {
      notify((watch, user) => watch.campaignId === campaignId && (userId === undefined || user.id === userId), "sheet");
      if (userId !== undefined) void emitMemberReactionsChanged(namespace, campaignId, userId).catch(report);
    },
  });

  namespace.on("connection", socket => {
    const watches = new Map<string, Watch>();
    watching.set(socket, watches);
    socket.on("disconnect", () => {
      watches.clear();
      watching.delete(socket);
    });
    socket.on(PcSheetSocketEvents.UNWATCH, (watchId: unknown) => {
      if (typeof watchId === "string") watches.delete(watchId);
    });
    socket.on(PcSheetSocketEvents.WATCH, async (input: unknown, acknowledge: unknown) => {
      const ack = toAck(acknowledge);
      const user = socket.data.user as UserDB | undefined;
      if (!ack) return;
      if (!user || !watchRequest(input)) return ack(unavailable);
      const watch: Watch = { watchId: input.watchId, entityId: input.entityId, campaignId: input.campaignId, admitted: false };
      watches.set(watch.watchId, watch);
      try {
        const allowed = await canWatchPcSheet(user, watch.campaignId, watch.entityId);
        if (watches.get(watch.watchId) !== watch || !socket.connected) return ack(unavailable);
        if (allowed) {
          watch.admitted = true;
          return ack({ success: true });
        }
      } catch (error) {
        console.error("PC sheet watch admission failed", error);
        if (watches.get(watch.watchId) === watch) watches.delete(watch.watchId);
        return ack({ success: false, error: "Could not watch the character" });
      }
      watches.delete(watch.watchId);
      ack(unavailable);
    });
  });
}
