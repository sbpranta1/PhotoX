import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import 'app/app.dart';

void main() {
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
  SystemChrome.setSystemUIOverlayStyle(const SystemUiOverlayStyle(systemNavigationBarColor: Colors.transparent, statusBarColor: Colors.transparent));
  runApp(const ProviderScope(child: PhotoxApp()));
}
