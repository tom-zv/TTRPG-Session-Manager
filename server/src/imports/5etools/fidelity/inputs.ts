import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sha256 } from "./digest.js";

/** The one upstream commit every reviewed answer belongs to. A new pin means reviewing the data again. */
export const PINNED_REF = "01b77a4f43acd1de2822250d1046f1a4d83334ec";
export const MIRROR_URL = `https://raw.githubusercontent.com/5etools-mirror-3/5etools-src/${PINNED_REF}/data`;

export interface ManifestEntry {
  /** The folder it is read from: the import's cache, or the supplements. The legendary groups and the
   *  rules stay supplements though the import reads them too, so the check runs before an import has cached them. */
  origin: "import" | "supplement";
  file: string;
  sha256: string;
}

/** Parsed JSON by path under data/. */
export type Files = Map<string, unknown>;

export interface LoadedFiles {
  files: Files;
  /** Listed inputs that are not there, so nothing can be compared. */
  missing: ManifestEntry[];
  /** Present, but not the pinned bytes. */
  changed: Array<ManifestEntry & { actual: string }>;
}

export function parseManifest(text: string): ManifestEntry[] {
  return text.split("\n").filter(Boolean).map(line => {
    const [origin, file, hash] = line.split("\t");
    if ((origin !== "import" && origin !== "supplement") || !file || !hash) throw new Error(`Malformed manifest line: ${line}`);
    return { origin, file, sha256: hash };
  });
}

/** Reads exactly the listed files. Nothing is downloaded and no other folder is tried. */
export function loadFiles(manifest: ManifestEntry[], cacheData: string, supplements: string | undefined): LoadedFiles {
  const loaded: LoadedFiles = { files: new Map(), missing: [], changed: [] };
  for (const entry of manifest) {
    const folder = entry.origin === "import" ? cacheData : supplements;
    const path = folder ? join(folder, entry.file) : "";
    if (!path || !existsSync(path)) {
      loaded.missing.push(entry);
      continue;
    }
    const bytes = readFileSync(path);
    const actual = sha256(bytes);
    if (actual !== entry.sha256) loaded.changed.push({ ...entry, actual });
    loaded.files.set(entry.file, JSON.parse(bytes.toString("utf8")));
  }
  return loaded;
}

export function missingMessage(missing: ManifestEntry[], cacheData: string, supplements: string | undefined): string {
  const lines = missing.map(entry => `FAIL missing ${entry.origin} input ${entry.file} (sha256 ${entry.sha256})`);
  if (missing.some(entry => entry.origin === "import")) {
    lines.push(`Import inputs are read from ${cacheData}. Set CATALOG_CACHE to the folder that holds ${PINNED_REF}/data,`
      + ` or fill it with: npm run import:5etools -- --ref ${PINNED_REF} --dry-run`);
  }
  if (missing.some(entry => entry.origin === "supplement")) {
    lines.push(`Supplements are ${supplements ? `read from ${supplements}` : "not configured"}. Pass --supplements <dir> or set`
      + ` FIDELITY_SUPPLEMENTS to a folder laid out like upstream data/, holding the files above from ${MIRROR_URL}/<path>.`);
    lines.push("Cannot run without them: the 2014 spell book's accounting and links, the field and tag inventory for spells,"
      + " the per-source counts for records outside the four imports.");
  }
  return lines.join("\n");
}
