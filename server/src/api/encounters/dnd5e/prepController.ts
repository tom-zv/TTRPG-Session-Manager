import type { Request, Response, NextFunction } from "express";
import type { AuthRequest } from "src/middleware/userAuth.js";
import { ValidationError } from "src/api/HttpErrors.js";
import { parseId } from "src/api/requestParams.js";
import prepService from "./prepService.js";

async function getPrep(req: Request, res: Response, next: NextFunction) {
  try {
    if (req.params.system !== "dnd5e") throw new ValidationError("Unsupported system.");
    const campaignId = parseId(req.query.campaignId, "campaign ID");
    res.json(await prepService.getPrep((req as AuthRequest).userSession!.userDb, campaignId));
  } catch (error) { next(error); }
}

export default { getPrep };
