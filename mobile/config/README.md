# Build settings

The app is built for one server. Its address lives in `photox.json`, which is bundled into every
build, so people never type it. A plain build is enough:

```
flutter build apk --release
flutter run
```

Passing `--dart-define-from-file=config/photox.json` (or `--dart-define=PHOTOX_SERVER=...`) still
works and wins over the file, which is handy for a one-off build against another server.

| Key | Meaning |
| --- | --- |
| `PHOTOX_SERVER` | Base address of the PhotoX server, e.g. `https://photos.example.com` (no `/api`). |

Changing servers:

- **Best:** give the server a name you own (for example `photos.yourdomain.com`) and build the app
  with that. When the server moves, update DNS and every installed app follows with no rebuild.
- **Rebuild:** edit `photox.json` and build again. A token saved for the old address is never
  sent to the new one; people just sign in again.
- **On one phone, without a rebuild:** long-press the PhotoX logo on the sign-in screen (or the
  server row in the account sheet) and enter another address. The same sheet has a button to go
  back to the built-in server.

If `photox.json` has no `PHOTOX_SERVER` (or is not valid JSON) the app asks for an address on
first launch. Widget tests never read the file. A web build always talks to the site it is served from.
