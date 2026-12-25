/**
 * Moves files with the real Obsidian, through the same code as the server, in a vault made for it.
 * Never part of a test run. From WSL, in `server/`, while no Obsidian is open on the desktop:
 *
 *   node --import tsx tests/support/obsidianRehearsal.ts /mnt/c/…/Obsidian/Obsidian.com
 *
 * It starts its own Obsidian with its own profile in the Windows temp folder, so the list of vaults
 * and the settings of the person at the desk stay as they are, and it always closes that Obsidian and
 * removes that folder. Run it after an Obsidian update: the rules in links.ts and plan.ts rest on it.
 *
 * At the end it moves the files of noteLinkCorpus.ts, asking Obsidian without the plan that would refuse
 * some of them, and lets the app's own mover do the same in a copy. It prints every link that the two
 * spell or resolve in another way. That is for a person to judge, so a difference is no failure.
 */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const cli = process.argv[2];
assert(cli?.endsWith("Obsidian.com") && fs.existsSync(cli), "Give the path of Obsidian.com");
const folder = path.dirname(cli);

const run = (program: string, args: string[]) => execFileSync(program, args, { encoding: "utf8", cwd: folder }).trim();
const powershell = (script: string) => run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script]);
const toWindows = (place: string) => run("wslpath", ["-w", place]);
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const [appData = "", temp = ""] = powershell("[Environment]::GetFolderPath('ApplicationData'); [IO.Path]::GetTempPath()")
  .split(/\r?\n/).map(place => run("wslpath", ["-u", place]));
const realProfile = path.join(appData, "obsidian");
const registry = () => createHash("sha256").update(fs.readFileSync(path.join(realProfile, "obsidian.json"))).digest("hex");
const isObsidianOpen = () => /obsidian\.exe/i.test(run("tasklist.exe", ["/FI", "IMAGENAME eq Obsidian.exe", "/FO", "CSV", "/NH"]));

assert(!isObsidianOpen(), "Obsidian is open. Close it first: its command line would answer instead of the rehearsal's");
const registryBefore = registry();
const name = `ttrpg-rehearsal-${randomBytes(6).toString("hex")}`;
const base = path.join(temp, name);
const vault = path.join(base, "vault");
const id = randomBytes(8).toString("hex");

/** Closes only the Obsidian whose command line names this run's folder. */
function closeOurs(): void {
  powershell(`Get-CimInstance Win32_Process -Filter "Name='Obsidian.exe'" | Where-Object { $_.CommandLine -like '*${name}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`);
}
/** The program whose window has the focus. */
const focused = () => powershell(`Add-Type -Name W -Namespace N -MemberDefinition '[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern int GetWindowThreadProcessId(IntPtr h, out int p);'; $p = 0; [void][N.W]::GetWindowThreadProcessId([N.W]::GetForegroundWindow(), [ref]$p); (Get-Process -Id $p).ProcessName`);

const files: Record<string, string | Buffer> = {
  "SENTINEL.md": "This vault belongs to a rehearsal and may be deleted.\n",
  "Crew/Captain.md": "# Captain\n[[Crew/Cook]] and ![](../Maps/old%20map.png)\n",
  "Crew/Cook.md": "# Cook\r\n[[Captain]]\r\n",
  "Crew/Twin.md": "[[Crew/Deep/Twin]]\n",
  "Crew/Deep/Twin.md": "deep\n",
  "Crew/face é.png": Buffer.from([0x89, 0x50, 0, 255]),
  "Crew/sheet.pdf": Buffer.from([0x25, 0x50, 0, 200]),
  "Maps/old map.png": Buffer.from([1, 2, 3]),
  "Log.md": [
    "---", 'lead: "[[Captain]]"', "level: 3", "---",
    "[[Crew/Captain|him]] [[Captain#Captain]] | a \\| b", "`[[Captain]]` %% [[Captain]] %%", "```", "[[Captain]]", "```",
    '[c](Crew/Captain.md "t") <a href="Crew/Captain.md">h</a> ![[face é.png|40]]', "[[Crew/Twin]] [s](Crew/sheet.pdf)", "",
  ].join("\n"),
  "Mixed.md": "one\r\n[[Captain]]\ntwo\r\n",
  "Board.canvas": JSON.stringify({
    nodes: [
      { id: "a", type: "file", file: "Crew/Captain.md", x: 0, y: 0, width: 9, height: 9 },
      { id: "b", type: "text", text: "see [[Captain]]", x: 0, y: 9, width: 9, height: 9 },
    ],
    edges: [],
  }),
  "Plain.md": "nothing here\n",
};

function listing(): Record<string, string> {
  const result: Record<string, string> = {};
  for (const rel of fs.readdirSync(vault, { recursive: true, encoding: "utf8" }).sort()) {
    if (rel.startsWith(".")) continue;
    const abs = path.join(vault, rel);
    result[rel] = fs.statSync(abs).isDirectory() ? "folder" : createHash("sha256").update(fs.readFileSync(abs)).digest("hex");
  }
  return result;
}

async function rehearse(): Promise<void> {
  const { checkConnection, commitOperation, getOperations, previewOperation, recoverOperation } = await import("../../src/api/notes/operations/runner.js");
  const { vaultId } = await getOperations();
  let problem = (await checkConnection(vaultId)).problem;
  for (let i = 0; i < 20 && problem !== null; i++) {
    await pause(1000);
    problem = (await checkConnection(vaultId)).problem;
  }
  assert.equal(problem, null);
  console.log("Obsidian", run(cli!, [`vault=${id}`, "version"]));
  // It opens the vault before it has read all of it.
  await pause(2500);

  const move = async (source: string, destination: string, meanwhile = () => {}) => {
    const preview = await previewOperation(vaultId, { kind: "move", source, destination });
    assert.deepEqual(preview.blockers, []);
    const started = Date.now();
    await commitOperation(vaultId, preview.id);
    meanwhile();
    for (;;) {
      const { operation } = await getOperations();
      if (operation && operation.state !== "running") {
        console.log(`${source} → ${destination}: ${operation.state}, ${operation.linksChecked} links, ${Date.now() - started} ms`);
        for (const { message } of operation.problems) console.log(`  ${message}`);
        return operation;
      }
      await pause(100);
    }
  };
  const verified = async (source: string, destination: string) =>
    assert.equal((await move(source, destination)).state, "verified");

  const before = listing();
  await verified("Crew/Captain.md", "Crew/Skipper.md");
  const log = String(files["Log.md"])
    .replace('"[[Captain]]"', '"[[Skipper]]"').replace("[[Crew/Captain|", "[[Skipper|").replace("[[Captain#", "[[Skipper#")
    .replace("%% [[Captain]]", "%% [[Skipper]]").replace("(Crew/Captain.md ", "(Skipper.md ");
  assert.equal(fs.readFileSync(path.join(vault, "Log.md"), "utf8"), log);
  await verified("Maps/old map.png", "Crew/new map.png");
  await verified("Crew", "Maps/Team");
  await verified("Maps/Team/Skipper.md", "Maps/Team/skipper.md");
  await verified("Maps/Team", "Crew");
  await verified("Crew/new map.png", "Maps/old map.png");
  await verified("Crew/skipper.md", "Crew/Captain.md");
  assert.deepEqual(Object.keys(listing()), Object.keys(before));

  const again = listing();
  const damaged = await move("Crew", "Team", () => fs.writeFileSync(path.join(vault, "Plain.md"), "damaged\n"));
  assert.equal(damaged.state, "needs-recovery");
  assert.equal((await recoverOperation(vaultId, damaged.id, "restore")).state, "restored");
  assert.deepEqual(listing(), again);
  console.log("Put back gave the old files and bytes");
}

/** Both movers on the same files, each time from the start. */
async function compare(): Promise<void> {
  const { linkCorpus } = await import("../fixtures/noteLinkCorpus.js");
  const { differences, fillVault, moveByApp } = await import("./compareMovers.js");
  const { connect } = await import("../../src/api/notes/operations/obsidianBridge.js");
  const copy = path.join(base, "copy");
  const backups = path.join(base, "copy-backups");
  fs.mkdirSync(backups);
  for (const [source, destination] of [
    ["Crew/Captain.md", "Crew/Mira.md"], ["Crew/Captain.md", "Act 2/Captain.md"], ["Act 1/Guard.md", "Lists/Guard.md"],
    ["Crew/face é.png", "Maps/new face.png"], ["Rules/Rules.pdf", "Crew/House Rules.pdf"], ["Crew", "Maps/Team"],
  ] as const) {
    await fillVault(vault, linkCorpus);
    await fillVault(copy, linkCorpus);
    // Obsidian has to see the new files first.
    await pause(4000);
    const bridge = await connect(vault);
    assert("move" in bridge, "problem" in bridge ? bridge.problem : "");
    const inside = Object.keys(linkCorpus).filter(rel => rel === source || rel.startsWith(`${source}/`)).sort();
    const answers: string[] = [];
    for (const from of inside) {
      const to = destination + from.slice(source.length);
      fs.mkdirSync(path.dirname(path.join(vault, to)), { recursive: true });
      const problem = await bridge.move(from, to);
      if (problem) answers.push(`${from}: ${problem.message}`);
    }
    const { removeEmptyFolders } = await import("../../src/api/notes/operations/putBack.js");
    await removeEmptyFolders(vault, [...new Set(inside.map(rel => path.posix.dirname(rel)))].filter(rel => rel === source || rel.startsWith(`${source}/`)).sort().reverse());
    for (let last = "", now = JSON.stringify(listing()); last !== now; now = JSON.stringify(listing())) {
      last = now;
      await pause(1500);
    }
    console.log(`\n${source} → ${destination}. Obsidian: ${answers.join("; ") || "moved"}. App: ${await moveByApp(copy, backups, source, destination)}`);
    for (const line of await differences(vault, copy)) console.log(`  ${line}`);
  }
}

let failure: unknown = null;
try {
  fs.mkdirSync(path.join(base, "profile"), { recursive: true });
  fs.mkdirSync(path.join(base, "backups"));
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(vault, rel)), { recursive: true });
    fs.writeFileSync(path.join(vault, rel), content);
  }
  fs.mkdirSync(path.join(vault, "Crew/Empty"));
  fs.mkdirSync(path.join(vault, ".obsidian"));
  fs.writeFileSync(path.join(vault, ".obsidian/app.json"), JSON.stringify({ alwaysUpdateLinks: true }));
  fs.writeFileSync(path.join(base, "profile/obsidian.json"), JSON.stringify({
    vaults: { [id]: { path: toWindows(vault), ts: Date.now(), open: true } }, cli: true,
  }));
  const versionOf = (file: string) => file.split(/[-.]/).slice(1, 4).map(part => part.padStart(5, "0")).join(".");
  const app = fs.readdirSync(realProfile).filter(file => /^obsidian-.*\.asar$/.test(file))
    .sort((a, b) => versionOf(a).localeCompare(versionOf(b))).at(-1);
  if (app) fs.copyFileSync(path.join(realProfile, app), path.join(base, "profile", app));
  Object.assign(process.env, {
    NOTES_VAULT_DIR: vault, NOTES_BACKUP_DIR: path.join(base, "backups"), NOTES_MOVE_WITH: "obsidian", NOTES_OBSIDIAN_CLI: cli, NOTES_OBSIDIAN_VAULT: id,
  });

  const focusBefore = focused();
  spawn(path.join(folder, "Obsidian.exe"), [`--user-data-dir=${toWindows(path.join(base, "profile"))}`], {
    cwd: folder, stdio: "ignore", detached: true,
  }).unref();
  await rehearse();
  await compare();
  console.log(`Focus before: ${focusBefore}, after: ${focused()}`);
} catch (err) {
  failure = err;
} finally {
  closeOurs();
  // Windows lets go of the files a moment after the program ended.
  for (let i = 0; i < 15 && fs.existsSync(base); i++) {
    try {
      fs.rmSync(base, { recursive: true, force: true });
    } catch {
      await pause(1000);
    }
  }
  console.log(`Folder removed: ${!fs.existsSync(base)}. Obsidian closed: ${!isObsidianOpen()}. Vault list of the desktop unchanged: ${registry() === registryBefore}`);
}
if (failure) {
  console.error(failure);
  process.exit(1);
}
