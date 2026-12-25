import { randomBytes } from 'node:crypto';
import aiLockService from '../../src/api/ai/lock/aiLockService.js';
import { codeAt, codeStep, newCodeSecret } from '../../src/api/ai/lock/totp.js';
import { corePool } from '../../src/db.js';
import userModel from '../../src/api/users/userModel.js';
import { createGm } from './factories.js';

/** A GM with AI switched on and a lock set up as the command does it, with a password and key of its own. */
export async function createAiGm() {
  const gm = await createGm();
  await userModel.patchPreferences(gm.user.id, { ai: { enabled: true } });
  return { ...gm, ...await setUpAiLock(gm.user.id) };
}

export async function setUpAiLock(userId: number) {
  const password = randomBytes(12).toString('hex');
  const secret = newCodeSecret();
  const user = await userModel.getUserById(userId);
  if (!user || !await aiLockService.setUp(user, password, secret, codeAt(secret, codeStep()))) throw new Error('The AI lock was not set up');
  // Setup used the current code. Forget that, so a test need not wait 30 seconds for the next.
  await corePool.execute('UPDATE core.ai_locks SET last_code_step = 0 WHERE user_id = ?', [userId]);
  return { password, code: () => codeAt(secret, codeStep()) };
}
