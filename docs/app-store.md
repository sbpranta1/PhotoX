# Publishing the PhotoX app (Google Play and App Store)

PhotoX is self-hosted: the app talks only to the server its user types in. Nothing goes to the developer. The store forms below are answered on that basis.

## Before you submit
1. `shared/legal.json`: set `publisher.name` and `publisher.contact` to the name and email on your developer account, then `bun tool/sync_legal.ts` in `mobile/`.
2. Admin > General > "Privacy Policy and Terms" on the server you will give reviewers: fill in who runs it and a contact email.
3. Privacy policy URL for both stores: `https://<server>/privacy` (terms: `/terms`). It must open for anyone: no Cloudflare Access, VPN or sign-in in front of `/privacy` and `/terms`.
4. Pick your own app id instead of `com.photox.photox` (Android `applicationId`, iOS bundle id), e.g. `com.<yourdomain>.photox`.
5. Reviewers need a working server and a demo account (App Review guideline 2.1, Play "App access"): a reachable HTTPS server, a member (not owner) account with a few sample photos, and the server address. Put all three in the review notes. Do not hand out the owner account.

## Google Play: Data safety form
- Does the app collect or share user data? Data is sent only to a server chosen and run by the user, not to the developer. Google counts data as "collected" when it is sent off the device, even to a server you don't run, so the safe answer is **Yes, collected**, **not shared**, with:
  - Personal info: Name, Email address (account management). Required.
  - Photos and videos: Photos, Videos (app functionality). Required.
  - Location: Approximate and precise location, read from photo metadata only (app functionality). Optional.
  - App activity: Other user-generated content: albums, comments (app functionality). Optional.
  - Device or other IDs: none. Analytics, ads, crash logs: none.
- Is data encrypted in transit? **Yes** (HTTPS; the server must use HTTPS).
- Can users request deletion? **Yes**: in the app (Settings > Account > Delete account) and on the web at `https://<server>` > Settings > Account.
- Account deletion URL (required field): `https://<server>/login` with the line "Sign in, open Settings > Account > Delete account".
- Permissions: INTERNET, USE_BIOMETRIC (app lock). No photo, location, contacts or microphone permission today. When phone backup ships, it will add photo/video permissions, and Google's Photo and Video Permissions policy will apply (fine for a photo-backup app, but it needs a declaration).

## Apple: App Privacy ("nutrition label")
- Apple counts data as collected only when the developer or its partners can access it. PhotoX data goes only to the user's own server, so **Data Not Collected** is the accurate answer (Immich and Nextcloud answer the same way). If you also run a server for other people, answer from that server's point of view instead.
- Tracking: **No**. No App Tracking Transparency prompt is needed.
- `ios/Runner/PrivacyInfo.xcprivacy` (privacy manifest) declares no tracking, no collected data, and the required-reason APIs used: UserDefaults (CA92.1), file timestamps (C617.1). Re-check after adding plugins: Xcode's "Generate Privacy Report" lists what the plugins declare.
- `ITSAppUsesNonExemptEncryption = false` in Info.plist: the app only uses the system's HTTPS, which is exempt, so there is no export compliance question on each upload.
- Face ID usage text: "Face ID unlocks PhotoX and your Locked folder on this device."

## Review rules that can bite
- **Account deletion (Apple 5.1.1(v), Google Play policy)**: done, in the app.
- **Sign in with Google on iOS (Apple 4.8)**: an app offering a third-party sign-in must also offer an equivalent private option. Email + password or passkeys on your own server usually satisfy reviewers, but some ask for Sign in with Apple. If that happens, the quickest answer is to hide the Google button in the iOS build.
- **User-generated content (Apple 1.2)**: sharing is private (invited family, partner, links). If a reviewer treats public links as public UGC, point to the Terms (acceptable use, how to report to the operator) and to the operator's tools for removing content and accounts.
- **Minimum functionality (Apple 4.2)**: the reviewer must reach a server with photos. A dead demo server is the most common rejection for self-hosted apps.
- **Face grouping**: it runs on the server, not in the app, so no TrueDepth/ARKit face-data rules apply. The privacy policy still discloses it.

Not legal advice: the policy text is written to be accurate for PhotoX. If you publish for the general public, have someone qualified review it.
