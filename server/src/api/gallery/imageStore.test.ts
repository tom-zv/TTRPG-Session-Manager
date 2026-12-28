import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import sharp from "sharp";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { serverConfig } from "src/config/server-config.js";
import { digest, importCover, prepare, privateDirectory, publish, variantBytes } from "./imageStore.js";
import { backUpOriginals, reconcile } from "./galleryFiles.js";
import { publicAddress } from "./urlPreview.js";

let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "gallery-files-"));
  vi.stubEnv("TTRPG_GALLERY_DIR", path.join(directory, "media"));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});

test("rejects nested public, vault or backup locations, including symlinks", async () => {
  await expect(privateDirectory(path.join(serverConfig.publicDir, "inner"))).rejects.toThrow(/separate/);
  vi.stubEnv("NOTES_VAULT_DIR", directory);
  await expect(privateDirectory()).rejects.toThrow(/separate/);
  vi.stubEnv("NOTES_VAULT_DIR", "");
  const alias = path.join(directory, "alias");
  await symlink(directory, alias, "dir");
  vi.stubEnv("NOTES_BACKUP_DIR", path.join(alias, "media"));
  await expect(privateDirectory()).rejects.toThrow(/separate/);
});

test("stages byte-exact originals, strips metadata, restores derivatives and checks backups", async () => {
  const data = await sharp({ create: { width: 600, height: 100, channels: 4, background: "#11223380" } })
    .withMetadata({ orientation: 6 }).png().toBuffer();
  const asset = await publish(data);
  expect(asset.digest).toBe(digest(data));
  expect(asset).toMatchObject({ width: 100, height: 600 });
  const thumb = await sharp(await variantBytes(asset, "thumb")).metadata();
  expect(thumb).toMatchObject({ width: 53, height: 320, hasAlpha: true, format: "webp" });
  expect(thumb.exif).toBeUndefined();
  const backup = path.join(directory, "backup");
  await backUpOriginals([asset], backup);
  const original = path.join(backup, asset.key, "original");
  expect(await readFile(original)).toEqual(data);
  await writeFile(original, "damaged backup");
  await backUpOriginals([asset], backup);
  expect(await readFile(original)).toEqual(data);
  expect(await reconcile([])).toMatchObject({ unreferenced: [asset.key] });
  vi.stubEnv("TTRPG_GALLERY_DIR", backup);
  expect((await reconcile([asset])).incomplete).toHaveLength(1);
  await variantBytes(asset, "thumb");
  await variantBytes(asset, "display");
  expect(await reconcile([asset])).toMatchObject({ incomplete: [], unreferenced: [] });
  await writeFile(path.join(backup, asset.key, "display"), "");
  expect((await variantBytes(asset, "display")).length).toBeGreaterThan(0);
  await writeFile(original, "corrupt");
  await expect(backUpOriginals([asset], backup)).rejects.toThrow(asset.key);
});

test("only accepts decoded still raster data", async () => {
  await expect(prepare(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg' width='8' height='8'/>")))
    .rejects.toMatchObject({ statusCode: 415 });
  await expect(prepare(Buffer.from("<html>Not an image"))).rejects.toMatchObject({ statusCode: 415 });
});

test("blocks local and special networks, including mapped addresses and Tailscale", () => {
  for (const address of ["127.0.0.1", "::1", "169.254.1.1", "100.100.100.100", "192.168.1.2", "fd7a:115c:a1e0::1", "::ffff:127.0.0.1"]) {
    expect(publicAddress(address)).toBe(false);
  }
  expect(publicAddress("1.1.1.1")).toBe(true);
  expect(publicAddress("2606:4700:4700::1111")).toBe(true);
});

test("cover imports share private originals across collections and survive restoring only the backup", async () => {
  const data = await sharp({ create: { width: 20, height: 15, channels: 3, background: "#f720aa" } }).png().toBuffer();
  const [first, second] = await Promise.all([importCover(data), importCover(data)]);
  expect(second).toEqual(first);
  const gallery = await publish(data);
  const backup = path.join(directory, "backup");
  // The collection could have been removed between the SQL snapshot and the media backup.
  await backUpOriginals([gallery], backup);
  vi.stubEnv("TTRPG_GALLERY_DIR", backup);
  const [cover] = (await reconcile([gallery])).unreferenced;
  expect(await readFile(path.join(backup, cover, "original"))).toEqual(data);
  expect(await importCover(data)).toBe(first);
  expect((await reconcile([{ key: cover, digest: digest(data) }])).incomplete).toEqual([]);
  await writeFile(path.join(backup, cover, "original"), "corrupt");
  await expect(importCover(data)).rejects.toThrow(/differs/);
});

test("a missing original does not prevent backing up later pictures", async () => {
  const bytes = await sharp({ create: { width: 3, height: 3, channels: 3, background: "#334455" } }).png().toBuffer();
  const lost = await publish(bytes);
  const good = await publish(bytes);
  await lost.discard();
  const backup = path.join(directory, "backup");
  await expect(backUpOriginals([lost, good], backup)).rejects.toThrow(lost.key);
  expect(await readFile(path.join(backup, good.key, "original"))).toEqual(bytes);
});
