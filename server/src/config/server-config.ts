import * as dotenv from 'dotenv';
import path from 'path';

// Initialize dotenv to load environment variables from .env file
dotenv.config();

// Calculate base directories for the application
export const rootDir = process.cwd();

/**
 * The directory served as `/audio`, which holds the audio library. `TTRPG_PUBLIC_DIR`
 * (an absolute path) replaces it, so tests and checks can write library files to a temp directory
 * instead of the real library under `server/public`.
 */
export function resolvePublicDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.TTRPG_PUBLIC_DIR;
  if (!override) return path.join(rootDir, 'public');
  if (!path.isAbsolute(override)) {
    throw new Error(`TTRPG_PUBLIC_DIR must be an absolute path, got "${override}"`);
  }
  return path.normalize(override);
}

const publicDir = resolvePublicDir();

/** `APP_PUBLIC_URL`: where players open the app, as `https://host[:port]`, or null when it is not set. */
export function resolveAppPublicUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const value = env.APP_PUBLIC_URL?.trim();
  if (!value) return null;
  const url = URL.canParse(value) ? new URL(value) : null;
  if (url?.protocol !== 'https:' && url?.protocol !== 'http:') {
    throw new Error(`APP_PUBLIC_URL must start with https:// or http://, got "${value}"`);
  }
  return url.origin;
}


// Database configuration
export interface DatabaseConfig {
  host: string;
  user: string;
  password: string;
  port?: number;
  allowPublicKeyRetrieval?: boolean;
}

// Server configuration
export interface ServerConfig {
  port: number;
  host: string;
  clientOrigin: string;
  /** Where players open the app, for the links a GM gives them; null when not set. */
  appPublicUrl: string | null;
  rootDir: string;
  automaticBackupDir: string;
  backupCopyStatusFile: string | null;
  /** Library root: every library path helper, multer and static `/audio` read it from here. */
  publicDir: string;
  /** Always `publicDir/audio`: file rows store paths relative to `publicDir` that start with `audio/`. */
  audioDir: string;
}

/**
 * MySQL 8 accounts (caching_sha2_password) log in over plain TCP by encrypting the password with a
 * key fetched from the server. mysql2 refuses that by default because the network could swap the
 * key; on loopback there is no network in between. A remote DB_HOST keeps the default.
 */
const allowsPublicKeyRetrieval = (host: string): boolean =>
  ['localhost', '127.0.0.1', '::1'].includes(host);

// Load database configuration from environment variables
const getDatabaseConfig = (): DatabaseConfig => {
  const host = process.env.DB_HOST || 'localhost';
  return {
    host,
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    port: process.env.DB_PORT ? parseInt(process.env.DB_PORT) : 3306,
    allowPublicKeyRetrieval: allowsPublicKeyRetrieval(host),
  };
};

// Load server configuration from environment variables
const getServerConfig = (): ServerConfig => {
  return {
    port: process.env.PORT ? parseInt(process.env.PORT) : 3000,
    host: process.env.HOST || '0.0.0.0',
    clientOrigin: process.env.CLIENT_ORIGIN || 'http://localhost:3000',
    appPublicUrl: resolveAppPublicUrl(),
    rootDir,
    automaticBackupDir: path.join(rootDir, 'db', 'backups', 'auto'),
    backupCopyStatusFile: process.env.DB_BACKUP_COPY_STATUS_FILE?.trim() || null,
    publicDir,
    audioDir: path.join(publicDir, 'audio'),
  };
};

// Export configurations
export const dbConfig = getDatabaseConfig();
export const serverConfig = getServerConfig();

export function galleryRoot() {
  const dir = process.env.TTRPG_GALLERY_DIR ?? path.join(rootDir, "private", "gallery");
  if (!path.isAbsolute(dir)) throw new Error("TTRPG_GALLERY_DIR must be an absolute path");
  return path.normalize(dir);
}

export const galleryCalendar = new Intl.DateTimeFormat("en-CA", {
  year: "numeric", month: "2-digit", day: "2-digit", timeZone: process.env.TTRPG_GALLERY_TIME_ZONE || undefined,
});
