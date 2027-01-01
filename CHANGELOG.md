# Changelog

All notable changes to PhotoX. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/) (0.x: anything may still change).

When updating, read the **Upgrade notes** of every version you skip.

## [Unreleased]
The Create tab comes alive: collages, highlight videos, animations, cinematic photos and remixes, all made on your own server.

### Added
- **Collage**: pick 2 to 9 photos, choose a layout (the preview shows exactly what will be saved; tap two photos to swap them) and a white or black background. Saved as a 2400 px JPEG, each photo cropped around what matters most in it.
- **Highlight video**: suggestions for the people, places and Smart search subjects with the most photos, and last month (the server picks up to 30 of the best shots), or 3 to 50 photos you choose. Then a title and the music: Calm, Upbeat or none. Ken Burns zooms, crossfades, a title card and music generated on the server; 1080p H.264 with the GPU encoder when video conversion uses one.
- **Animation**: bursts (3 to 20 shots taken seconds apart) are suggested; each becomes a short forward-and-back loop.
- **Cinematic photo**: a depth model gives one still a slow 3D camera push.
- **Remix**: Pencil sketch and Watercolor (classic filters, always available), Ink, Anime and Dreamy (small AnimeGAN style models).
- **Progress screen**: every creation shows what the server is doing and how far along it is, then opens the result in the viewer. Closing it doesn't stop anything; the creation lands in Photos anyway. A failure shows the reason and **Try again**.
- **Photo picker limits**: the pick grid knows how many photos a creation needs (and at most how many), leaves videos out, and with a single pick a tap swaps the photo.
- API: `GET /api/create/options`, `GET /api/create/suggestions`, `POST /api/create/collage|movie|animation|cinematic|remix` (202 with a job id), `GET /api/create/jobs/{id}`; admin `GET /api/admin/create` and `POST /api/admin/create/download`. Creations run on a new one-worker `create` job lane, and each person can have at most four waiting (429 after that).
- Admin > Maps, people & sharing: a **Creations** card with **Let people make creations** (on by default) and **AI creations** (off by default; switching it on downloads the four models, about 49 MB, all Apache-2.0 and checksum-verified).
- `PHOTOX_CREATE_ENGINE=fake` swaps the AI models for a tiny test engine (used by the smoke test).
- **Admin: move photos to another person.** Admin > Users > **Move photos to someone** lists an account's photos and videos by file name, type, date and size only (no thumbnails; an admin still can't see anyone's photos), with search and a photos/videos filter. Tick up to 500 and pick the new owner (never your own account, so this can't be used to see someone's photos, and not a disabled one). Nothing on disk is copied. Dates, places, favorites and edits come along, a Live Photo's video moves with its photo, and the move is refused as a whole if it would put the new owner over their storage limit. Albums, shared links and face names stay with the old owner. Locked folder and Trash items, items already theirs and files they already have are skipped, with the reason shown. API: `GET /api/admin/users/{id}/items`, `POST /api/admin/transfer`; audited as `admin.user.items_listed` and `admin.assets.transferred`.

### Changed
- The Create tab's tiles are all live now (the "Soon" badges are gone); **Memory** is replaced by **Remix**. A tile that can't be used on this server says **Off** (or **Getting ready** while models download).
- The server image now includes the DejaVu fonts, for movie title cards.
- **Duo: two tabs instead of one mixed timeline.** While a Duo is active, Photos (web and phone app) has a **Me** tab (your own library, with memories; the default) and a tab with your partner's first name (what they share, read-only; select to **Save to my library**). The web **Both / Mine / Partner's** switch is gone. A file you both have now shows in both tabs, each in its owner's library, and is still stored once. The Explore **Whose** filter says **Me** and the partner's first name. API: `who=partner` now includes files you also have.
- **Import cleanup after 7 days.** Parts of an import that was never started are deleted 7 days after their last upload. After a failed or cancelled import the uploaded parts are deleted 7 days after it ended, but the import, its summary and CSV are kept; starting it again then says to upload the parts again (409 `PARTS_REMOVED`).

### Upgrade notes
- Nothing to do. AI creations stay off until an admin switches them on; on a server with no outbound access, copy the four model files into `data/models/create/` by hand (names, sizes and sources are listed on the Creations card).

## [0.9.0] - 2026-12-31
The phone app grows up: automatic backup of the camera roll, a Google Photos-style look (floating glass navigation, a tighter grid with big highlight tiles, SF Pro on iPhone) and video tiles that play a few silent seconds as you scroll.

### Added
- **Automatic backup in the phone app** (Android and iPhone). Pick the albums to back up, Wi-Fi only or also on mobile data, and whether to include videos; it asks for photo access, uploads new items in resumable pieces (large videos survive a dropped connection), skips anything the server already has, and shows progress in the Photos bar and on a new Backup screen. It runs while the app is open and picks up where it left off; there is no OS background task yet, so keep the app open for a first big backup.
- **Preview clips.** The server makes a 3-second silent H.264 clip (320 px on the short side) of every video and Live Photo motion, right after upload and, for existing libraries, once in the background at low priority (newest first, one at a time). Served at `GET /api/assets/{id}/clip`; `Asset` and `TimelineAsset` have a new `hasClip` flag (for a Live Photo in the timeline it means its motion half has one). A clip that fails is tried once more before the video is marked as having none; merging duplicate files keeps whichever copy's clip exists. HDR clips are tone mapped with the admin's tone-map setting.
- **Autoplay in the phone app.** Big tiles play their clip muted and looping, at most two at a time, only when mostly on screen, never while flinging, in the viewer's background or with reduce-motion on. Setting in the account sheet: **On Wi-Fi only** (default), **Always**, **Off**. A clip that won't open (slow network) is skipped for 30 s, then longer each time, instead of for the rest of the session.

### Changed
- **New navigation in the phone app**: a floating frosted pill with Photos, Collections and Create, and a separate round search button. **Collections** holds Favorites, Places, Shared links, Archive, Locked folder, Trash, People and albums; **Create** starts a new album (collage, highlight video, animation and more are marked "coming soon").
- **Grid**: 2 px gaps, 4 columns by default (scales with screen width), square tiles with 2x2 highlight tiles for videos and favorites, a month pill on the fast-scroll handle, and taller memory cards with big titles that scroll edge to edge.
- **Photos top, Google style**: no title bar any more. Photos run under the status bar with just two frosted controls floating over them, as in Google Photos: the month you are looking at, centred, and a ••• menu on the right that holds your account, backup status and the grid options. **Tap the month** (or a month title in the grid) to select every photo of that month; tap again to unselect. Tapping the Photos tab again scrolls to the top.
- **Grid menu** (•••): **Show dates** (a header per day; off by default, so a day with one photo no longer leaves a mostly empty row), **Feature photos** (the 2x2 tiles), and the layout: Large, Comfortable, Compact or Months. Remembered on the device and used by every photo grid.
- **Selection mode**: a floating "N selected" pill with a close button at the top (with the month select-all next to it), and a frosted action bar in place of the nav with Share, Add to, Delete, Favorite and More. Selected photos shrink only slightly with a blue check, so the grid stays dense.
- The nav pill and the top controls copy Google Photos' measurements and colours: dark grey glass, a navy capsule behind the current tab, regular-weight (not bold) labels.
- **Type**: SF Pro on iPhone, tuned Inter on Android, with tighter large headlines.

### Fixed
- On Android phones with the 3-button navigation bar the bottom nav and the selection action bar sat partly under a solid black system bar (the selection labels were hidden). The system bars are now transparent and both bars float just above the buttons.
- The phone app's nav labels used the platform font instead of Inter on Android.

### Upgrade notes
- One database migration (`0009_preview_clips`, a new `clip_path` column on `assets`) runs on start. After it, a background job queues a clip for every existing video; on a 20k-item library with a few thousand videos expect it to take a while at one clip at a time. It needs ffmpeg (already in the standard image).
- Update the server before (or together with) the phone app; the app works with an older server but nothing autoplays.

## [0.8.0] - 2026-12-31
Smart search: find photos by what is in them (`beach`, `food`, `screenshots`, `dog`), fully local and opt-in. The Duplicates page uses the same model to catch edited copies, crops and bursts that the fingerprint missed.

### Added
- **Smart search** (Admin > Maps, people & sharing > Smart search, off by default). Uses OpenAI's CLIP ViT-B/32 (MIT) through ONNX Runtime on this server; the model (about 420 MB) is downloaded once from a pinned commit and checked against its SHA-256. The library is indexed in the background at the lowest priority (roughly 10 photos a second on a Ryzen 5 CPU) and new uploads as they arrive. Explore keeps its word matches first and adds content matches after them, best first; the result count says when content matches are included. A single word with a digit (`IMG_1234`, `2019`) skips the model. Vectors are encrypted at rest with a new vault subkey, Locked folder photos are never indexed (locking deletes the vector), and content search only covers your own photos and a Duo partner's. Admin status shows progress, the model files, and whether it runs on the CPU or the GPU; **Index missing photos** and **Delete all Smart search data** are next to it.
- Optional **Use the NVIDIA GPU** switch for Smart search. It only takes effect on an image built with CUDA support for ONNX Runtime (the standard image is CPU-only); otherwise it falls back to the CPU and says why.

### Changed
- **Smarter duplicates.** With Smart search on, the Duplicates page merges the fingerprint groups with look-alikes found by the model: cropped, brightened or filtered copies (which the fingerprint scores as different) at every level, and burst shots taken minutes apart at the "Similar shots" level. The page says when this is in use.
- `GET /api/search` and `GET /api/duplicates` return a new `smart` flag.
- **Index missing photos** also retries a failed model download, and a permission error says how to fix it (`chown 1000:1000` on the models folder).

### Upgrade notes
- One database migration (`0008_smart_search`, a new `asset_embeddings` table) runs on start. Nothing changes until an admin switches Smart search on.

## [0.7.2] - 2026-12-31
Fixes the video quality menu overlapping the top toolbar, Live Photos (and most iPhone videos) being forced onto the slower converted stream even though the browser could play the original fine, and tidies up when "optimal" conversion is actually needed.

### Fixed
- **iPhone (HEVC) video played the converted stream instead of the original even on a fast connection**, including Live Photos. The browser's own `canPlayType`/`MediaSource.isTypeSupported` check is known to answer "no" for HEVC even where it actually plays (an OS codec pack, Safari, most phones), so PhotoX trusted a false negative and streamed instead. It now tries the original first for HEVC and only falls back if playback genuinely fails or stalls, the same way it already recovers from other failures. A missing or unusual audio codec no longer blanks out the whole check either.
- **"Pair Live Photos" / "optimal" conversion no longer treats a codec alone as a reason to force the stream.** `policy: optimal` forces the converted stream only when a video is above the admin's resolution or bitrate cap; whether a browser can decode the codec is left to the viewer, same as above.
- **Video quality menu overlapped the viewer's top toolbar** (back, favorite, download, etc.), making both hard to read or tap. It now sits below the toolbar in the main viewer.
- **Live Photos actually never showed, even though the clip loaded (visible in the browser's Network tab).** The motion clip's player `div` carried both `relative` (its own default) and `absolute` (to overlay the photo) at once; Tailwind always resolves that fight in favor of `relative` regardless of class order, so the clip stayed in normal document flow, sized to nothing, instead of covering the photo. It now drops its own `relative` when the caller already positions it.

## [0.7.1] - 2026-12-30
Live Photos from recent iPhones pair up again, 4K/120 fps HDR iPhone videos stream on the GPU instead of every CPU core, and the photo Info panel is laid out like Google Photos with a map and a Live Photo play button.

### Added
- Web viewer: a **Play Live Photo** button in the top bar (the circle-play icon) plays the motion once; press it again to stop. Press and hold on the photo still works. The clip goes through the normal video player, so an iPhone HEVC clip a browser can't decode plays from the converted stream instead of failing silently.
- **Info panel redesign** (web and mobile): description, the **Albums** the item is in (cover, item count, date span), then Details: date ("Dec 30" / "Today, 8:38 PM GMT-08:00", pencil to edit), camera ("Apple iPhone 16 Pro" / "ƒ/1.78  1/30  6.765mm  ISO1000"), file ("24.5MP  4284 × 5712  Live Photo", or resolution, fps and length for videos), upload date, size on the server, place, and a small map with a pin (same tiles as the Map page; hidden when the map is turned off). `GET /api/assets/{id}` now returns `albums[].coverAssetId/assetCount/startDate/endDate` and `fps`.
- Admin > Jobs > Maintenance: **Pair Live Photos** re-reads iPhone photo details and pairs Live Photos again.
- Mobile: the LIVE chip falls back to the converted stream when the phone can't open the clip as stored.

### Fixed
- **iPhone photos from iOS 18 on were stored without any EXIF**: no date, camera, GPS or Live Photo id. Their HEIC header (`ftyp` box) is longer than the EXIF reader accepted, so it gave up on the whole file. PhotoX now shortens that header in memory before reading (offsets unchanged, the file is never modified). Imported photos fell back to the Google Takeout time, which is UTC, so they could sit up to a day off in the timeline.
- **Only a few Live Photos paired after an import.** Pairing needs the Live Photo id from the still, which the bug above hid. Pairing also matches same-name files (IMG_0759.HEIC + IMG_0759.MP4) whose times differ by whole time-zone hours, the right half is looked at first when many photos share the same second (bursts), and the motion half of a Takeout import is no longer added to albums on its own.
- **4K 120 fps HDR iPhone videos used every CPU thread while streaming on an NVIDIA GPU.** Rotated or HDR video was decoded and scaled on the CPU at full frame rate. Now NVDEC decodes, `scale_cuda` scales on the GPU, and only the small frame is rotated and tone-mapped on the CPU. The stream is capped at 60 fps (30 fps for HDR and below 1080p), applied first in every chain. If GPU decoding fails the next plan ("CPU decode, GPU encode") takes over by itself.
- Two qualities of the same video converting at once for one viewer (for example 1080p and 720p after the player switched). Starting a quality now stops that viewer's other conversions of the same video.

### Upgrade notes
- Nothing to do. On first start PhotoX reads the EXIF of HEIC/HEIF/AVIF photos stored without any, fixes their date, camera and place, then pairs Live Photos across the library (Admin > Jobs shows **Read photo details again** and **Pair Live Photos**). Photos whose date you changed by hand are re-dated from the EXIF only if the EXIF has a date.

## [0.7.0] - 2026-12-30
Videos are no longer converted at upload. The original plays as it is, and a converted stream is made only while someone watches a video their device can't play or their connection can't carry. Plus live CPU, RAM and GPU usage in the admin panel, faster uploads and a one-command updater.

### Added
- **Convert while watching (HLS).** `GET /api/assets/{id}/playback` says whether the original will play and which converted qualities exist; `/api/assets/{id}/stream/master.m3u8` and `/stream/{q}/{n}.ts` serve a stream that ffmpeg makes on demand in 4-second pieces, starting where the viewer is (seeking ahead restarts the converter there). Up to four qualities (the target resolution and lower ones down to 360p), always H.264 + AAC. Nothing is written to disk: pieces live in the RAM tmpfs and are removed when nobody watches. Each viewer gets their own conversion, a video that fails to convert is not retried for a minute, and at most two conversions above **Parallel conversions** run at once. The same routes exist under `/api/shared/{token}/...` for shared links.
  - Web: a new video player picks the original when the browser can decode it and the connection is fine, otherwise the stream (hls.js, or native HLS on Safari). It switches to the stream by itself if the original fails or stalls for 7 seconds, keeping the position. A gear menu offers Auto, Original or a fixed quality, remembered per browser.
  - Mobile: the viewer and Memories ask the same endpoint, play the original when allowed and fall back to the stream if the phone can't open it or it stalls.
- **Live usage** on Admin > Overview, refreshed every 2 seconds while the page is open: CPU (total, every thread, temperature, load), RAM (used, PhotoX itself, the whole container, swap), every GPU PhotoX can see (NVIDIA through `nvidia-smi`: load, encoder, decoder, VRAM, temperature, watts; AMD and Intel through sysfs: load, VRAM, temperature) with 2-minute history lines, and the videos converting right now. API: `GET /api/admin/metrics`.
- **`update.sh`**: one command to update. Run it from a newly copied PhotoX folder, give it a folder, `.tar.gz`, `.zip` or URL, or let it `git pull` a git checkout. It copies `.env` aside, keeps the previous version under `/var/backups/photox-app/` (last 3), shows the upgrade notes of the versions in between, rebuilds, restarts, waits until PhotoX runs and removes old images. `--rollback` puts the previous version back. See README step 15.
- Admin > Video & GPU: **Delete converted copies** removes the converted files older versions made at upload (the originals stay) and frees their space.
- `deploy/compose.nvidia.yml`: passes an NVIDIA GPU into the container for NVENC/NVDEC (`docker-compose.yml` on its own only wires up `/dev/dri` for VAAPI, so an NVIDIA card was never reachable from inside the container even with the driver and toolkit installed on the host). Add it to `COMPOSE_FILE` in `.env`; see README step 7.
- `uninstall.sh`: removes what install.sh installed (containers, images, the app folder, `/etc/photox`, helpers, systemd units, Docker drop-ins, Caddy firewall rules, Tailscale serve) and never touches the photo folder, its drives or their fstab/crypttab/mdadm entries. Keeps a root-only copy of `.env` for a reinstall unless told not to; undoing the server hardening and removing Tailscale or Docker are asked separately and default to no. `--dry-run` shows the plan without changing anything. See README step 18.
- **People (face grouping)**, opt-in and entirely local. An admin switches it on in Admin > Maps, people & sharing; until then nothing is detected, no model is downloaded and the People pages say so.
  - Two permissively licensed models run on the CPU through ONNX Runtime: [YuNet](https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet) (MIT) finds faces, [SFace](https://github.com/opencv/opencv_zoo/tree/main/models/face_recognition_sface) (Apache-2.0) describes them. They are fetched once from pinned OpenCV Zoo URLs, checked against their published SHA-256 and kept in `data/models/`; a server with no outbound access can have them placed there by hand. Neither file is committed.
  - Pipeline: a `faces.detect` job per photo reads the **stored preview** (never the original, never an edit), keeps faces scoring 0.9 or better and at least 40 px, aligns each one to 112x112 with its five landmarks, embeds it and L2-normalises. A clear match joins that person at once; the rest wait for a `faces.cluster` pass that needs at least three alike before it invents a person. Two named people are never merged automatically, and a correction is remembered so nothing puts a face back where someone took it out.
  - Face descriptors are encrypted at rest under their own vault subkey, face crops follow the normal derivative encryption, **Locked folder photos are never looked at**, and people belong to one account - a Duo partner's photos are never grouped into your People. Trashing, deleting, locking or reprocessing a photo takes its faces with it.
  - One worker at the lowest priority, so a Ryzen 5 3400G keeps thumbnailing and transcoding first. Switching the feature off pauses the sweep and releases the models; **Delete all face data** removes every person, face, crop and model file.
  - API: `/api/people` (list, get, rename, hide, set cover, merge, their photos), `/api/assets/{id}/faces`, `/api/faces/{id}/thumbnail`, `/api/faces/{id}/person` (assign or remove), plus `GET/POST /api/admin/faces*` for status, rescan and delete-all. `GET /api/search` takes a `person` filter and matches people's names, and `/api/search/suggestions` lists named people.
  - Web: a People row on Explore, a People grid, a person page with an inline name, merge, hide and change-cover, hidden people on request, and **People in this photo** chips in the viewer's info panel.
  - Mobile: the same People row on Search, the people grid, a person page (rename, merge, hide) and the info-sheet chips.
- Privacy Policy and Terms of Service at `/privacy` and `/terms`: public, script-free pages written for a self-hosted server (who holds the data, what is stored, encryption, sharing, retention, account deletion, children, face data, and the minimum terms Apple asks for in a custom licence). One source, `shared/legal.json`, feeds the server pages and the copy bundled in the mobile app. Admin > General > "Privacy Policy and Terms" sets who runs the server and a privacy contact email; `GET /api/legal` returns them (public).
- Every sign-in, invite and setup screen now says "By continuing, you agree to our Privacy Policy and Terms of Service" and links to both. The sign-in title is "Welcome to PhotoX".
- The Flutter app reads the Privacy Policy and Terms in the app itself, from a copy of `shared/legal.json` bundled as an asset (`bun mobile/tool/sync_legal.ts`, with a test that fails if the two drift apart), so they are there before the app knows a server and with no network. Who runs the server fills in the `{{operator}}`/`{{contact}}` placeholders from `GET /api/legal`, falling back to "the owner of your PhotoX server"; the connect, sign-in and setup screens link to both documents, as does the account sheet.
- **Import from Google Photos and iCloud** (Upload menu, or `/import`). Google closed library API access to third parties in March 2025 and Apple never had one, so an import is always the copy of their data the person downloaded themselves: Google Takeout `.zip` parts, an Apple "request a copy of your data" export, or any folder or zip.
  - Parts go up with the resumable upload protocol (pieces, retry from the server's offset, `localStorage` resume), and the import then runs as a background job, so closing the tab or restarting the server does not lose it.
  - Two phases. **Indexing** reads every sidecar in every part first, because Takeout splits a library across 50 GB parts and a photo's `.json` usually lands in a different part than the photo. **Importing** streams each file through the normal ingest path (type sniffing, virus scan, quota, SHA-1 dedupe, Live Photo pairing) and then applies what the index knows.
  - Takeout: `photoTakenTime`, `geoData`/`geoDataExif`, description, favourite, archived, trashed, truncated `.supplemental-metadata` names, album folders with `metadata.json`, `Photos from YYYY` folders, `Archive`/`Trash` in the languages Google ships, and `-edited` copies (skipped in favour of the original). Face names are deliberately **not** imported.
  - Apple: `Photo Details.csv` (dates in the several shapes Apple writes, favourites, hidden, deleted) and one CSV per album, including "Recently Deleted" in Apple's languages.
  - EXIF wins: a sidecar only fills in a field the photo itself left empty. Albums are created by title and nothing is overwritten.
  - **Live progress**: `GET /api/imports/{id}/events` streams an `ImportStatus` over Server-Sent Events about four times a second (clients that cannot use it poll instead). The screen shows the phase, the file in hand, live counters, speed, an estimate and Cancel, and finishes with a summary and a CSV of anything that could not be imported.
  - Archives already on the server can be imported without uploading: switch **Import from a folder on the server** on in Admin > General and put the parts in `<folder>/<user id>/`. Read-only, symlinks and anything outside the folder ignored. See the commented `import` volume in `docker-compose.yml`.
  - Archives are treated as hostile input throughout (`server/src/lib/archive.ts`): entry names are normalised and anything absolute, drive-lettered or containing `..` is dropped without aborting the rest of the archive; an entry that writes more than it declared is cut off, as is an archive expanding past 50x its own size; entry count, entry size and sidecar size are capped; symlinks, nested archives and `__MACOSX`/`.DS_Store` are ignored. Free disk space is checked before a part is accepted.
  - A small progress card in the Flutter app's Library tab shows an import running on the server (imports are started in the browser).
  - Tests: `server/scripts/unit-import.ts` (87 checks, part of `bun run test:unit`) and an Import section in the smoke test.

### Changed
- **No conversion at upload.** Processing a new video makes its thumbnail and preview only. Leftover `video.transcode` jobs are dropped at start-up, and the job type does nothing if one still runs.
- **Video settings apply immediately**, also to videos uploaded earlier: saving Admin > Video & GPU restarts any conversion in progress with the new GPU, quality and resolution. There is nothing to re-encode any more.
- "When to convert" now means "when to convert while watching". The default is **Only when needed** (device can't play it, or the connection is too slow); "When needed or larger than the target" and "Always while watching" still exist. Converted streams are always H.264, so the HEVC output option is gone.
- Uploads are faster: the server writes encrypted chunks in batches of 8 and hashes the file while it arrives instead of reading it again at the end; resumable uploads use 64 MB pieces (fewer round trips through Cloudflare); the web uploads 4 files at a time, retries a dropped request up to 3 times and redraws progress at most 5 times a second.

### Security
- **Delete my account**, where the Privacy Policy says it is: Settings > Account > Delete account in the browser, and the same place in the app's account sheet. Confirming takes a fresh proof of identity (password, two-factor code, or a passkey you already have, the same bar as adding one) and typing DELETE, after which every session and API key of that account dies immediately and `POST /api/users/me/delete` hands the rest to the existing background job. It removes everything the account owns - photos and their files, albums, shared links, Duo membership, people and faces, API keys, passkeys, recovery codes and any half-finished upload's staging file - while an album somebody else owns keeps its photos and simply loses that person as a member. The owner account cannot delete itself (it runs the server), non-owner admins can. Checked by `server/scripts/unit-userdelete.ts`, which fills a throwaway library with a row in every table that belongs to a user and counts what is left, and by an account-deletion section in the smoke test.
- **`GET /api/server/info` no longer describes the server to strangers.** Signed out it answers only what a sign-in screen needs: a `product: "photox"` marker so an app can recognise the server, `setupRequired`, `vaultState` and which sign-in methods exist (password, Google, registration). The version, the library name, the map provider/tile URL/attribution, trash retention, Duo, public links and `mfaRequired` are configuration, so they are now filled in only for a signed-in client (optional fields on the same endpoint; the web app re-reads it once a session exists, the Flutter app after sign-in). Nothing else answers a stranger with the version either: `/api/openapi.json` and `/api/docs` are now for signed-in **admins** only, and no `Server`/`X-Powered-By` header or HTML shell carries it.
- **The API is no longer a place to browse.** A top-level browser visit to `/api` or any `/api/...` URL (address bar, bookmark, link) gets a 404 whose body is a tiny page that returns to the app, instead of raw JSON in a window that can be read, screenshotted or left open. A request counts as a page load from Fetch Metadata (`Sec-Fetch-Dest: document`, or `Sec-Fetch-Mode: navigate` on browsers that send only that), or, where those headers are missing, from asking for `text/html` with no bearer token. Only JSON bodies are replaced, so thumbnails, originals, downloads, zips, the import report CSV, the Google sign-in redirects and the public share pages all still open in a browser, and the web app's own `fetch`, the Flutter app and `curl` keep getting JSON unchanged (`server/src/lib/navigation.ts`, 23 unit checks in `server/scripts/unit-navigation.ts` plus an Exposure section in the smoke test).

### Fixed
- Deleting an account now also removes Google Takeout or iCloud parts a half-finished import had left on disk.
- A Google-only account (no password, code or passkey) can only delete itself within 10 minutes of signing in, so a stolen long-lived session is not enough.
- A very large Takeout can no longer grow the metadata index without limit: past 400,000 details files the rest import without Google's dates and places, and the import report says so.
- Cancelling an import that already finished no longer relabels it as cancelled.
- The phone app asked for the server address when it was built with a plain `flutter run` or `flutter build apk` (without `--dart-define-from-file`). It now reads the address from the bundled `mobile/config/photox.json`, so every build connects on its own.
- The Privacy Policy now says uploads are virus-scanned only when the operator turns scanning on (it is off by default).
- The Docker build of the web UI failed since the editor started sharing `server/src/media/editmath.ts`: the web stage now copies that file in.
- Place names: a photo taken inside a city district GeoNames lists as a town of its own was named after the district ('Areeiro' instead of 'Lisbon'). A place is now reported as the one it is really part of when the two share their region codes and lie within 15 km: a small `PPL` beside a place ten times its size, any district beside a capital or regional seat five times its size, or a numbered arrondissement beside the city it is named after. Lisbon's parishes, Tokyo's wards and Paris's arrondissements give Lisbon, Tokyo and Paris, while Sintra, Kawasaki, Saint-Denis and Brooklyn stay themselves. Existing photos are relabelled once.

### Upgrade notes
- Easiest: copy this version to the server and run `sudo bash update.sh` inside it (`.env` and your photos are kept). After the restart, unlock PhotoX as usual.
- Converted copies made at upload by 0.6.0 and earlier are still used when they exist. To get the space back, press **Admin > Video & GPU > Delete converted copies**.
- If you set "When to convert" to "When needed or too large" before, it keeps that value; pick **Only when needed** for the least GPU work.

## [0.6.0] - 2026-12-26
Install and disaster-recovery release: one command sets up a fresh server, and the same command rebuilds it after the system drive dies.

### Added
- **`install.sh`**: one-command installer for Debian 12/13 and Ubuntu 22.04/24.04 (amd64, arm64). It asks its questions first (app and photo folders, time zone, access from outside, GPU, virus scanner, encrypted database, server hardening), shows a summary, then:
  - finds unused drives and offers to mount one (LUKS drives too, with `nofail` crypttab/fstab entries so a headless server still boots and SSH comes up while the drive is locked; `sudo photox-unlock-drive` then opens it and starts PhotoX), or to build a RAID1 mirror from two empty drives, only after you type ERASE; warns when photos would land on the system drive;
  - installs Docker from Docker's repository after checking its signing key fingerprint, and Compose 2.24 or newer;
  - sets up access: Cloudflare Tunnel (asks for the token, also when the whole install command is pasted, and the hostname), Tailscale (`tailscale serve` for HTTPS in the tailnet), Caddy with your domain, LAN only, or local only;
  - hardening on request: SSH keys only (only offered when the admin user has a key and sudo), ufw (keeps the installer's own SSH session reachable), unattended security updates without automatic reboots, fail2ban, kernel settings, zram instead of disk swap, docker group;
  - writes `.env` (random database password, mode 600) and `/etc/photox/install.conf` (the answers, no secrets), builds and starts PhotoX, prints the address and the setup code;
  - safe to run again: updates the app, keeps `.env` secrets (last 3 copies as `.env.bak.*`), and uses the previous answers as defaults. Unattended mode with `PX_*` variables and `PX_YES=1` (`--help`). Log: `/var/log/photox-install.log`, without secrets.
- **`install.sh --restore`**: rebuild after the system drive died. Starts the RAID, mounts the photo drive, opens the system backup, restores `.env`, the encrypted-database settings, the pinned key and LUKS header copies, offers the old hardening, and starts PhotoX. If the photo drives are gone too, restores the library from restic, the database from the encrypted dump, and the settings from the system backup inside the snapshot.
- **System backup** (`deploy/host/photox-sysbackup`, nightly systemd timer at 02:30): `.env`, `/etc/photox`, fstab, crypttab, mdadm.conf, SSH, firewall, fail2ban and kernel settings, and LUKS headers, sealed into `data/backup/photox-system.pxs` (previous one kept as `.prev`). Commands: `run`, `open`, `trust-new-key`, `install`.
- **PXS1 sealed box** (`server/src/lib/sysbundle.ts`): X25519 + HKDF-SHA256 + AES-256-GCM. The public key comes from a new `system` subkey of the vault and is written to `data/system-backup.pub` on every unlock, so the host can write the backup while PhotoX is locked; opening it needs the passphrase or recovery key. The host pins the first key and refuses a changed one until `trust-new-key`. CLI: `bun scripts/sysbundle.ts seal|open|recipient`.
- Restic backups always include `data/backup/photox-system.pxs` (and `.prev`) when present, even with the database dump turned off.
- Compose overrides `deploy/compose.no-gpu.yml` (no `/dev/dri`) and `deploy/compose.no-clamav.yml` (no virus scanner), used through `COMPOSE_FILE` in `.env`.
- `.env`: `PHOTOX_BIND` (address of the plain HTTP port, default `127.0.0.1`), and documented `COMPOSE_PROFILES` / `COMPOSE_FILE`.
- README: **Quick install**, step 17 **Rebuilding after the OS drive dies**, what Cloudflare can see and why Cloudflare Access is recommended, Tailscale with `tailscale serve`.
- Tests: `scripts/sysbundle-test.ts` (37 checks), part of `bun run test:unit`.

### Changed
- The Cloudflare tunnel token is optional in `docker-compose.yml`, so installs without the tunnel need no dummy value.
- ClamAV is an optional dependency of `photox` (`required: false`), so it can be switched off.
- `photox-disk` keeps the `COMPOSE_PROFILES` and `COMPOSE_FILE` already in `.env` when it starts the database or enables the encrypted volume.
- The restore hint on **Admin > Backup** now covers the encrypted database dump.

### Upgrade notes
- Nothing is required. To get the system backup on an existing server, either run `sudo bash install.sh` from the new folder (it reads your `.env` and keeps it), or by hand: `sudo bash deploy/host/photox-sysbackup install`, unlock PhotoX once (it writes `data/system-backup.pub`), then `sudo photox-sysbackup run`.
- If you changed the port line in `docker-compose.yml` for LAN or Tailscale access, put the address in `PHOTOX_BIND` in `.env` instead (or use `tailscale serve`).
- If you deleted the GPU lines from `docker-compose.yml`, use `COMPOSE_FILE=docker-compose.yml:deploy/compose.no-gpu.yml` in `.env` instead, so updates do not bring them back.

## [0.5.0] - 2026-12-26
Security release. Every photo and video is now encrypted on disk, uploads are checked before they reach the library, and the server stays locked after every restart until someone enters a passphrase.

### Added
- **Encryption at rest**: originals, thumbnails, previews, transcoded videos and edited renders are stored encrypted (AES-256-GCM in 1 MiB chunks, so large videos still stream and seek). A changed or cut-off file is refused instead of being served.
- **Vault with passphrase unlock**: the master key is random and is only stored wrapped by your passphrase (scrypt). After a restart the site shows an unlock page and nothing else works until it is unlocked.
  - First start: choose the passphrase on the setup page. It needs the one-time setup code printed in the server console (`docker compose logs photox`), so nobody else can claim the server first.
  - A **recovery key** is shown once at setup. Copy it, download it, or both; it unlocks the server if every passphrase is forgotten.
  - **Admin > Encryption & scanning**: status checks, **Lock now**, extra passphrases (for example one per family member), change or remove a passphrase, and make a new recovery key.
  - Unlock attempts are rate limited: three free tries, then waits that double from 2 seconds up to 10 minutes.
  - A copy of `vault.json` (`.photox-vault.json`) is kept in every storage folder, so a backup of the photos includes it. It is useless without a passphrase.
- **Upload checking**: the real file type is read from the content, not the file name or browser. Files that are not photos or videos are refused, and images over the megapixel limit are refused before any decoder touches them.
- **Virus scanning with ClamAV** (free): with the `clamav` container from docker-compose.yml, each upload is streamed to the scanner before it is added (on by default whenever `CLAMAV_HOST` is set), and an infected file is always refused and written to the audit log. The setting decides what happens when the scanner is down: **Scan, keep the file if the scanner is down** (the default) or **Scan, refuse uploads while the scanner is down** (safest), or **Off**. Each file is scanned up to the scan limit (default and maximum 2000 MB, which is what ClamAV can take); the rest of a longer video is not scanned, and that is recorded in the audit log as `upload.scan_partial`.
- **Resumable uploads** for large files: files over 64 MB are sent in 32 MB pieces and pick up where they stopped after a lost connection or a page reload. Videos over 5 GB work this way, and each piece stays under Cloudflare's 100 MB request limit.
- **Database row seals**: users, sessions, API keys, invites and shared links carry a keyed seal. A row changed outside PhotoX (for example with `psql` on a stolen disk) is ignored and logged.
- **Cloudflare Tunnel** service in `docker-compose.yml` (`--profile tunnel`), so the server is reachable without opening any port on the router.
- **Encrypted database volume** (optional, README step 9b): `deploy/host/photox-disk` puts PostgreSQL on its own LUKS2 volume (`db.luks` on the RAID) that opens with a key derived from the vault. Unlocking PhotoX opens the volume and starts the database; **Lock now** or stopping PhotoX stops the database and closes it. The helper runs on the host as root behind a systemd socket that only root and the PhotoX container user can reach, and accepts only "open with this key" and "close". `sudo photox-disk setup` moves an existing database over, with an optional backup disk passphrase for emergencies; `status`, `open`, `close` and `forget-plain` cover the rest. Needs Docker Compose 2.24 or newer.
- `scripts/vault-decrypt.ts`: decrypt a single file or a whole folder with the passphrase or recovery key, for emergencies outside the app. `--disk-key` prints the database volume key (used by `photox-disk setup`).
- Settings in `.env`: `PHOTOX_TMPFS_SIZE` (RAM for video conversion, default `4g`) and `PHOTOX_MAX_DECODE_MB` (photos above it get no thumbnail, default `1024`).
- API: `/api/vault/*` (status, setup, unlock, lock, slots, recovery), `/api/uploads/*` (resumable uploads), `/api/admin/security`, and `security { virusScan, scanMaxMB, maxImageMegapixels }` in settings. The OpenAPI spec now has 118 paths.
- README: a new **Security: how your photos are protected** section, a **Hardening the Debian server** guide (SSH keys only, firewall with nothing inbound, automatic security updates, fail2ban, kernel settings, no core dumps, swap, BIOS and Secure Boot, the docker group), LUKS full-disk encryption during install, the encrypted database volume, and a Cloudflare Tunnel guide.
- Tests: `scripts/security.ts` (52 checks: sealed server, setup code, unlock limits, encrypted storage, tampered files, file type checks, resumable uploads), `scripts/unit-crypto.ts` (75 checks: encrypted file roundtrips and ranges, bit flips, truncation, padding, dropped and swapped chunks, resumable staging and resent chunks, lock and unlock, file type detection, ffmpeg input options), `scripts/disk-test.ts` (28 checks: the database volume with a fake host helper) and `scripts/proxy-test.ts` (4 checks: who may set the visitor IP). `bun run test:unit` runs the four unit suites. Smoke 201 and unit 71 still pass.

### Changed
- `APP_SECRET` is no longer needed. All keys now come from the vault. It is only read once, on the first start after upgrading, to convert values written by an older version.
- Zip downloads and backup dumps are encrypted with the vault key too. Backups now need the vault passphrase or recovery key to restore.
- The `photox` container runs as an ordinary user (uid/gid 1000) instead of root, read-only, with every Linux capability dropped, `no-new-privileges` and no core dumps. Its port is bound to `127.0.0.1` only.
- A video being converted is built in a RAM-only folder (`/tmp/photox` on a tmpfs sized by `PHOTOX_TMPFS_SIZE`) and encrypted straight away, so no plain video is ever written to disk. Before, it went to `/data/tmp` for a moment. If the space runs out, the job error says to raise `PHOTOX_TMPFS_SIZE`.
- Photos above `PHOTOX_MAX_DECODE_MB` are stored and downloadable but are no longer loaded into memory for thumbnails (they show a placeholder tile), so one huge file can't run the server out of memory.
- `CF-Connecting-IP` is only believed from the hosts in `TRUSTED_PROXIES` (docker-compose.yml sets `cloudflared`). Before, any private address was trusted, so a device on the LAN could fake its IP to get around the sign-in limits when the port was opened to the LAN.
- `pg_dump` (backups) gets the database password through the environment instead of its command line, where other processes could see it.
- The highest "Scan up to" value is 2000 MB (it was 4000), matching what ClamAV accepts.
- The default photo size limit is 250 megapixels (it was 500): enough for any 200 MP phone, and a decode can't take more than about 1 GB of RAM. Saved settings keep their value.
- The `/tmp` RAM disk is mounted `noexec,nosuid,nodev`, so nothing written there can be run.
- While the server is locked (after **Lock now** or a restart) every request except the unlock page is refused and background jobs stop. Sessions are kept: people who were signed in can carry on once an admin unlocks it.

### Fixed
- A file that failed to decrypt could start a 200 response and then break the connection halfway. The first chunk is now checked before the response is sent, and a damaged file returns `500 DAMAGED_FILE`.
- When the virus scanner went away mid-scan, a second socket error could crash the server.
- Resumable uploads: after a crash in the middle of writing a piece, the resent part was sealed again under the same nonce as the cut-off one. Each such retry now bumps a counter in the file header, so it gets fresh nonces, and a damaged last piece is detected and resent instead of failing at the end.
- Resumable uploads: asking for an upload's progress while a piece was still being written could trim the file under the writer and lose the upload. Progress checks now wait their turn like the writes.
- The database disk helper only closes the volume for the PhotoX instance that opened it (a random close token), so another program on the server can't shut the database down through its socket. `photox-disk status` now sees the database container.
- Extra backup environment variables from the admin panel can no longer set loader or command variables (`LD_PRELOAD`, `PATH`, `RESTIC_PASSWORD_COMMAND` and similar); they are ignored with a warning.
- When `cloudflared` can't be looked up for a moment, its last known address is trusted for two minutes at most, instead of indefinitely.
- A database left empty by a failed first start (for example the database volume could not open) was refused with "no record of the vault". An empty database is now adopted.

### Upgrade notes
Read all of these before upgrading from 0.4.
1. **Back up first**, including `.env`.
2. **Keep `APP_SECRET` in `.env` for the first start.** It is needed once to convert saved secrets (Google keys, invite and link tokens). After the first successful unlock you may remove it.
3. Update `docker-compose.yml`, `.env` (see `.env.example`: `CLOUDFLARE_TUNNEL_TOKEN`, `TRUST_CLOUDFLARE`) and add `deploy/clamd.conf`. Create the ClamAV folder: `sudo mkdir -p /srv/photox/clamav`. The ClamAV container needs about 1.5 GB of RAM.
4. Start, then open the site. Get the setup code from `docker compose logs photox`, choose a passphrase, and **save the recovery key somewhere off the server**. Losing both the passphrase and the recovery key means the photos cannot be recovered by anyone.
5. A background job (**vault.migrate**) encrypts the existing library. Progress is shown under **Admin > Jobs**; the library stays usable while it runs. Plain files are still served until it finishes.
6. Restoring a database backup from **before 0.5**: start once with `PHOTOX_ADOPT_DATABASE=1`, otherwise the server refuses a database with no record of the vault.
7. From now on, after every restart or update someone must open the site and unlock it.
8. **The container no longer runs as root.** Before starting, give the folders to user 1000: `sudo chown -R 1000:1000 /srv/photox/data /srv/photox/library`, plus any backup folder under `/mnt` or `/media`, and an SSH key folder for SFTP backups (now mounted at `/home/photox/.ssh`). If PhotoX can't write a folder, it says which one and exits.
9. Optional, recommended: move the database onto the encrypted volume (README step 9b) and work through **Hardening the Debian server**.

## [0.4.0] - 2026-12-26
Phase 4: memories and sharing, plus **Duo**. The Flutter app moves to Phase 5. "People highlights" are postponed together with the other AI features, because they need face grouping.

### Added
- **Duo** (partner sharing): two accounts on the same server pair their libraries.
  - Invite from the new **Duo** page; the other person accepts or declines on theirs. One partner per account.
  - Each person chooses what they share: everything, or only photos taken on or after a date. Archived, trashed and Locked folder items are never shared.
  - The Photos page shows both libraries in one timeline, with a badge on the partner's photos and a **Both / Mine / Partner's** switch. Explore has a matching **Whose** filter.
  - Files you both have appear once and are stored once. Accepting a Duo merges existing identical files; new uploads of a file the server already has reuse the stored copy. Storage quotas still count only your own photos.
  - Partner photos are read-only. **Save to my library** (viewer or selection bar) gives you your own copy without storing the file again, and **Automatically keep partner's photos** does it for every new one.
  - **End Duo** deletes nothing. Admins can turn Duo off under **Admin > Maps & sharing**.
- **Locked folder**: PIN-protected (4 to 12 digits; setting it needs your password). Locked items disappear from the timeline, search, map, memories, albums, public links and Duo. The folder stays open for 10 minutes per device, has **Lock now**, and can never be opened with an API key. PIN attempts are rate limited.
- **Photo editing**: crop (free or fixed shapes), rotate, mirror, brightness, contrast, saturation and six filters. The original file is never changed; the edited version is rendered on the server for thumbnails and **Download edited**, and **Revert to original** removes the edit.
- **Rediscover** and **Trips** on the Explore page: random past days (a new pick each day) and automatically detected trips away from home.
- **Comments and likes** on shared albums and on single photos inside them. Album owners can delete any comment.
- **Admin > Storage > Saved by deduplication**: space saved by storing identical files once, and **Merge identical files** to merge any that are still stored twice (for example from before 0.4).
- API: `/api/duo/*`, `/api/locked/*`, `/api/assets/{id}/edits`, `/api/memories/rediscover`, `/api/memories/trips`, `/api/albums/{id}/activity`, `/api/admin/storage/dedupe`, and a `who` filter (`all`, `mine`, `partner`) on timeline and search. The OpenAPI spec now has 106 paths.
- Tests: 201 smoke checks and 71 unit checks (trips and edits added).

### Changed
- Timeline thumbnails are versioned by edit time, so an edited photo refreshes everywhere straight away.

### Fixed
- Album headers showed their date range backwards ("Jun 14, 2024 to Jun 12, 2024").
- Place names: a photo processed while the GeoNames data was still downloading could get a city but no state or country, because the cities file landed before the state and country lists. The lists are now downloaded first, and each file is written to a temporary name and renamed when complete.

### Upgrade notes
- The database migration (`0002_phase4.sql`) runs automatically on start.
- After upgrading, open **Admin > Storage** and press **Merge identical files** once if you want to reclaim space from files uploaded twice before 0.4. It is safe to run at any time.

## [0.3.0] - 2026-12-26
Phase 3: Google Maps and documentation. AI features (CLIP search, faces) are deliberately postponed.

### Added
- **Map provider choice** in **Admin > Maps & sharing**: OpenStreetMap (default, as before) or **Google Maps**.
  - Google settings: API key, optional Map ID (for cloud-based map styles), and default map type (map, satellite, satellite with labels, terrain).
  - **Test this key** loads a small Google map preview and reports whether Google accepted the key, with a hint about the usual causes (API not enabled, billing off, website restriction).
  - Built-in step-by-step help for creating and restricting a key.
- Map page on Google Maps keeps the same behaviour as on OpenStreetMap: photo-thumbnail pins, clustering, click to zoom, "N items in view" and **View**. It follows the light/dark theme.
- If Google rejects the key, the Map page explains why and offers **Show OpenStreetMap instead**.
- `GET /api/map/config` (signed-in users only): the map provider setup for web and app clients. The Google key is only sent here, never in the public `GET /api/server/info`.
- `mapProvider` field in `GET /api/server/info`.
- README: a full A-to-Z installation guide (BIOS, Debian 12, RAID1 with mdadm, Docker, copying from Windows, `.env`, GPU, first start, invites, Tailscale or Caddy, backups, Google sign-in, Google Maps, updating, troubleshooting) and a per-tab admin panel configuration guide.
- This changelog.
- Smoke tests for map providers, including a check that the audit log never holds the Google key (now 116 checks).

### Changed
- Settings: `map.provider` and `map.google { apiKey, mapId, mapType }`. Existing installs default to OpenStreetMap with no action needed.
- Choosing Google Maps without an API key is rejected when saving, unless the Map page is turned off.
- When an admin turns the map off, the Map page now says so instead of showing the map.
- Map page split into a shared shell with separate OpenStreetMap (Leaflet) and Google renderers; pin and cluster logic is shared.

### Fixed
- The bundled `Caddyfile` sent `Referrer-Policy: same-origin`, which overrode the app's header behind the HTTPS proxy. That made OpenStreetMap refuse tiles (HTTP 403) and would break Google key website restrictions. It now sends `strict-origin-when-cross-origin`.
- The audit log stored the Google Maps API key in plain text when map settings were saved. It is now masked.
- Google maps no longer stack on top of each other when the map rebuilds; changing the map type switches it in place.
- "Test this key" with a second key on the same page now explains that a reload is needed and offers a Reload button, instead of repeating the first key's error.
- A rejected key no longer marks a later, different key as rejected.
- The OpenStreetMap view no longer resets its position when the photo list refreshes.
- Pins and the "in view" count are correct when the map is scrolled across the date line or zoomed out past one world width.

### Upgrade notes
- If you use the Caddy profile, the new `Caddyfile` takes effect after `docker compose --profile https up -d` (Caddy restarts with it).
- Using Google Maps is optional. To enable it, follow README step 14.

## [0.2.0] - 2026-12-26
Phase 2: finding and sharing photos.

### Added
- **Map** of every photo with GPS: Leaflet with OpenStreetMap tiles (tile server configurable), thumbnail pins with clustering, "N items in view".
- **Offline place names** from GeoNames (selectable detail level, downloaded once, matched locally); "Re-run place lookup" for older photos.
- **Search** by text, date range, place, camera and type, and an **Explore** page grouped by place, camera and year.
- **Memories**: "on this day" photos from earlier years.
- **Duplicate finder**: perceptual hashes (dHash) find near-identical shots, resized copies and re-saved JPEGs, with a suggested copy to keep.
- **Video conversion** for browser playback: policies (when needed / when too large / every video / never), H.264 or HEVC, resolution, quality, bitrate, HDR tone mapping.
- **Hardware acceleration**: VAAPI, Quick Sync, NVENC, AMF, V4L2, with device picker, hardware decode, CPU fallback, a **Test** button and a Ryzen 3400G preset. Docker image includes the Mesa VAAPI driver; compose passes `/dev/dri` and the render/video groups.
- **Shared albums** with family members: "Can view" or "Can add photos", "Shared with me", leave a shared album.
- **Public links** with optional password, expiry, download permission and metadata visibility; a Sharing page to manage and revoke them; admin switch and maximum lifetime.
- Unit tests (search parser, dHash, geocoder, encoder plans).

### Fixed
- OpenStreetMap tiles returned 403 because the server sent `Referrer-Policy: same-origin`; it now sends `strict-origin-when-cross-origin`.
- Some browsers crashed on dates because of an unsupported `Intl` option combination (`dateStyle` with `weekday`).
- A crash in one page no longer blanks the whole app: pages and public share pages have an error boundary.
- Map pins were not redrawn after the map was rebuilt (for example when the tile server changed).
- Public link downloads and ZIP entries could reveal original file names when metadata was hidden.
- An empty update to a public link is now a no-op instead of an error.
- Dark-mode and fallback issues on the Video & GPU page.

## [0.1.0] - 2026-12-26
Phase 1: the core.

### Added
- Bun + Hono API server with an OpenAPI spec (`/api/openapi.json`) and interactive docs (`/api/docs`); PostgreSQL via Drizzle (embedded PGlite for development); job queue in Postgres.
- Owner setup on first visit; invite-only accounts (invite links or admin-created users); password sign-in, two-step verification (TOTP with recovery codes), optional Sign in with Google, sessions and API keys.
- Upload with duplicate detection, HEIC support, EXIF and GPS extraction, thumbnails, WebP previews, video posters, thumbhash placeholders.
- Justified timeline, full-screen viewer with info panel, albums, favorites, archive, trash with retention, ZIP download.
- Admin panel: overview with RAID health, users and invites, storage locations and library moves, restic backups (external drive, B2, S3, SFTP, REST) with schedule and retention, sign-in and security, general settings, jobs, audit log.
- Docker Compose deployment (PostgreSQL, PhotoX, optional Caddy for HTTPS).

[0.4.0]: #040---2026-12-26
[0.3.0]: #030---2026-12-26
[0.2.0]: #020---2026-12-26
[0.1.0]: #010---2026-12-26
