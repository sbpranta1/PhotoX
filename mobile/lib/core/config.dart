/// Build settings. The server address comes from `config/photox.json`, which is
/// bundled as an asset and read at start-up (main.dart); a `--dart-define`
/// overrides it (see mobile/config/README.md).
///
/// Nothing here is a secret: the values end up readable inside the app.
library;

import 'dart:convert';

/// The PhotoX server given with `--dart-define`, e.g. `https://photos.example.com`.
/// Empty means "use config/photox.json"; if that has no address either, the
/// app asks the user (the connect screen), which is what tests get.
const String kBuiltInServer = String.fromEnvironment('PHOTOX_SERVER');

/// URL scheme the server sends the browser back to after Google sign-in.
/// Must match the intent filter in AndroidManifest.xml and the server's
/// allow-list (`photox`). Change all three together if you rebrand.
const String kAppScheme = 'photox';

/// Where the app finds `config/photox.json` at run time (it is bundled as an asset).
const String kConfigAsset = 'config/photox.json';

/// The `PHOTOX_SERVER` value from the text of `config/photox.json`, or '' when the
/// file is missing, is not JSON or has no address. Never throws: a broken file
/// means "ask for the address", not a crash.
String serverFromConfigJson(String? text) {
  if (text == null || text.trim().isEmpty) return '';
  try {
    final j = jsonDecode(text);
    if (j is Map && j['PHOTOX_SERVER'] is String) return (j['PHOTOX_SERVER'] as String).trim();
  } on FormatException {
    // Not JSON: fall through.
  }
  return '';
}
