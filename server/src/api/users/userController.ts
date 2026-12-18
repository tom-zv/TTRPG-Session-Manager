import { userToDto, userToSummaryDto } from "./userTransformer.js";
import { UnauthorizedError, ValidationError } from "../HttpErrors.js";
import userModel from "./userModel.js";
import userService from "./userService.js";
import type { UserPreferencesResponse } from "shared/DTO/users/types.js";
import { validatePreferencesPatch } from "shared/domain/users/preferences.js";

import { Request, Response, NextFunction } from "express";
import { AuthRequest } from "src/middleware/userAuth.js";


async function getMe(req: Request, res: Response, next: NextFunction) {
  try {
    const authReq = req as AuthRequest;

    if (!authReq.userSession) {
      throw new UnauthorizedError('Unauthorized access');
    }

    res.json(userToDto(authReq.userSession.userDb));
  } catch (err) {
    next(err);
  }
}

async function getUsers(_req: Request, res: Response, next: NextFunction) {
  try {
    const users = await userModel.getAllUsers();
    res.json({ users: users.map(userToSummaryDto) });
  } catch (error) { next(error); }
}

export default {
  getMe,
  getUsers,
  getPreferences,
  patchPreferences,
}

async function getPreferences(req: Request, res: Response<UserPreferencesResponse>, next: NextFunction) {
  try {
    const user = (req as AuthRequest).userSession!.userDb;
    res.json({ preferences: await userService.getPreferences(user) });
  } catch (error) { next(error); }
}

async function patchPreferences(req: Request, res: Response<UserPreferencesResponse>, next: NextFunction) {
  try {
    let patch;
    try { patch = validatePreferencesPatch(req.body); }
    catch (error) { throw new ValidationError((error as Error).message); }
    const user = (req as AuthRequest).userSession!.userDb;
    res.json({ preferences: await userService.patchPreferences(user, patch) });
  } catch (error) { next(error); }
}
