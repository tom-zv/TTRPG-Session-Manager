import { UserDTO } from "../users/types.js";

export interface LoginDTO {
  username: string;
  password: string;
}

/** PUT /api/auth/password. Surrounding spaces are dropped, as at sign-in and registration. */
export interface ChangePasswordDTO {
  currentPassword: string;
  newPassword: string;
}

export interface sessionDTO{
  token: string;
  createdAt: string;
  expiresAt: string;
}

export interface UserSessionDTO {
  session: sessionDTO;
  user: UserDTO;
}