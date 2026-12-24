import path from 'path';
import { serverConfig } from '../config/server-config.js';

/**
 * Convert an absolute file path to a path relative to the audio directory
 */
export function toRelativePath(absolutePath: string): string {
  return path.relative(serverConfig.publicDir, absolutePath);
}

/**
 * Convert a relative path to an absolute file path
 */
export function toAbsolutePath(relativePath: string): string {
  return path.join(serverConfig.publicDir, relativePath);
}
