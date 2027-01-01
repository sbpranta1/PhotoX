import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import 'app/app.dart';
import 'core/config.dart';
import 'core/session.dart';
import 'core/theme.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  // The default (1000 entries / 100 MB) is sized for apps, not a photo grid:
  // thumbhash placeholders use entries and fast swiping in the viewer would
  // evict every grid thumbnail. Thumbs are decoded at tile size, so this
  // budget holds a few thousand of them.
  PaintingBinding.instance.imageCache
    ..maximumSize = 3000
    // Decoded bitmaps. Grid thumbs are decoded small (ResizeImage), so this
    // holds thousands of them while staying safe on 2 GB phones.
    ..maximumSizeBytes = 128 << 20;
  // Draw behind the status and navigation bars; screens handle insets.
  SystemChrome.setEnabledSystemUIMode(SystemUiMode.edgeToEdge);
  // The same transparent bars as every screen; the app's AnnotatedRegion takes over from the first frame.
  SystemChrome.setSystemUIOverlayStyle(overlayStyleFor(dark: PlatformDispatcher.instance.platformBrightness == Brightness.dark));
  // The server address is built in from config/photox.json, so a plain `flutter run` or
  // `flutter build apk` never asks for it. An explicit --dart-define still wins, and a web
  // build keeps talking to the site it is served from.
  String? server;
  if (!kIsWeb && kBuiltInServer.trim().isEmpty) {
    String? text;
    try {
      text = await rootBundle.loadString(kConfigAsset);
    } on Object {
      text = null;
    }
    server = builtInServerUrl(define: serverFromConfigJson(text));
  }
  runApp(ProviderScope(overrides: [if (server != null) builtInServerProvider.overrideWithValue(server)], child: const PhotoxApp()));
}
