import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

/// Keeps photos out of the Android app-switcher snapshot.
///
/// A cover drawn from Dart on a lifecycle event races the system screenshot,
/// so the window itself is told instead: the native side skips the snapshot
/// (API 33+) or sets FLAG_SECURE while the app is away (below 33). iOS needs
/// none of this; its inactive state is delivered before the snapshot is taken.
abstract class SecureWindow {
  /// Follows the app lock: on while it is enabled, off when it is turned off.
  Future<void> setEnabled(bool on);
}

class PlatformSecureWindow implements SecureWindow {
  const PlatformSecureWindow([this.channel = const MethodChannel('photox/secure_window')]);
  final MethodChannel channel;

  @override
  Future<void> setEnabled(bool on) async {
    if (kIsWeb || defaultTargetPlatform != TargetPlatform.android) return;
    try {
      await channel.invokeMethod<void>('setEnabled', on);
    } on MissingPluginException {
      // An app shell without the channel: the Dart cover is all there is.
    } on PlatformException {
      // Nothing to recover from; the lock screen itself still works.
    }
  }
}

final secureWindowProvider = Provider<SecureWindow>((ref) => const PlatformSecureWindow());
