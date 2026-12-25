import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { renderUnicodeCompact } from 'uqr';
import aiLockService from 'src/api/ai/lock/aiLockService.js';
import { codeSecretUri, newCodeSecret, toBase32 } from 'src/api/ai/lock/totp.js';
import userModel from 'src/api/users/userModel.js';
import type { UserDB } from 'src/api/users/types.js';
import { AI_PASSWORD_MIN_LENGTH } from 'shared/domain/ai/lock.js';
import { audioPool, corePool, dnd5ePool } from 'src/db.js';

// The AI lock of a GM. Only this command sets it up or removes it: the web cannot, or whoever has the
// GM's sign-in could do so too.

const USAGE = `
Usage: npm run ai:lock -- <command> [--user <name>]

Commands:
  setup    Choose the AI password and add the lock to your authenticator app.
  reset    Remove the lock, every trusted device and every unlock. AI stays shut until the next setup.
           Use it when the phone or the password is lost.
  status   Whether the lock is set up, and which devices are trusted.

--user is needed only when there are several GMs. The password is asked for, never passed as an argument.
The connection comes from server/.env, like that of the server.
`;

/** Ctrl+C, or the end of the input, at a question. */
class Cancelled extends Error {}

const [command, ...rest] = process.argv.slice(2);
try {
  if (command === undefined || command === '--help' || command === '-h') console.log(USAGE);
  else await run(command, readUser(rest));
} catch (error) {
  console.error(error instanceof Cancelled ? '\nCancelled. Nothing was changed.' : error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await Promise.all([audioPool.end(), corePool.end(), dnd5ePool.end()]);
}

function readUser(args: string[]): string | undefined {
  if (args.length === 0) return undefined;
  // Never repeats what was typed: it may be a password.
  if (args.length !== 2 || args[0] !== '--user') throw new Error('Only --user <name> is understood here. Run with --help for usage.');
  return args[1];
}

async function run(name: string, username: string | undefined): Promise<void> {
  if (name !== 'setup' && name !== 'reset' && name !== 'status') throw new Error(`Unknown command. Run with --help for usage.`);
  const user = await findGm(username);
  if (name === 'setup') return setUp(user);
  if (name === 'status') return status(user);
  console.log(await aiLockService.reset(user.id)
    ? `The AI lock of ${user.username} is removed, with its devices and unlocks. AI is shut until you run setup.`
    : `${user.username} has no AI lock.`);
}

async function findGm(username: string | undefined): Promise<UserDB> {
  const gms = (await userModel.getAllUsers()).filter(user => user.is_gm);
  if (username !== undefined) {
    const user = gms.find(gm => gm.username.toLowerCase() === username.toLowerCase());
    if (!user) throw new Error('There is no GM with that name.');
    return user;
  }
  if (gms.length === 0) throw new Error('There is no GM account yet.');
  if (gms.length > 1) throw new Error(`Say which GM with --user: ${gms.map(gm => gm.username).join(', ')}`);
  return gms[0];
}

async function status(user: UserDB): Promise<void> {
  const lock = await aiLockService.describe(user.id);
  if (!lock) {
    console.log(`${user.username} has no AI lock, so AI is shut. Set it up with: npm run ai:lock -- setup`);
    return;
  }
  console.log(`The AI lock of ${user.username} is set up.`);
  if (lock.closedUntil) console.log(`Too many wrong tries: new devices can try again at ${lock.closedUntil.toLocaleString()}.`);
  console.log(lock.devices.length === 0 ? 'No device is trusted.' : 'Trusted devices:');
  for (const device of lock.devices) {
    console.log(`  ${device.label}, last used ${device.last_used_at.toLocaleString()}, trusted until ${device.trusted_until.toLocaleString()}`);
  }
}

async function setUp(user: UserDB): Promise<void> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Run setup in a terminal: it asks for the password there.');
  if (await aiLockService.describe(user.id)) {
    throw new Error(`${user.username} already has an AI lock. To start over, run: npm run ai:lock -- reset`);
  }
  console.log(`AI password for ${user.username}: ${AI_PASSWORD_MIN_LENGTH} characters or more, and not the one you sign in with.`);
  const password = await askPassword(user);

  const secret = newCodeSecret();
  // The renderer draws the light squares, so white on black whatever the terminal's colours are. A scanner
  // needs the light edge around it.
  const code = renderUnicodeCompact(codeSecretUri(secret, user.username), { border: 2 });
  console.log(`\nScan this with your authenticator app:\n\n${code.split('\n').map(line => `\x1b[97;40m${line}\x1b[0m`).join('\n')}`);
  console.log(`\nOr type this key into the app: ${toBase32(secret).replace(/(.{4})(?=.)/g, '$1 ')}\n`);

  while (!await aiLockService.setUp(user, password, secret, await ask('The six digits the app shows now: '))) {
    console.log('That code is not right. Wait for the next one, and check that the clocks of the phone and the PC agree.');
  }
  console.log('\nThe AI lock is set up. Clear this terminal: the key above opens new devices.');
  console.log('Then switch AI on in the app and unlock it with the password and the next code.');
}

async function askPassword(user: UserDB): Promise<string> {
  for (;;) {
    const password = await ask('Password (not shown): ', true);
    const problem = await aiLockService.passwordProblem(user, password);
    if (problem) console.log(problem);
    else if (await ask('Again: ', true) === password) return password;
    else console.log('The two do not match.');
  }
}

/** Asks on the terminal. A hidden answer is not echoed: readline writes the keys to nowhere. */
async function ask(question: string, hidden = false): Promise<string> {
  const nowhere = new Writable({ write: (_chunk, _encoding, done) => { done(); } });
  const lines = createInterface({ input: process.stdin, output: hidden ? nowhere : process.stdout, terminal: true, historySize: 0 });
  if (hidden) process.stdout.write(question);
  try {
    return await new Promise<string>((resolve, reject) => {
      lines.once('SIGINT', () => { reject(new Cancelled()); });
      lines.once('close', () => { reject(new Cancelled()); });
      lines.question(hidden ? '' : question).then(resolve, reject);
    });
  } finally {
    lines.close();
    if (hidden) process.stdout.write('\n');
  }
}
