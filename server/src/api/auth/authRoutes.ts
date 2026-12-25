import express from "express";
import authController from "./authController.js";
import { setMediaCookies } from "./mediaCookies.js";
import { AuthRequest, userAuth } from "src/middleware/userAuth.js";
import { userSessionToDTO } from "src/api/users/userTransformer.js";
import { ValidationError } from "../HttpErrors.js";
import { trimBodyStrings } from "src/middleware/trimBodyStrings.js";

/**  TODO: 
 *   - add input format verification  
*/
 
// Base route - api/auth
const router = express.Router();

router.get("/user-session", userAuth(), (req,res) => {
    // userAuth handles token verification and populates req.userSession
    const authReq = req as AuthRequest;
    
    if(!authReq.userSession) {
        throw new ValidationError("No user session found");
    }
    // The page asks this before it shows anything, so files load for a session from before the cookies too.
    setMediaCookies(res, authReq.userSession);
    res.json(userSessionToDTO(authReq.userSession))
    }
);

router.post("/login", trimBodyStrings, authController.login);
router.post("/logout", authController.logout);

// POST /auth/register - Make a player account (body: UserRegistrationDTO) with a GM's invitation; 201 UserDTO.
// Every invitation that cannot be used is the same 403, whether or not the name is taken.
router.post("/register", trimBodyStrings, authController.registerUser);

// PUT /auth/password - The signed-in user changes their own password (body: ChangePasswordDTO); 204.
// A wrong current password is 400. Their other sessions end. Trimmed because login trims too.
router.put("/password", userAuth(), trimBodyStrings, authController.changePassword);

export default router;