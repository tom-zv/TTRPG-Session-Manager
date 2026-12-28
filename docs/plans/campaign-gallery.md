# Campaign Gallery implementation plan

**Status** · Implemented in the working tree · See [operation and deployment](../campaign-gallery.md) for the shipped behavior and cutover checks.

This plan records the design at checkout `6d73ff8a`. The implementation keeps the existing campaign watch owner for each role and listens for its acknowledgement in Gallery. The original design below proposed relocating both watches.

The first milestone is a GM clicking **Notify party** beside an image in Notes while a player is editing a character sheet. The player can open the art, zoom in, close it, continue editing and find it again tomorrow. A second player who was offline gets an unread badge. The entire journey works without a running encounter.

The release also includes private sharing, an immediate viewer, uploads and URL imports, curated albums, search, session history and retirement of the public `/images` route. No change to audio playback, encounter state, Compendium visibility or the contents of the Notes vault is required.

## 1. What ships

| Action | GM interaction | Player experience | Durable effect |
| --- | --- | --- | --- |
| Preview | Click the image itself | None | None |
| Prepare | Save or upload in Gallery | None, even inside a visible album | GM-only entry until shared |
| Notify party | One dedicated click beside the image | Prominent thumbnail, title if supplied, Open and Dismiss | Whole campaign, including absent and future members |
| Open now | Separate explicit action | Dismissible viewer above the current screen | Same as Notify party |
| Send privately | Start with an empty picker, select one or more members, choose Notify or Open now | Only selected members receive the new alert | Adds access for those members, preserves existing access |
| Add to gallery | Publish quietly | Available in Gallery with an unread badge, no interruption | Whole campaign |
| Hide from gallery | Withdraw the picture | Remove the card, banner and open viewer | End current player access, retain GM history |
| Make separate copy | Explicit action in Gallery | None | Independent, initially GM-only entry using the same stored bytes |

Party actions always mean the whole selected campaign, including after a private send. Show the destination and the label **Notify party** at the point of use. Never remember the previous private selection or ask for an extra confirmation when sharing with the party. Sending a private reminder about a public picture leaves its existing public access intact.

**One title per image.** Start blank and show “Image from the GM” as a fallback. Never derive a player title, accessible label, image URL or download name from filenames, note text, Markdown alt text, creature names or source URLs. Album names, titles, tags and session labels are player-facing. Label those fields accordingly in GM editing.

**One gallery per campaign.** Albums form a single nested tree shared by the GM and players. Only display paths to accessible pictures. Albums is the default view. Recent, Unfiled, Sessions and search are alternate ways to find the same images. Repeating an image adds a dated occurrence, irrespective of its position in the tree.

**Live delivery is transient.** Show only on a foreground client watching the selected campaign. No replay on login, wake, reconnect, account change or campaign switch. A newer banner replaces an older banner. A deliberate Open now may replace a live viewer. Never stack multiple forced viewers, redirect the player, or require the GM to clear the screen.

## 2. Delivery sequence

Each row is a reviewable change with a working checkpoint. Keep producer, shared contract, consumer and tests together for every new operation. Implement the first working path before adding the remaining ways to supply art.

| Step | Scope and dependencies | Done when |
| --- | --- | --- |
| 1 | Inventory legacy URLs, isolate private storage, set up the schema and test fixtures | A disposable environment can create and back up a private image without exposing any static file |
| 2 | Build canonical import, authorized reads, visibility queries, shares and unread state on step 1 | A GM and two players pass the private clue scenario over HTTP, including raw image access |
| 3 | Add campaign events, the player viewer, banner, unread badge, basic Gallery and Notes actions on step 2 | The opening journey works with no encounter. Test forced opening, hiding and private delivery too |
| 4 | Add global Share image, clipboard, drop, upload, direct URL and separate-copy actions using steps 2–3 | All sources reach the same share service. An import failure or retry cannot send an unintended alert |
| 5 | Finish nested albums, metadata, Recent, sessions and search on steps 2–3 | A GM reorganizes a weekend of reveals. Each player sees only their own history and folder paths |
| 6 | Retire public serving using step 1's inventory, verify legacy consumers, backup and restore, then run the release checks | Old URLs return a real 404, artwork still works where authorized and the integrated journeys pass |

Steps 4 and 5 can proceed independently after the first working path. The legacy retirement can land earlier once its compatibility checks pass. No step writes gallery files into the old public directory.

### First end-to-end change

Start with the five-day acceptance case in section 3. Build only the schema, import and sharing operations required to pass it before adding curation. Then connect a single Notes picture through the real socket and player shell. The basic Gallery can initially be one Unfiled grid. Keep that path working as each remaining control is added.

| Proposed location | Responsibility |
| --- | --- |
| `shared/DTO/gallery/types.ts`, `shared/domain/gallery/` | Wire types, shared limits, command validation and pure rules for dates, search and grouping |
| `server/src/api/gallery/gallery{Routes,Controller,Service,Model,Transformer}.ts` | HTTP boundary, transactions, scoped reads and explicit audience-specific DTOs |
| `server/src/api/gallery/{imageStore,urlPreview,galleryChanges}.ts` | Private files, isolated remote fetches and post-commit notifications |
| `client/src/pages/Gallery/api/`, `query/`, `hooks/` | Requests, cache keys, authorized blobs, mutations and the live event handler |
| `client/src/pages/Gallery/components/` | Gallery page, Share image panel, audience picker, action row, notification, viewer and curation controls. Place CSS modules beside each component |
| `client/src/pages/Gallery/index.ts` | Small integration surface for the app shell and Notes. Keep the heavy GM components behind lazy imports |
| `server/tests/integration/gallery/` | HTTP, database and Socket.IO cases sharing one disposable fixture |

Follow existing strict ESM imports with `.js` suffixes. Use the same sample request and fixtures from the first HTTP test when wiring the UI. Avoid a second implementation of the audience rules in React.

## 3. Storage and data model

### Keep the audio library independent

The [audio scanner](../../server/src/api/audio/files/fileScanner.ts) removes missing rows and pairs moves using names and durations. The [upload middleware](../../server/src/middleware/fileUpload.ts) resolves audio folders, and [folder edits](../../server/src/api/audio/folders/folderService.ts) can physically move whole directories. Those behaviors would let a disk operation alter a published clue.

Use private immutable files, with organization in MySQL. Reuse the pattern of staging a complete file and publishing it without overwriting an existing file from [publishAudioFile](../../server/src/api/audio/files/publishAudioFile.ts). Extract a small helper only if both callers share its behavior. Keep the audio tables, folder IDs, named lock, rescan logic and download workers unchanged. Reuse common selection and drag hooks on the client.

### Schema

Add `server/db/core/09_gallery.sql` to the [ordered create scripts](../../server/src/scripts/db/createScripts.ts). Use `CREATE TABLE IF NOT EXISTS` in dependency order, with no migration file. Use existing signed integer types for campaign and user foreign keys. Every gallery child must reference its parent within the same campaign. Use composite foreign keys backed by unique `(campaign_id, id)` keys. A cross-campaign album, image, session or recipient must fail even if its numeric ID exists.

| New table in core | Required columns and constraints | Main access pattern |
| --- | --- | --- |
| `gallery_assets` | ID, campaign, unique opaque storage key, source digest, MIME, byte count, dimensions, derivative version, created time. Unique `(campaign_id, digest)` | Exact source-byte match before resizing. Never deduplicate entries across campaigns |
| `gallery_albums` | ID, campaign, nullable parent, name, revision. Enforce unique sibling names including top level, using a normalized parent key for root | Read a tree by campaign. Serialize moves and reject cycles |
| `gallery_images` | ID, campaign, asset, nullable album, nullable title, validated tags JSON, created time, revision, visibility generation starting at 1. Canonical slot is 1 on the original and NULL for explicit copies. Unique `(campaign_id, asset_id, canonical_slot)` | One automatically matched entry per asset and multiple deliberate copies. NULL album means Unfiled |
| `gallery_sessions` | ID, campaign, name, revision | GM-created labels for regrouped occurrences. Unnamed dates need no rows |
| `gallery_shares` | Increasing ID, campaign, image, generation, GM, request UUID, normalized request digest, audience, mode, UTC time, table-local date, nullable session. Unique `(campaign_id, gm_id, request_id)` | Index by campaign/image/generation/ID, by campaign/date and by campaign/session. Preserve the original date when regrouping |
| `gallery_share_recipients` | Campaign, share, user. One row per privately targeted account. Primary key on all three, reverse index on campaign/user/share | Private history and current access. Party shares have zero recipient rows |
| `gallery_unread` | Campaign, user, image, latest unread share ID. Primary key on campaign/user/image. Reference the current campaign membership with cascade on removal and the share for this image | Count distinct unread images per viewer and acknowledge only the version seen |

Add a unique key on shares covering campaign, image and share ID for the unread reference. Recipient rows reference the historical share and user account. Check the locked membership at send time. Only unread rows cascade on removal from the roster. Explicit copies record the creating GM, source image and a nullable request UUID unique per GM and campaign so a retried copy creates one row. Check that the source of a retried copy matches the original command.

Use a consistent table time zone configured on the server. Record both the instant and the local calendar day at the time of sharing. Return calendar days as `YYYY-MM-DD` strings without client time zone conversion. Default to the host's configured time zone and log its resolved name. A later time zone change must leave previous session dates intact.

### One visibility rule

For a player, first require an active campaign and current membership. From that campaign select shares in the image's **current generation** where the audience is the party or the viewer is in that share's recipients. An image is visible if this set has at least one row. Use that same set for image bytes, history, latest activity, sessions, unread counts, album covers, tags and search. Build the visible paths by walking up from matching images. Do not send a full GM index to the player for local filtering.

The share and recipient rows serve as grants. This avoids maintaining a second access list that could drift from history. Hide increments the image generation, clears unread rows for the image and invalidates existing viewers. Earlier shares remain available to GMs. A future private share starts with only its own recipients. A later party share exposes only party occurrences and each player's own private occurrences in the current generation.

| Event for the same picture | Mira's history | Orin's history | Everyone else |
| --- | --- | --- | --- |
| Friday, privately to Mira | Friday | No picture | No picture |
| Saturday, privately to Orin | Friday, unchanged in Recent | Saturday | No picture |
| Sunday, Notify party | Friday and Sunday | Saturday and Sunday | Sunday only, including future members |
| Monday, hide | No picture | No picture | No picture |
| Tuesday, privately to Orin | No picture | Tuesday only | No picture |

**Proposed membership default.** Removal immediately blocks reads and drops unread rows. If the same account rejoins, restore its still-current grants without old unread alerts. Archive suspends all campaign access and restore follows the same visibility rule. Rejoining or restoring never creates a new projection.

## 4. Import and media lifecycle

**Private location.** Add `TTRPG_GALLERY_DIR` and `TTRPG_GALLERY_TIME_ZONE` to [server configuration](../../server/src/config/server-config.ts) and [the environment template](../../server/.env.example). Default to `server/private/gallery` and add that directory to [the ignore rules](../../.gitignore). Require an absolute path for an override. Verify the resolved location is separate from public files, the client build, the Notes vault and backup roots. Tests and UI sessions supply fresh temporary roots before loading the app.

**Proposed first-release limits.** Accept still PNG, JPEG, WebP and AVIF. Use a server image decoder such as `sharp` and verify its installation in the compiled production build and CI. Start with a 20 MiB source limit, 40 megapixels decoded, a 320 px thumbnail and a 2560 px display variant, preserving aspect ratio without upscaling. Test a detailed map on a phone before finalizing these limits. Reject unsupported animation explicitly, with a clear message. Existing Notes rendering keeps its own formats and limits.

1. The GM previews a local Blob. A direct URL goes through the GM-only URL preview route once. The server returns the validated raster bytes for that preview. On submission the client uploads that same Blob through the normal import route. This costs an extra transfer for URLs but makes preview and import identical without a second remote fetch or a persistent staging service.
2. Bound the raw request after authentication. Check the actual format, byte length, dimensions and successful decode. Hash the original bytes inside the campaign. Return the existing canonical entry on a match without overwriting its title, album, tags or audience. A changed file at the same path gets a new entry.
3. For a new asset, stage the original, thumbnail and display image in a unique directory on the destination filesystem. Apply orientation, strip embedded metadata from player variants, and preserve transparency. Publish the complete directory under a server-generated key before committing its SQL references. Do expensive work outside the database transaction.
4. Under the campaign lock, recheck access and the digest. Insert the asset and canonical image together, or return the winning row if another upload completed first. Clean up only this attempt's unused files. On an uncertain commit, verify the storage key before cleanup. A crash may leave unused bytes. Provide a read-only reconciliation report for missing, unreferenced and incomplete files. Never remove an image row because a scan failed.
5. A share references a ready image. Verify the thumbnail and display variant are readable before publishing. Regenerate missing derivatives from a verified original when possible. A failed import creates no share. If saving succeeded and sending failed, keep the prepared image and retry just the send. Existing grants remain unchanged.

**Direct URL policy.** Treat pasted text as a direct HTTP(S) image address. Permit public destinations only. Check the resolved address used for the connection and each redirect, including IPv6. Block loopback, private, link-local and Tailscale destinations to keep the GM's server from fetching local services. Bound redirects, time and streamed bytes. Send no application credentials, cookies or userinfo to the remote host. Reject HTML, SVG and mislabeled payloads. Avoid logging URL query strings. Offer Copy Image and paste when the source host refuses a download. No arbitrary webpage scraping or audio worker involvement.

## 5. HTTP and shared contracts

Place DTOs in `shared/DTO/gallery/types.ts`, validation and shared limits in `shared/domain/gallery/`, socket contracts in [campaign socket types](../../shared/sockets/campaigns/types.ts). Use distinct GM and player response types. A player item contains only its ID, safe title, tags, visible album, dimensions, viewer-visible dates and session references, latest visible share ID and unread state. GM responses can additionally expose preparation status, revisions, audience and recipient information. Omit paths, digests, raw URLs, other users' read state and hidden event metadata from player DTOs.

Mount `/api/campaigns/:campaignId/gallery` in [app.ts](../../server/src/app.ts) with a merged-params router. Keep `galleryRoutes → galleryController → galleryService → galleryModel` plus `galleryTransformer` under `server/src/api/gallery/`. Store filesystem and URL helpers beside the service. All SQL stays in model files on the caller's executor. Follow [Notes body parsing](../../server/src/api/notes/notesRoutes.ts) for raw uploads. Authenticate before reading large bodies, use `trimBodyStrings` on text commands, and pass typed failures through the existing error handler.

All paths below are relative to the gallery mount. Player reads always require active membership. GM operations require `userAuth()`, `requireGm` and an active campaign.

| Method and path | Caller | Contract |
| --- | --- | --- |
| `GET /summary` | Both | Unread count and newest visible share ID for reconnect and wake. No gallery-wide private activity counter |
| `GET /index` | Both | One consistent snapshot of the viewer's albums, image metadata and share dates/session labels, plus unread receipts. Load on Gallery entry. Keep bytes separate |
| `GET /images/:id` | Both | One authorized image and its visible history. Provide GM revision and audience only to the GM |
| `GET /images/:id/thumb` and `GET /images/:id/display` | Both | Authorize the image and requested variant on every request. Return safe raster bytes only, private no-store caching and a neutral filename |
| `GET /shares/:id` | Both | Resolve a still-visible event to a safe image summary and delivery mode. Check that specific event's audience even if the picture is now public |
| `PUT /read` | Player | Acknowledge bounded batches of `{ imageId, throughShareId }` for the signed-in account. Return updated summary |
| `POST /url-preview` | GM | JSON `{ url }` to validated image bytes. No gallery entry or signal |
| `POST /images` | GM | Raw image body. Return 201 for new or 200 for reused, including `imageId`, `revision` and `reused`. Starts unfiled when new |
| `PATCH /images/:id` | GM | Expected revision and changed title, tags or album. An explicit null clears the title or moves to Unfiled |
| `POST /images/:id/copies` | GM | Request UUID and source revision. Return a new, blank, unfiled, GM-only entry. Repeating the UUID returns that copy |
| `POST /shares` | GM | Command below. Return committed share ID, image ID, time, resulting GM revision and whether the request was a replay |
| `POST /images/:id/hide` | GM | Expected revision. Withdraw current grants and unread state together. A repeated hide of an already hidden image is harmless |
| `POST /albums`, `PATCH /albums/:id`, `DELETE /albums/:id` | GM | Create, rename, move or remove an empty album. Require an expected revision for edits and removal. Reject cycles, name collisions and nonempty removal |
| `POST /sessions`, `PATCH /sessions/:id`, `PUT /sessions/assign` | GM | Name a selected group of share IDs, rename a group, or move occurrences to a named group or null for automatic date grouping. Validate the entire selection and expected assignments atomically |

Use a discriminated command so a private share cannot fall back to the party when its recipient list is empty.

```ts
type ShareImage = {
  requestId: string
  imageId: number
  expectedRevision: number
} & (
  | { audience: "party", mode: "notify" | "open" | "quiet" }
  | { audience: "private", mode: "notify" | "open", userIds: number[] }
)
```

Reject ambiguous payloads, invalid IDs, empty private selections and unexpected party recipients. Deduplicate and sort recipient IDs. Reuse [campaign members](../../server/src/api/campaigns/campaignRoutes.ts) for the picker. Validate the live roster again at commit. If one person has left, reject the entire request and refresh the picker.

Return 401 for an invalid session, 403 for a player attempting a GM operation, 404 for inaccessible campaigns, images, shares or variants, 400 for invalid commands, 409 for conflicts, 413 for size limits and 415 for unsupported media. Use a specific retryable response for download or processing failures. No error may include a private source path.

### Transaction and retry rules

Use [withTransaction and withReadSnapshot](../../server/src/db.ts). Keep campaign reads and dependent visibility queries on one snapshot. Extend the [campaign model](../../server/src/api/campaigns/campaignModel.ts) with executor-aware active checks where necessary. Do not open independent pool reads in the middle of a locked write.

1. Generate one UUID per deliberate send. Keep it with the immutable request while pending. Disable duplicate presses. After a lost response, retry the same UUID and payload. Pressing Send again after success creates a new UUID.
2. Lock the active campaign row first, then applicable membership rows in user-ID order, then affected gallery rows in stable ID order. Keep this critical section short. Use the same campaign-first order for hide, curation and recipient changes. No encounter or PC-sheet locks are needed.
3. Check for the committed request before checking an outdated image revision. An identical retry returns its receipt without a second event, grant, unread change or broadcast. A reused UUID with a different command is a conflict. For a new request, check the image revision and the entire audience.
4. Insert the share in the current generation, insert private recipients when applicable, update the GM revision and upsert the latest unread row for each targeted current member. Quiet publication creates unread state too. Future members derive party access from history and start without unread rows. Commit before signaling.
5. On a read acknowledgement, validate the referenced share belongs to this image and viewer. Remove only that viewer's unread row if it is no newer than the acknowledged share. A stale tab cannot erase a later reveal. Ignore withdrawn items in a batch without losing acknowledgements of still-visible images. Refuse the whole operation after membership loss.

**Retry example.** The GM sends image 42 at revision 3. The server commits share 91 and revision 4 but the HTTP response is lost. The retry with the same UUID and revision 3 returns receipt 91. The GM refreshes the image before sending again. A new command at revision 4 produces a distinct occurrence. If another GM hid it in between, the stale new command receives 409 and the UI shows the latest state without automatically republishing it.

Read the index from one snapshot and return only visible occurrences. For a small tabletop group start with a compact metadata index and client-side search over that authorized result. Load thumbnails lazily. Measure a large seeded campaign before introducing pagination. Keep `/summary` and individual reveal reads independent of index size.

## 6. Live delivery and client state

### One watch for the selected campaign

The [server lifecycle handler](../../server/src/socket/namespaces/encounters/encounterLifecycleHandlers.ts) replaces an earlier campaign watch when another begins. Today the [player notice](../../client/src/components/OpenEncounterNotice/OpenEncounterNotice.tsx) and [GM campaign prep](../../client/src/pages/EncounterManager/components/EncounterManager.tsx) each own a watch for their role. Adding an independent Gallery watch could unsubscribe the live board when a page closes.

Move ownership into one component under `CampaignSelectionProvider` in [AppLayout](../../client/src/app/router.tsx). Refactor [watchCampaign](../../client/src/services/SocketService/namespaces/campaigns.ts) and [useCurrentEncounterWatch](../../client/src/hooks/useCurrentEncounterWatch.ts) together. Remove the two former subscriptions and retain encounter list, history, stats and reconnect refresh behavior. Keep the same authenticated `/encounter` socket and campaign room. No active encounter, board join, engine command or new namespace is involved.

| New server signal | Destination | Client behavior |
| --- | --- | --- |
| `campaign:galleryChanged` with `{ campaignId }` | Affected watchers and GMs, including other tabs of the reader for read changes | Refresh badge and invalidate visible data. Never open a viewer from this signal |
| `campaign:imageShared` with `{ campaignId, shareId }` | Only targeted players watching that campaign for a live send | Fetch the authorized occurrence, then present its notify or open mode if still eligible |

Send after commit using [encounterBroadcasts](../../server/src/socket/namespaces/encounters/encounterBroadcasts.ts) and a small service callback following [pcSheetChanges](../../server/src/api/pcSheets/pcSheetChanges.ts). The HTTP path also works without Socket.IO during tests. A broadcast failure leaves a committed share available on refresh. Never retry the write merely to redeliver a notification.

- Match both the watched campaign and the authenticated account. For this group, filter the campaign room's sockets by server-side identity and the affected user IDs. Exclude stale members. Never send private IDs, thumbnails, recipient lists or private change events to other players. Do not use the encounter-specific player rooms.
- For a new private share, invalidate only its targets and GMs, even if the image is already public. For a hide or metadata move, invalidate everyone whose view changed, including those who just lost access. Capture the old audience before withdrawing grants. For archive and membership removal, extend the existing [campaign change paths](../../server/src/api/campaigns/campaignController.ts) with a targeted refresh that clears old data on refusal.
- Distinguish a live event from synchronization. On initial watch, reconnect, page restore or return to visibility, start a new local generation and refresh summary. Use the newest visible share ID in that snapshot as the baseline. Ignore old or duplicate signals through that point. During synchronization retain only the newest live candidate newer than the baseline. Before presenting, recheck the active account, selected campaign, visibility, socket generation and latest candidate after each await. A wake must never force open an earlier picture.
- Discard late image responses after a newer reveal, dismissal, hide or scope change. On lost access, abort fetches, revoke object URLs and remove all corresponding cached data and UI immediately. An image-specific 404 clears that item. A confirmed campaign refusal also refreshes the campaign selector. Recover missed changes with a fresh read when Gallery opens.

### Query and component boundaries

Add `client/src/pages/Gallery/` with `api/`, `query/keys.ts`, `hooks/`, `services/` and `components/`. Expose a small public entry point for Notes, the shell and navigation. Keep the player notification listener light. Load the GM picker, uploader and album editor only for GMs. Avoid loading the full index just because the hidden page is mounted.

- Key summary, index, image and occurrence reads by account, role and campaign, then resource ID. Never put a bearer token in a key. Drop sensitive caches on session replacement, including a fresh login by the same account. Use [send and requestJson](../../client/src/api/request.ts) for transport, bearer headers for raw bodies and object URLs for protected image blobs. Abort and release unused blobs on change or unmount.
- [Queries stay fresh indefinitely](../../client/src/QueryProvider.tsx). Use [readAgain](../../client/src/api/query/useCampaignQueries.ts) to cancel stale in-flight reads before invalidating. Share, hide and membership changes affect the index, summary and open item. Curation affects the index and related detail. Read acknowledgements update summary and index. Refresh other tabs after commits. Use [overlappingWrites](../../client/src/api/query/overlappingWrites.ts) for competing metadata or album changes and revision conflicts for edits from another client.
- Acknowledge the exact image and share after the viewer successfully displays it. Dismissing a banner alone leaves it unread. Opening Gallery acknowledges the unread versions present in its first successful, visible index snapshot. Do not clear from a hidden mount, failed load or unbounded “mark everything now” request.

## 7. Player and GM interfaces

### Player shell and viewer

1. Register `/gallery`, a `gallery-page` section and the player route allowance in [router.tsx](../../client/src/app/router.tsx). Add a Gallery tab with a distinct-image unread count in [NavBar](../../client/src/components/NavBar/NavBar.tsx) for both roles, with the unread count only for players. Follow [page transitions](../../client/src/hooks/usePageTransition.ts). Include the new section in [Quick open return labels](../../client/src/components/QuickOpen/returnPlace.ts). Use the existing campaign chooser for an unresolved selection.
2. Mount the notification host outside individual pages. Show the current image's thumbnail, fallback or safe title, Open and Dismiss. Announce politely without stealing focus. Coordinate placement with the existing encounter notice. When a [Dialog](../../client/src/components/Dialog/Dialog.tsx) is open, provide a slot inside its topmost focus and pointer boundary. The dialog makes other body children inert. A higher z-index alone will leave an unusable button. Clicking the notice must never dismiss the underlying dialog.
3. Use a shared viewer for GM preview, Gallery and incoming images. Fit the whole image on open. Support touch pinch, pointer pan, accessible zoom/reset buttons, Escape and a persistent close target. Use the existing dialog stack and restore focus and scroll. Test sheet fields that save on blur. Opening art must not submit a form, discard a draft or send a combat action. If the image fails, offer Retry and Close. Never mark a failed display as read.

### Notes and Share image

1. Extend [AuthImage](../../client/src/pages/Notes/components/NoteMarkdown/AuthImage.tsx) and [NoteMarkdown](../../client/src/pages/Notes/components/NoteMarkdown/NoteMarkdown.tsx). Retain the Blob already read through the GM-only Notes asset endpoint while it is displayed. Keep its width, alt behavior and fallback intact. Click the picture for a GM preview. Put independent keyboard-accessible actions beside it. Keep link previews and inert embedded passages free of active send buttons. Handle images inside links without nesting interactive controls.
2. For external note art, use a captured Blob for both display and sharing. If the existing remote image cannot provide bytes, load a validated snapshot through URL preview before enabling its one-click action. Show that snapshot to the GM. Preserve the existing display fallback for non-importable images. Do not grant players access to vault routes or copy any note content into the gallery.
3. A single Notify party click runs import-or-reuse followed by the share command. Reuse the returned ID for repeated sends of the same loaded Blob in the same campaign. Keep a visible pending state and report the destination on success. Do not claim players have seen it. Capture the campaign at the start and cancel any unsent follow-up if the selection or login changes. Never redirect a pending send to a different campaign.
4. Add a GM toolbar **Share image** button and shortcut through the [keyboard provider](../../client/src/app/contexts/KeyboardShortcutsContext.tsx). Proposed chords are `g i` for Share image and `g a` for Gallery. Check collisions and help labels. Scope paste and drop to the panel. Image clipboard data wins over accompanying HTML or text. Plain text can be a direct URL. Pasting in Notes must still edit Notes. Provide a file chooser and use the existing drop hooks.
5. Show the selected campaign, full preview and the same audience controls. Pickers start empty and display the current campaign's members. Make the private choice explicit on the send button. Allow an optional title and destination album, never a required filing step. A matched entry keeps its existing metadata. Explain the match and offer a separate copy before applying different metadata. Editing a shared title changes it for everyone who can see that entry.

### Curating and browsing

- Desktop GM layout uses an album tree, responsive thumbnail grid and selection details. Reuse selection and drag hooks, with an equivalent Move action. Support creating, renaming and nesting albums, filing Unfiled images, editing tags and titles, previewing, sharing again, hiding and copying. Use `ConfirmDialog` for destructive choices. Reject nonempty album removal. No recursive removal of art.
- Player layout opens Albums first. Offer breadcrumbs and a touch-friendly album picker on phones. Keep Recent, Unfiled, Sessions and search accessible without hover. Display no empty private branches. A hidden or private image must never become an album cover for an unauthorized viewer.
- Sort Recent by each viewer's latest visible occurrence, once per image. Search the filtered title, tags, album path, original local date and assigned session name. In a session, show an image once even if sent several times and retain all visible occurrences in its details. Distinguish prepared-only images for GMs.
- In session editing, select occurrences across one or more days. Name a group, split it, merge groups or return occurrences to automatic date groups. A renaming or move must preserve actual timestamps, never send a fresh alert and never clear another user's unread state. Suppress groups with no matching visible occurrence.

## 8. Retire public `/images`

The [Express app](../../server/src/app.ts) reserves the retired path ahead of the production SPA fallback. [Vite](../../client/vite.config.ts) proxies that refusal. The inventory found only audio collection references. [Import the covers](../campaign-gallery.md#sound-manager-covers) and replace their URLs with the private, content-addressed GM URLs. Back up the old images and audio database before the change. Verify the originals and rendered copies before removing the old image directory. Do not create campaign entries or grant players access to audio covers.

## 9. Verification plan

Use colocated unit tests and a new `server/tests/integration/gallery/` suite. Reuse the [HTTP helpers](../../server/tests/support/http.ts), [real socket harness](../../server/tests/support/socket.ts) and [campaign archive fixtures](../../server/tests/integration/campaigns/campaignArchive.int.test.ts). Ensure [test environment setup](../../server/tests/support/env.ts) cannot inherit a real gallery or backup path. Use a separate temporary gallery per worker or fixture. Stub network responses and use small generated raster fixtures.

| Area | Required proof |
| --- | --- |
| Import | Equal bytes in different notes reuse one campaign image. Changed bytes, explicit copy and another campaign keep independent metadata and access. Concurrent identical imports return one canonical ID. Decode, disk and SQL failures leave no published broken links |
| URL preview | Valid direct image, redirect to disallowed address, oversized stream without a length, timeout, HTML masquerading as an image and a source changing after preview. No second remote request on send |
| Access | Run the five-day matrix in section 3. Check every list, search input, nested folder path, cover, session, badge, event detail, thumbnail and display request. Include unauthenticated, member, unrelated member, new member, removed member, archived and restored campaigns |
| Delivery | Test truly connected accounts with no encounter. Private targeting includes all eligible tabs for that account only. Duplicate UUID, lost response, concurrent hide, a recipient leaving, quiet publication and failed transaction yield the expected count of committed events and alerts |
| Synchronization | Switch campaigns mid-download, log in as another user, reconnect on a different page, wake a phone and dismiss while loading. Delay an old fetch until after a newer reveal. Confirm no stale overlay, replay, cache bleed or missed encounter change |
| Read state | Two unread sends of the same picture count once. Dismiss leaves it unread. Acknowledging an older share cannot clear a newer one. Two tabs converge. A future member has history and zero backlog |
| Curation | Reject cycles and duplicate names at root and below. Move a subtree with private pictures. Regroup an overnight session, split one day, merge two sessions and find a repeated image by all authorized dates. Check stale edits and no surprise alerts |
| Regression | Test [router behavior](../../client/src/app/router.test.tsx), [Notes rendering](../../client/src/pages/Notes/components/NoteMarkdown/NoteMarkdown.test.tsx), [dialog focus](../../client/src/components/Dialog/Dialog.test.tsx), current encounter notices, audio artwork, player disguises and the [production file fallback](../../server/tests/integration/harness/clientFiles.int.test.ts) |

### Integrated journey

Use the isolated UI session and synthetic accounts only. Extend [the seed](../../server/tests/support/uiSeed.ts) with a second player, an additional campaign without a running encounter, two notes referencing the same picture and one prepared GM-only image. Keep these fixtures separate from real media and the real vault.

1. Start on the GM's Notes and a player's partially edited sheet in the campaign without combat. Notify the party from the note. The player opens the thumbnail, zooms, closes, finishes the edit and reloads. Verify the saved edit and one gallery card. Repeat with Open now and an existing dialog.
2. Put the second phone in the background. Share a pasted clue privately to the first player. Switch to the second account and check the hidden path, count and search results. Send it privately to the second player while away. After wake, verify the badge and absence of a replay. Publish to everyone from Notes and verify each account's own history.
3. Hide while the image is open, then share privately again. Revoke membership and archive the campaign. Verify that direct requests fail, open views clear and switching campaigns reveals no old art.
4. Import a URL, change its remote content, file the original, name and combine sessions, sign out and return to Gallery. Confirm the image bytes, title, album, dates and visibility persist. Repeat a share after an intentionally lost response.
5. Record initial state, actions, persisted outcomes and gaps separately from desktop and phone layout checks. Check narrow portrait and landscape screens, touch targets, keyboard dismissal, zoom, simultaneous encounter notices and long titles. Measure click-to-banner and click-to-first-display with prepared art and a cold import separately. Stop the isolated session and verify teardown.

### Commands from the repository root

Run focused checks as each slice lands. The following paths include the planned new test locations.

```sh
npm test -- shared/domain/gallery server/src/api/gallery client/src/pages/Gallery
npm test -- client/src/app/router.test.tsx client/src/pages/Notes client/src/components/Dialog
npm run test:int -- server/tests/integration/gallery server/tests/integration/campaigns
npm run lint:all
npx tsc --noEmit -p server
npx tsc --noEmit -p client
npm test
npm run test:int
npm run build:all
```

Use the repository's isolated UI wrapper where available. The [underlying UI session](../../server/tests/support/uiSession.ts) provisions temporary MySQL, files and an API. Keep the shared database on port 3307 out of ordinary integration runs. Any separate use of that port requires the repository lock. Record results and remaining gaps with the integrated revision.

## 10. Rollout and recovery

- [x] Run the read-only legacy inventory before and after applying the additive Gallery schema. Verify the seven tables, 53 columns, indexes and 15 foreign keys. The two inventories matched.
- [ ] Confirm the target checkout's media and membership rules and verify the configured storage root, time zone, decoder and available space.
- [ ] Back up the existing schemas and legacy files. Import the referenced covers and update the collection URLs. Check the results against the inventory.
- [ ] Back up immutable originals alongside database metadata. The [automatic backup](../../server/src/services/dataBackup/automaticBackup.ts) verifies media before publishing the SQL dump. Take the SQL snapshot first, then copy the published originals to a private backup location and verify each referenced key and digest. Keep originals through the retention period of every referencing backup. Regenerate derived images on restore. Give incomplete file backups a distinct failure state.
- [ ] Rehearse restoration in an isolated database and directory. Verify one image shared with the whole party, one hidden image, one private image and a separate copy. Confirm denied reads as well as successful reads. Treat `core` resets as destructive to gallery history even when image files survive.
- [ ] Deploy matching server, shared contracts and client. Complete the legacy cutover, run the integrated journey and inspect import failures, missing files, stale client behavior and delivery latency.
- [ ] If rollback is necessary, disable gallery writes and live sends, retain its tables and private files, and revert the UI/API together. Retain the legacy route refusal in the rollback build. Do not restore public static serving or delete gallery data as a shortcut.
