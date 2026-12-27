/// Build-time settings, passed with `--dart-define` or, easier,
/// `--dart-define-from-file=config/photox.json` (see mobile/config/README.md).
///
/// Nothing here is a secret: the values end up readable inside the app.
library;

/// The PhotoX server this build talks to, e.g. `https://photos.example.com`.
/// Empty means "ask the user" (the connect screen), which is what tests and
/// ad-hoc developer builds get.
const String kBuiltInServer = String.fromEnvironment('PHOTOX_SERVER');

/// URL scheme the server sends the browser back to after Google sign-in.
/// Must match the intent filter in AndroidManifest.xml and the server's
/// allow-list (`photox`). Change all three together if you rebrand.
const String kAppScheme = 'photox';
