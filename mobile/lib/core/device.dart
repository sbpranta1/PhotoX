import 'package:flutter/foundation.dart';

/// A short label the server shows in "Signed-in devices".
String deviceLabel() {
  if (kIsWeb) return 'PhotoX app (web)';
  return switch (defaultTargetPlatform) {
    TargetPlatform.android => 'PhotoX app (Android)',
    TargetPlatform.iOS => 'PhotoX app (iPhone/iPad)',
    TargetPlatform.windows => 'PhotoX app (Windows)',
    TargetPlatform.linux => 'PhotoX app (Linux)',
    TargetPlatform.macOS => 'PhotoX app (Mac)',
    TargetPlatform.fuchsia => 'PhotoX app',
  };
}
