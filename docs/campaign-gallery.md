# Campaign Gallery

## Running a session

Select a campaign in the navigation bar. **Notify party** beside an image in Notes shares it with everyone who belongs to that campaign, including players who join later. Clicking the picture only previews it. Use **Open now** for a dismissible viewer over the player's current screen.

**Send privately** always starts with an empty list. Selecting someone adds access. Other players keep whatever access they already had. A private reminder leaves a previously public picture public. The next **Notify party** still goes to the whole party.

Open **Share image** with **G then I**. Paste a copied picture or a public direct image URL, choose a file, or drop one into the panel. Review the preview and campaign before sending. Use **Prepare only** to save new art for the GM, or **Add to gallery** to publish to the whole campaign without a live interruption.

- Accepted files are still PNG, JPEG, WebP and AVIF, up to 20 MiB and 40 megapixels. A URL import uses a single download. When a host refuses the request, copy the picture and paste it.
- The same bytes in the same campaign resolve to one image. A match keeps the existing metadata and visibility. **Make separate copy** creates an independent, unfiled GM-only entry with blank details.
- **Hide from gallery** ends access for everyone, including private recipients. The GM keeps the history. Sharing again starts a fresh player history. Hiding cannot recall a copy someone already saved.
- **G then A** opens Gallery. Clicking artwork opens the viewer. The caption opens details. Edit player-facing titles and tags there, drag an image to an album, or use **Move to** and **Save details**. Use spoiler-safe names for albums and sessions too.
- **Sessions** groups shares by the table's calendar day. **Organize sessions** can combine individual reveals across dates, split an evening into groups or return items to date grouping. The original dates always remain searchable.
- An unread badge counts distinct pictures. Opening a picture or opening Gallery acknowledges the versions shown. Dismissing a banner leaves the image unread. Returning to the foreground synchronizes the badge without replaying old interruptions.

## Storage and access

Album moves change records in the core database. Files stay in private, immutable directories, independent of audio folder moves and library scans. Exact matches are scoped to a single campaign. Separate copies share their original bytes but have independent titles, albums, access and history.

Every thumbnail and display request checks campaign access and the current grants. Removing a member revokes access and drops their unread rows. Rejoining restores currently applicable party and private shares without an unread backlog. Archiving suspends access until the campaign is restored.

Gallery uses the existing selected campaign watch on the encounter socket. The GM and player shells each have one watch owner. Reconnecting refreshes the gallery and badge without joining an encounter.

## Deployment

1. Install dependencies using the repository's normal install commands. The server uses the native Sharp package. Keep platform-specific optional dependencies enabled.
2. Review the [server environment template](../server/.env.example). Set `TTRPG_GALLERY_DIR` to an absolute private path, or leave it unset to use `server/private/gallery`. Keep it outside public files, client builds, Notes and backup directories. Set `TTRPG_GALLERY_TIME_ZONE` to the table's IANA zone if it differs from the server. Previous dates retain their original calendar day.
3. Back up the schemas and media. Apply the additive [core create script](../server/db/core/09_gallery.sql) by hand. New installs pick it up in the ordered schema build. Deploy matching client and server builds.
4. Verify private and party shares with test accounts. A prepared image stays invisible to players. Run `npm --prefix server run gallery:audit` to check stored originals, checksums and previews.

### Sound Manager covers

Run `npm --prefix server run audio:import-cover -- /absolute/path/to/picture.jpg` to import cover art. Paste the printed `/audio/covers/…webp` URL into **Image path** on the collection. Identical bytes give the same URL. Existing external URLs still work.

Covers use the same private storage, display conversion and backup as Gallery. They belong to the global audio library. Only a GM with a live audio cookie can load them. Importing a cover creates no campaign entry, share or notification. The former `/images` path always returns 404. There is no second cover directory or fallback to old filenames.

## Backup and restore

The [automatic backup](../server/src/services/dataBackup/automaticBackup.ts) dumps the databases, then verifies or saves each immutable original in `server/db/backups/auto/gallery-originals/<key>/original` before completing the SQL file. A damaged backup is repaired from a verified live original. If the media backup fails, the database dump goes into `auto/sql-only/` and the set stays incomplete. Check `npm run db:status` and repair missing originals. While the database-only dump is at most 24 hours old, startup and hourly checks retry just the pictures. A successful retry starts a fresh full backup immediately.

The server applies the [retention rules](../README) separately to complete and database-only dumps. Originals are shared between sets and intentionally retained when old dumps expire. Copy `gallery-originals/` alongside the SQL sets for off-host recovery. Manual SQL-only backups require a separate copy of the gallery directory after the database snapshot.

Restore the matching SQL set in isolation. Copy the contents of `gallery-originals` into a fresh private gallery root, keeping the key directories. A manual media backup can be restored directly. Run the audit. Missing derivatives alone are expected after an originals-only restore. Viewing a picture regenerates the requested size from the verified original. Sharing regenerates both sizes. Running the cover import again on its original restores both cover sizes. Investigate any missing original or checksum mismatch against a previous backup. Audit again after the images have been read.

The audit never deletes a file or a row. Unreferenced directories can belong to older backups or an interrupted import. Retain the original files through the lifetime of every referencing SQL set. Resetting the core schema loses the album tree, shares, permissions and image references.

See the [design and implementation plan](plans/campaign-gallery.md) for the audience matrix and acceptance cases.

## Verification in isolation

Set `TTRPG_UI_GALLERY=1` when starting an isolated [UI session](../server/tests/support/uiSession.ts). The [seed](../server/tests/support/uiSeed.ts) adds **Gallery Table**, two players, a GM-only picture and two notes containing the same art. The table has no current encounter.

### Session workflow

- A player started a character sheet draft. The GM clicked the image in **Inn** to preview, then used **Notify party** and **Open now**. The player zoomed, dismissed both views and finished editing. Reloading preserved the edit. Opening **Harbor** and sharing the same bytes added to the original image's history.
- The GM filed the image in an album, added a title and grouped occurrences into a named session. Player search found one picture by that name. A private clipboard image was absent from the other player's index and its display request returned 404.
- Dropping the HTTP response after a committed send and retrying produced one occurrence. Repeating this with **Make separate copy** kept the original private and produced one independent copy. Dismissing left one unread picture. Quiet publication preserved that count and sent no banner.
- Hiding closed the player's viewer. Sharing privately again opened the picture for the intended player with one new occurrence and no earlier history.
- Restoring a disposable SQL backup with only immutable originals recovered visible history, denied access to hidden art and regenerated missing display files and thumbnails. The audit then reported no incomplete files.

### Layout and limits of these checks

The desktop panel and player layouts fit at 1350 × 850, 390 × 844 and 740 × 360. The narrow phone check measured a 44-pixel search input and no horizontal page overflow. These checks used Chromium with emulated touch. Backgrounding was simulated through document visibility. URL download tests used controlled network responses. Real device wake, third-party hosts and display of the target installation’s own covers remain deployment checks.
