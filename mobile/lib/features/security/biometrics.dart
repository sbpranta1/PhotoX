import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:local_auth/local_auth.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'secure_window.dart';

/// The device-unlock check, behind an interface so tests (and desktop and web,
/// where there is nothing to ask) can supply their own.
abstract class BiometricAuth {
  /// True when this device can ask at all: an enrolled biometric, or a PIN,
  /// pattern or passcode to fall back to.
  Future<bool> isAvailable();

  /// Which biometrics are enrolled right now, used only to name them.
  Future<List<BiometricType>> enrolled();

  /// Shows the system prompt. False means the user failed or dismissed it.
  Future<bool> authenticate(String reason);
}

class LocalAuthBiometrics implements BiometricAuth {
  LocalAuthBiometrics([LocalAuthentication? auth]) : _auth = auth ?? LocalAuthentication();
  final LocalAuthentication _auth;

  static bool get _supportedPlatform => !kIsWeb && (defaultTargetPlatform == TargetPlatform.android || defaultTargetPlatform == TargetPlatform.iOS);

  @override
  Future<bool> isAvailable() async {
    if (!_supportedPlatform) return false;
    try {
      return await _auth.isDeviceSupported() || await _auth.canCheckBiometrics;
    } on LocalAuthException {
      return false;
    }
  }

  @override
  Future<List<BiometricType>> enrolled() async {
    if (!_supportedPlatform) return const [];
    try {
      return await _auth.getAvailableBiometrics();
    } on LocalAuthException {
      return const [];
    }
  }

  @override
  Future<bool> authenticate(String reason) async {
    try {
      // biometricOnly stays false so a device passcode still works when a
      // finger is wet or the camera cannot see a face.
      return await _auth.authenticate(localizedReason: reason, biometricOnly: false, persistAcrossBackgrounding: true);
    } on LocalAuthException {
      return false;
    }
  }
}

final biometricAuthProvider = Provider<BiometricAuth>((ref) => LocalAuthBiometrics());

/// What to call the unlock in the interface, so the toggle reads the way the
/// phone's own settings do.
String biometricLabel(List<BiometricType> types, {TargetPlatform? platform}) {
  final apple = (platform ?? defaultTargetPlatform) == TargetPlatform.iOS;
  if (types.contains(BiometricType.face)) return apple ? 'Face ID' : 'face unlock';
  if (types.contains(BiometricType.fingerprint)) return apple ? 'Touch ID' : 'fingerprint';
  if (types.contains(BiometricType.iris)) return 'iris unlock';
  if (types.contains(BiometricType.strong) || types.contains(BiometricType.weak)) return apple ? 'Touch ID' : 'biometrics';
  return 'device unlock';
}

/// How long the app may stay open in the background before it locks again.
const lockDelays = <int, String>{0: 'Immediately', 60: 'After 1 minute', 300: 'After 5 minutes', 900: 'After 15 minutes'};

@immutable
class AppLockSettings {
  const AppLockSettings({this.available = false, this.enabled = false, this.graceSeconds = 0, this.label = 'device unlock'});

  /// This device can ask for a biometric or the device passcode.
  final bool available;
  final bool enabled;
  final int graceSeconds;

  /// 'Face ID', 'Touch ID', 'fingerprint', 'device unlock', ...
  final String label;

  bool get active => available && enabled;

  AppLockSettings copyWith({bool? available, bool? enabled, int? graceSeconds, String? label}) => AppLockSettings(
    available: available ?? this.available,
    enabled: enabled ?? this.enabled,
    graceSeconds: graceSeconds ?? this.graceSeconds,
    label: label ?? this.label,
  );
}

/// App-lock preferences. Plain preferences, not the keychain: knowing that the
/// app locks itself is no secret, and the PIN behind the Locked folder is
/// stored separately ([LockedPinStore]).
class AppLockController extends AsyncNotifier<AppLockSettings> {
  static const prefEnabled = 'px.lock.enabled', prefGrace = 'px.lock.grace';

  @override
  Future<AppLockSettings> build() async {
    final bio = ref.read(biometricAuthProvider);
    final available = await bio.isAvailable();
    final label = biometricLabel(available ? await bio.enrolled() : const []);
    AppLockSettings settings;
    try {
      final prefs = await SharedPreferences.getInstance();
      settings = AppLockSettings(available: available, enabled: prefs.getBool(prefEnabled) ?? false, graceSeconds: prefs.getInt(prefGrace) ?? 0, label: label);
    } catch (_) {
      // No preference store (first run on a locked-down device): lock off.
      settings = AppLockSettings(available: available, label: label);
    }
    // Not awaited: the lock screen must not wait on the platform channel.
    unawaited(ref.read(secureWindowProvider).setEnabled(settings.active));
    return settings;
  }

  Future<void> setEnabled(bool on) async {
    final s = state.value;
    if (s == null) return;
    if (on && !await ref.read(biometricAuthProvider).authenticate('Turn on the app lock')) return;
    state = AsyncData(s.copyWith(enabled: on));
    // The app-switcher snapshot is blocked natively, which only the window can
    // do without racing the system screenshot.
    unawaited(ref.read(secureWindowProvider).setEnabled(s.copyWith(enabled: on).active));
    // Without the app lock the Locked folder has no biometric to unlock with,
    // so its saved PIN must not stay behind on the device.
    if (!on) await ref.read(lockedPinStoreProvider).clear();
    await _save((p) => p.setBool(prefEnabled, on));
  }

  Future<void> setGraceSeconds(int seconds) async {
    final s = state.value;
    if (s == null) return;
    state = AsyncData(s.copyWith(graceSeconds: seconds));
    await _save((p) => p.setInt(prefGrace, seconds));
  }

  Future<void> _save(Future<void> Function(SharedPreferences p) write) async {
    try {
      await write(await SharedPreferences.getInstance());
    } catch (_) {
      // A failed write only means the choice is forgotten next launch.
    }
  }
}

final appLockProvider = AsyncNotifierProvider<AppLockController, AppLockSettings>(AppLockController.new);

/// The Locked folder PIN, kept in the platform keychain (Keychain, Keystore)
/// so the folder can be opened with a fingerprint instead of typing it again.
/// Only written after the user agreed, and dropped the moment the server
/// refuses it (the PIN was changed elsewhere) or the app lock is turned off.
class LockedPinStore {
  LockedPinStore([FlutterSecureStorage? storage]) : _s = storage ?? const FlutterSecureStorage();
  final FlutterSecureStorage _s;

  static const _key = 'px.locked.pin';

  Future<String?> read() async {
    try {
      return await _s.read(key: _key);
    } catch (_) {
      return null;
    }
  }

  Future<void> save(String pin) async {
    try {
      await _s.write(key: _key, value: pin);
    } catch (_) {}
  }

  Future<void> clear() async {
    try {
      await _s.delete(key: _key);
    } catch (_) {}
  }
}

final lockedPinStoreProvider = Provider<LockedPinStore>((ref) => LockedPinStore());
