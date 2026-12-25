import { Request, Response, NextFunction } from "express";
import authService from "./authService.js";
import { ValidationError } from "../HttpErrors.js";
import { AuthRequest } from "src/middleware/userAuth.js";
import { userSessionToDTO, userToDto } from "src/api/users/userTransformer.js";


export const login = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const { username, password } = req.body ?? {};

    if (typeof username !== "string" || !username || typeof password !== "string" || !password) {
      throw new ValidationError("Username and password required");
    }

    const userSession = await authService.login(username, password, req.ip ?? "unknown");

    const userSessionDTO = userSessionToDTO(userSession);
    res.status(200).json(userSessionDTO);
  } catch (error) {
    next(error);
  }
};

export const logout = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const token =
      req.headers.authorization?.replace("Bearer ", "") || req.query.token;

    if (!token) {
      throw new ValidationError("Session token required");
    }

    await authService.logout(token as string);
    
    res.status(205).end();

  } catch (error) {
    next(error);
  }
};

export const registerUser = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const { username, password, email } = req.body ?? {};

    if (typeof username !== "string" || !username ||
        typeof password !== "string" || !password ||
        typeof email !== "string" || !email) {
      throw new ValidationError("Missing required fields");
    }

    const createdUser = await authService.registerUser({ username, password, email, isGM: false }, req.ip ?? "unknown");

    const userDTO = userToDto(createdUser);

    res.status(201).json(userDTO);
  } catch (error) {
    next(error);
  }
};

export const changePassword = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const { currentPassword, newPassword } = req.body ?? {};

    if (typeof currentPassword !== "string" || !currentPassword ||
        typeof newPassword !== "string" || !newPassword) {
      throw new ValidationError("Current and new password required");
    }

    const { userDb, sessionDb } = (req as AuthRequest).userSession!;
    await authService.changePassword(userDb.id, sessionDb.token, currentPassword, newPassword);

    res.status(204).end();
  } catch (error) {
    next(error);
  }
};

export default {
  login,
  logout,
  registerUser,
  changePassword
};
