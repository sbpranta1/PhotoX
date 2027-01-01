import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:crypto/crypto.dart';
import 'package:flutter/services.dart' show MethodCall;
import 'package:flutter/widgets.dart' show AppLifecycleListener;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:path_provider/path_provider.dart';
import 'package:photo_manager/photo_manager.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../core/session.dart';
import '../timeline/timeline_controller.dart';
import 'api_server.dart';
import 'backup_engine.dart';
import 'device_source.dart';

/// What the user chose on the backup screen. Stored on the phone, not per account.
class BackupSettings {
  const BackupSettings({this.enabled = false, this.wifiOnly = true, this.videos = true, this.albums = const {}, this.sinceMs = 0});

  final bool enabled;

  /// Only send over Wi-Fi (or Ethernet). Checking what is already backed up still works on mobile data.
  final bool wifiOnly;
  final bool videos;

  /// Device folders/albums to back up; empty means everything.
  final Set<String> albums;

  /// Only photos taken from this time on; 0 = the whole library.
  final int sinceMs;

  BackupSettings copyWith({bool? enabled, bool? wifiOnly, bool? videos, Set<String>? albums, int? sinceMs}) => BackupSettings(
    enabled: enabled ?? this.enabled,
    wifiOnly: wifiOnly ?? this.wifiOnly,
    videos: videos ?? this.videos,
    albums: albums ?? this.albums,
    sinceMs: sinceMs ?? this.sinceMs,
  );

  static const _k = 'backup.settings.v1';

  static Future<BackupSettings> load() async {
    try {
      final raw = (await SharedPreferences.getInstance()).getString(_k);
      if (raw == null) return const BackupSettings();
      final j = jsonDecode(raw) as Map<String, dynamic>;
      return BackupSettings(
        enabled: j['enabled'] == true,
        wifiOnly: j['wifiOnly'] != false,
        videos: j['videos'] != false,
        albums: {...?(j['albums'] as List<dynamic>?)?.cast<String>()},
        sinceMs: (j['sinceMs'] as num?)?.toInt() ?? 0,
      );
    } on Object {
      return const BackupSettings();
    }
  }

  Future<void> save() async {
    try {
      await (await SharedPreferences.getInstance()).setString(
        _k,
        jsonEncode({'enabled': enabled, 'wifiOnly': wifiOnly, 'videos': videos, 'albums': albums.toList(), 'sinceMs': sinceMs}),
      );
    } on Object {
      // Settings are re-applied from memory for this session anyway.
    }
  }
}

class BackupState {
  const BackupState({this.loaded = false, this.settings = const BackupSettings(), this.progress = const BackupProgress(), this.permission});
  final bool loaded;
  final BackupSettings settings;
  final BackupProgress progress;
  final PermissionState? permission;

  BackupState copyWith({bool? loaded, BackupSettings? settings, BackupProgress? progress, PermissionState? permission}) => BackupState(
    loaded: loaded ?? this.loaded,
    settings: settings ?? this.settings,
    progress: progress ?? this.progress,
    permission: permission ?? this.permission,
  );
}

/// Everything backup needs from the phone, behind one seam so tests can fake it.
abstract class BackupPlatform {
  Future<PermissionState> permission({bool ask = false});
  Future<bool> onWifi();
  Stream<bool> wifiChanges();
  void watchLibrary(void Function() onChange);
  void unwatchLibrary();
  BackupSource source(BackupSettings s);
  Future<File> indexFile(String account);
  Future<void> openSettings();
}

class DeviceBackupPlatform implements BackupPlatform {
  void Function(MethodCall)? _cb;

  static bool _wifi(List<ConnectivityResult> r) => r.contains(ConnectivityResult.wifi) || r.contains(ConnectivityResult.ethernet);

  @override
  Future<PermissionState> permission({bool ask = false}) async {
    if (ask) return requestPhotoAccess();
    return PhotoManager.getPermissionState(
      requestOption: const PermissionRequestOption(androidPermission: AndroidPermission(type: RequestType.common, mediaLocation: true)),
    );
  }

  @override
  Future<bool> onWifi() async => _wifi(await Connectivity().checkConnectivity());

  @override
  Stream<bool> wifiChanges() => Connectivity().onConnectivityChanged.map(_wifi);

  @override
  void watchLibrary(void Function() onChange) {
    unwatchLibrary();
    _cb = (_) => onChange();
    PhotoManager.addChangeCallback(_cb!);
    unawaited(PhotoManager.startChangeNotify().catchError((_) {}));
  }

  @override
  void unwatchLibrary() {
    final cb = _cb;
    if (cb == null) return;
    PhotoManager.removeChangeCallback(cb);
    unawaited(PhotoManager.stopChangeNotify().catchError((_) {}));
    _cb = null;
  }

  @override
  BackupSource source(BackupSettings s) => DeviceBackupSource(videos: s.videos, albums: s.albums, sinceMs: s.sinceMs);

  @override
  Future<File> indexFile(String account) async => File('${(await getApplicationSupportDirectory()).path}/backup/$account.json');

  @override
  Future<void> openSettings() => PhotoManager.openSetting();
}

final backupPlatformProvider = Provider<BackupPlatform>((ref) => DeviceBackupPlatform());

/// Overridable in tests (no network).
final backupServerProvider = Provider<BackupServer>((ref) => ApiBackupServer(ref.watch(apiProvider)));

/// Phone-to-server backup. Runs when the app opens or comes back to the
/// front, when the phone joins Wi-Fi and when new photos appear, and keeps
/// going while the app is open.
class BackupController extends Notifier<BackupState> {
  late BackupPlatform _platform;
  String? _account;
  BackupIndex? _index;
  Timer? _timer;
  bool _running = false;
  bool _again = false;
  bool _restart = false;
  bool _cancel = false;
  int _gen = 0;
  bool _wifi = true;
  int _failures = 0;

  @override
  BackupState build() {
    _platform = ref.watch(backupPlatformProvider);
    final platform = _platform;
    final who = ref.watch(authProvider.select((a) => (a.value?.serverUrl, a.value?.user?.id)));
    _account = who.$1 == null || who.$2 == null ? null : sha1.convert(utf8.encode('${who.$1}|${who.$2}')).toString().substring(0, 20);
    _index = null;
    _cancel = false;
    _running = false;
    _gen++;

    final life = AppLifecycleListener(onResume: () => _schedule(const Duration(seconds: 1)));
    StreamSubscription<bool>? wifi;
    try {
      wifi = platform.wifiChanges().listen((on) {
        _wifi = on;
        if (on && state.progress.phase == BackupPhase.waitingForWifi) _schedule(const Duration(seconds: 2));
      }, onError: (_) {});
    } on Object {
      wifi = null;
    }
    ref.onDispose(() {
      _cancel = true;
      _timer?.cancel();
      life.dispose();
      wifi?.cancel();
      platform.unwatchLibrary();
    });
    Future.microtask(_load);
    return const BackupState();
  }

  Future<void> _load() async {
    final s = await BackupSettings.load();
    if (_cancel) return;
    PermissionState? perm;
    try {
      perm = await _platform.permission();
    } on Object {
      perm = null;
    }
    state = state.copyWith(
      loaded: true,
      settings: s,
      permission: perm,
      progress: BackupProgress(phase: s.enabled ? BackupPhase.scanning : BackupPhase.off),
    );
    if (s.enabled) _start();
  }

  void _start() {
    if (_account == null) return;
    _platform.watchLibrary(() => _schedule(const Duration(seconds: 8)));
    _schedule(const Duration(milliseconds: 300));
  }

  /// Turning backup on asks for photo access first. Returns false when it was refused.
  Future<bool> setEnabled(bool on) async {
    if (on) {
      final perm = await _platform.permission(ask: true);
      state = state.copyWith(permission: perm);
      if (!hasPhotoAccess(perm)) {
        state = state.copyWith(progress: const BackupProgress(phase: BackupPhase.needsPermission));
        return false;
      }
    }
    await _update(state.settings.copyWith(enabled: on));
    if (on) {
      state = state.copyWith(progress: state.progress.copyWith(phase: BackupPhase.scanning, clearMessage: true));
      _start();
    } else {
      _cancel = true;
      _timer?.cancel();
      _platform.unwatchLibrary();
      state = state.copyWith(progress: const BackupProgress(phase: BackupPhase.off));
    }
    return true;
  }

  Future<void> setWifiOnly(bool v) => _update(state.settings.copyWith(wifiOnly: v), rerun: true);
  Future<void> setVideos(bool v) => _update(state.settings.copyWith(videos: v), rerun: true);
  Future<void> setAlbums(Set<String> ids) => _update(state.settings.copyWith(albums: ids), rerun: true);

  /// [sinceMs] 0 backs up the whole library; a time backs up photos taken from then on.
  Future<void> setSince(int sinceMs) => _update(state.settings.copyWith(sinceMs: sinceMs), rerun: true);

  Future<void> openSettings() => _platform.openSettings();

  /// Start a pass now (pull to refresh, the "Back up now" button).
  void backUpNow() {
    _failures = 0;
    _schedule(Duration.zero);
  }

  Future<void> _update(BackupSettings s, {bool rerun = false}) async {
    state = state.copyWith(settings: s);
    await s.save();
    if (rerun && s.enabled) {
      // A pass in flight stops after its current file and starts over with the new settings.
      _restart = true;
      _schedule(const Duration(milliseconds: 500));
    }
  }

  void _schedule(Duration delay) {
    if (!state.loaded || !state.settings.enabled || _account == null) return;
    _timer?.cancel();
    _timer = Timer(delay, () => unawaited(_run()));
  }

  Future<void> _run() async {
    if (_running) {
      // Something changed mid-pass (a new photo, say): one more pass afterwards.
      _again = true;
      return;
    }
    final account = _account;
    if (account == null || !state.settings.enabled) return;
    _running = true;
    _cancel = false;
    final gen = _gen;
    try {
      do {
        _again = false;
        _restart = false;
        final settings = state.settings;
        PermissionState perm;
        try {
          perm = await _platform.permission();
        } on Object {
          perm = PermissionState.denied;
        }
        state = state.copyWith(permission: perm);
        if (!hasPhotoAccess(perm)) {
          _progress(const BackupProgress(phase: BackupPhase.needsPermission));
          return;
        }
        if (settings.wifiOnly) {
          try {
            _wifi = await _platform.onWifi();
          } on Object {
            _wifi = true;
          }
          if (!_wifi) {
            _progress(state.progress.copyWith(phase: BackupPhase.waitingForWifi, clearCurrent: true));
            return;
          }
        }
        _index ??= BackupIndex(await _platform.indexFile(account));
        final engine = BackupEngine(source: _platform.source(settings), server: ref.read(backupServerProvider), index: _index!);
        final result = await engine.run(
          onProgress: _progress,
          cancelled: () => _cancel || _restart || gen != _gen,
          canContinue: () {
            if (state.settings.wifiOnly && !_wifi) throw const BackupStopped(BackupPhase.waitingForWifi, 'Waiting for Wi-Fi');
          },
          onUploaded: (n) {
            if (n % 25 == 0) _refreshTimeline();
          },
        );
        if (result.uploaded > 0) _refreshTimeline();
        if (_cancel || gen != _gen) return;
        if (result.phase == BackupPhase.off && _restart) {
          _again = true;
          continue;
        }
        if (result.phase == BackupPhase.error) {
          // Back off: 1, 2, 4 ... up to 30 minutes.
          _failures++;
          final wait = Duration(minutes: 1 << (_failures - 1).clamp(0, 5));
          _timer?.cancel();
          _timer = Timer(wait > const Duration(minutes: 30) ? const Duration(minutes: 30) : wait, () => unawaited(_run()));
        } else {
          _failures = 0;
        }
      } while (_again && !_cancel && gen == _gen);
    } finally {
      if (gen == _gen) _running = false;
    }
  }

  void _progress(BackupProgress p) {
    if (_cancel && p.phase != BackupPhase.off) return;
    // The engine says "off" when it was interrupted; show it as still busy if backup is on.
    state = state.copyWith(progress: p.phase == BackupPhase.off && state.settings.enabled ? p.copyWith(phase: BackupPhase.scanning) : p);
  }

  void _refreshTimeline() {
    try {
      unawaited(ref.read(timelineProvider(timelineMain).notifier).refresh().catchError((_) {}));
    } on Object {
      // Not on screen: it loads fresh next time anyway.
    }
  }
}

final backupProvider = NotifierProvider<BackupController, BackupState>(BackupController.new);
