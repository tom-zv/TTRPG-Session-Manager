import type { NextFunction, Request, Response } from "express";
import type { AiDevicesDTO, AiLockDTO, AiUnlockRequestDTO } from "shared/DTO/ai/types.js";
import { ValidationError } from "src/api/HttpErrors.js";
import { parseId } from "src/api/requestParams.js";
import { aiCaller } from "../requireAi.js";
import aiLockService from "./aiLockService.js";
import { clearDeviceCookie, setDeviceCookie } from "./deviceCookie.js";

function readUnlockRequest(body: unknown): AiUnlockRequestDTO {
  const read = (field: string): unknown => (typeof body === "object" && body !== null ? Reflect.get(body, field) : undefined);
  const [password, code] = [read("password"), read("code")];
  if (typeof password !== "string" || !password) throw new ValidationError("password is required");
  if (code !== undefined && typeof code !== "string") throw new ValidationError("code must be a text");
  return { password, code };
}

async function getLock(req: Request, res: Response<AiLockDTO>, next: NextFunction) {
  try {
    res.json(await aiLockService.readLock(aiCaller(req)));
  } catch (err) { next(err); }
}

async function unlock(req: Request, res: Response<AiLockDTO>, next: NextFunction) {
  try {
    const caller = aiCaller(req);
    const { lock, newDevice } = await aiLockService.unlock(caller, readUnlockRequest(req.body));
    if (newDevice) setDeviceCookie(res, caller.user.id, newDevice.secret, newDevice.trustedUntil);
    res.json(lock);
  } catch (err) { next(err); }
}

async function lockNow(req: Request, res: Response<AiLockDTO>, next: NextFunction) {
  try {
    const caller = aiCaller(req);
    await aiLockService.lockNow(caller);
    res.json(await aiLockService.readLock(caller));
  } catch (err) { next(err); }
}

async function getDevices(req: Request, res: Response<AiDevicesDTO>, next: NextFunction) {
  try {
    res.json({ devices: await aiLockService.listDevices(aiCaller(req)) });
  } catch (err) { next(err); }
}

async function deleteDevice(req: Request, res: Response, next: NextFunction) {
  try {
    const caller = aiCaller(req);
    const own = await aiLockService.removeDevice(caller, parseId(req.params.id, "device ID"));
    if (own) clearDeviceCookie(res, caller.user.id);
    res.status(204).end();
  } catch (err) { next(err); }
}

export default { getLock, unlock, lockNow, getDevices, deleteDevice };
