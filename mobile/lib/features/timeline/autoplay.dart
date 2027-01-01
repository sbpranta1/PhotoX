import 'dart:async';

import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:flutter/scheduler.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:video_player/video_player.dart';

import '../../api/models.g.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../backup/backup_screen.dart' show RadioListTileLike;

/// When big grid tiles play their few silent seconds (like Google Photos).
enum AutoplayMode {
  wifi('On Wi-Fi only', 'Saves mobile data'),
  always('Always', 'Also on mobile data'),
  off('Off', 'Tiles stay still');

  const AutoplayMode(this.label, this.detail);
  final String label;
  final String detail;
}

class AutoplayModeNotifier extends Notifier<AutoplayMode> {
  static const prefKey = 'autoplay_mode';

  @override
  AutoplayMode build() {
    _load();
    return AutoplayMode.wifi;
  }

  Future<void> _load() async {
    try {
      final v = (await SharedPreferences.getInstance()).getString(prefKey);
      final m = AutoplayMode.values.where((e) => e.name == v).firstOrNull;
      if (m != null && ref.mounted && m != state) state = m;
    } catch (_) {}
  }

  Future<void> set(AutoplayMode m) async {
    state = m;
    try {
      await (await SharedPreferences.getInstance()).setString(prefKey, m.name);
    } catch (_) {}
  }
}

final autoplayModeProvider = NotifierProvider<AutoplayModeNotifier, AutoplayMode>(AutoplayModeNotifier.new);

bool _isWifi(List<ConnectivityResult> r) => r.contains(ConnectivityResult.wifi) || r.contains(ConnectivityResult.ethernet);

/// True on Wi-Fi or Ethernet. False when it can't be told (tests, a missing plugin).
final onWifiProvider = StreamProvider<bool>((ref) async* {
  final c = Connectivity();
  try {
    yield _isWifi(await c.checkConnectivity());
  } catch (_) {
    yield false;
    return;
  }
  yield* c.onConnectivityChanged.map(_isWifi).handleError((Object _) {});
});

/// Whether grid clips may play right now (setting + network).
final autoplayAllowedProvider = Provider<bool>((ref) {
  return switch (ref.watch(autoplayModeProvider)) {
    AutoplayMode.off => false,
    AutoplayMode.always => true,
    AutoplayMode.wifi => ref.watch(onWifiProvider).value ?? false,
  };
});

/// The clip a grid tile plays, or null. Only asked for once the server says it
/// exists (`hasClip`): a video plays its own, a Live Photo its motion half's.
String? autoplayClipId(TimelineAsset a) {
  if (a.hasClip != true) return null;
  return a.type == 'video' ? a.id : a.livePhotoVideoId;
}

/// Which tiles play. At most [maxPlaying] at once: the most visible ones,
/// and nothing new starts while the grid is being flung.
class AutoplayCoordinator {
  AutoplayCoordinator() {
    _life = AppLifecycleListener(
      onStateChange: (s) {
        _foreground = s == AppLifecycleState.resumed;
        _schedule();
      },
    );
  }

  static const maxPlaying = 2;

  /// Share of a tile that must be on screen before it plays.
  static const minVisible = 0.6;

  late final AppLifecycleListener _life;
  final _vis = <AutoplaySlot, ({double fraction, double top})>{};
  var _playing = <AutoplaySlot>{};
  bool _foreground = true;
  bool _scrolling = false;
  bool _pending = false;
  bool _disposed = false;

  /// Clips that failed to open, and when to try again. A slow network is often
  /// fine a minute later, so a failure backs off (30 s, doubling, up to 10 min)
  /// instead of leaving the tile still for the whole session.
  final _failed = <String, ({int count, DateTime retryAt})>{};

  @visibleForTesting
  DateTime Function() now = DateTime.now;

  bool isBroken(String clipId) {
    final f = _failed[clipId];
    return f != null && now().isBefore(f.retryAt);
  }

  void markFailed(String clipId) {
    final n = (_failed[clipId]?.count ?? 0) + 1;
    _failed[clipId] = (count: n, retryAt: now().add(Duration(seconds: (30 << (n - 1).clamp(0, 5)).clamp(30, 600))));
  }

  /// A playing tile could not open its clip: stop it and let the next best one play.
  void failed(AutoplaySlot slot) {
    markFailed(slot.clipId);
    if (_playing.remove(slot)) slot.setActive(false);
    _schedule();
  }

  Set<AutoplaySlot> get playing => Set.unmodifiable(_playing);

  void report(AutoplaySlot slot, double fraction, double top) {
    if (fraction <= 0) {
      if (_vis.remove(slot) == null) return;
    } else {
      _vis[slot] = (fraction: fraction, top: top);
    }
    _schedule();
  }

  void remove(AutoplaySlot slot) {
    _vis.remove(slot);
    if (_playing.remove(slot)) slot.setActive(false);
    _schedule();
  }

  void setScrolling(bool v) {
    if (_scrolling == v) return;
    _scrolling = v;
    _schedule();
  }

  void _schedule() {
    if (_pending || _disposed) return;
    _pending = true;
    scheduleMicrotask(() {
      _pending = false;
      if (!_disposed) apply();
    });
  }

  /// Picks the tiles that play. Public for tests.
  void apply() {
    final ranked = _foreground
        ? (_vis.entries.where((e) => e.value.fraction >= minVisible && !isBroken(e.key.clipId)).toList()..sort((x, y) {
            // Already playing wins ties, so two similar tiles don't swap back and forth.
            final f = y.value.fraction.compareTo(x.value.fraction);
            if ((y.value.fraction - x.value.fraction).abs() > 0.05) return f;
            final p = (_playing.contains(y.key) ? 1 : 0) - (_playing.contains(x.key) ? 1 : 0);
            return p != 0 ? p : x.value.top.compareTo(y.value.top);
          }))
        : <MapEntry<AutoplaySlot, ({double fraction, double top})>>[];
    var want = ranked.take(maxPlaying).map((e) => e.key).toSet();
    // While flinging, keep what plays (if still visible) but start nothing new.
    if (_scrolling) want = want.intersection(_playing);
    for (final s in _playing.difference(want)) {
      s.setActive(false);
    }
    for (final s in want.difference(_playing)) {
      s.setActive(true);
    }
    _playing = want;
  }

  void dispose() {
    _disposed = true;
    _life.dispose();
    for (final s in _playing) {
      s.setActive(false);
    }
    _playing = {};
    _vis.clear();
  }
}

final autoplayCoordinatorProvider = Provider<AutoplayCoordinator>((ref) {
  final c = AutoplayCoordinator();
  ref.onDispose(c.dispose);
  return c;
});

/// One tile that may play. Implemented by [AutoplayClip]'s state.
abstract class AutoplaySlot {
  String get clipId;
  void setActive(bool active);
}

/// Opens a muted, looping clip. Swappable in tests (there is no video plugin there).
typedef ClipPlayerFactory = VideoPlayerController Function(Uri uri, Map<String, String> headers);

final clipPlayerFactoryProvider = Provider<ClipPlayerFactory>(
  (ref) =>
      (uri, headers) => VideoPlayerController.networkUrl(uri, httpHeaders: headers, videoPlayerOptions: VideoPlayerOptions(mixWithOthers: true)),
);

/// Sits over a big grid tile's thumbnail and fades the clip in when the
/// coordinator lets it play. Taps go through to the tile.
class AutoplayClip extends ConsumerStatefulWidget {
  const AutoplayClip({super.key, required this.clipId});
  final String clipId;

  @override
  ConsumerState<AutoplayClip> createState() => _AutoplayClipState();
}

class _AutoplayClipState extends ConsumerState<AutoplayClip> implements AutoplaySlot {
  ScrollPosition? _position;
  AutoplayCoordinator? _coord;
  VideoPlayerController? _c;

  /// The clip that just stopped, still on screen while it fades out.
  VideoPlayerController? _fading;
  bool _active = false;
  bool _shown = false;
  bool _enabled = false;
  int _gen = 0;

  @override
  String get clipId => widget.clipId;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final p = Scrollable.maybeOf(context)?.position;
    if (p != _position) {
      _position?.removeListener(_measureSoon);
      _position?.isScrollingNotifier.removeListener(_onScrolling);
      _position = p;
      p?.addListener(_measureSoon);
      p?.isScrollingNotifier.addListener(_onScrolling);
    }
    _measureSoon();
  }

  @override
  void didUpdateWidget(AutoplayClip old) {
    super.didUpdateWidget(old);
    if (old.clipId != widget.clipId) {
      _coord?.remove(this);
      _stop();
      _measureSoon();
    }
  }

  void _onScrolling() => _coord?.setScrolling(_position?.isScrollingNotifier.value ?? false);

  bool _measurePending = false;
  void _measureSoon() {
    if (_measurePending) return;
    _measurePending = true;
    SchedulerBinding.instance.addPostFrameCallback((_) {
      _measurePending = false;
      if (mounted) _measure();
    });
  }

  void _measure() {
    final coord = _coord;
    if (coord == null) return;
    if (!_enabled) return coord.report(this, 0, 0);
    final box = context.findRenderObject() as RenderBox?;
    final view = _position?.context.notificationContext?.findRenderObject() as RenderBox?;
    if (box == null || !box.attached || !box.hasSize || view == null || !view.attached || !view.hasSize) return coord.report(this, 0, 0);
    final r = box.localToGlobal(Offset.zero) & box.size;
    final v = view.localToGlobal(Offset.zero) & view.size;
    final i = r.intersect(v);
    final area = r.width * r.height;
    final f = i.width <= 0 || i.height <= 0 || area <= 0 ? 0.0 : (i.width * i.height) / area;
    coord.report(this, f, r.top);
  }

  @override
  void setActive(bool active) {
    if (_active == active) return;
    _active = active;
    active ? _start() : _stop();
  }

  Future<void> _start() async {
    final gen = ++_gen;
    final uri = ref.read(apiProvider).getAssetsByIdClipUrl(widget.clipId);
    final c = ref.read(clipPlayerFactoryProvider)(uri, ref.read(authHeadersProvider));
    _c = c;
    try {
      await c.initialize().timeout(const Duration(seconds: 12));
      if (gen != _gen || !mounted) return;
      await c.setVolume(0);
      await c.setLooping(true);
      c.addListener(_onFrame);
      await c.play();
    } catch (_) {
      if (gen != _gen) return;
      _stop();
      _coord?.failed(this);
    }
  }

  void _onFrame() {
    final c = _c;
    // Show it once a frame past the first is out, so the fade never reveals a black box.
    final ready = c != null && c.value.isInitialized && c.value.isPlaying && c.value.position > Duration.zero;
    if (ready != _shown && mounted && !_disposing) setState(() => _shown = ready);
  }

  void _stop() {
    _gen++;
    final c = _c;
    _c = null;
    _active = false;
    if (_shown && mounted && !_disposing) setState(() => _shown = false);
    _shown = false;
    if (c == null) return;
    c.removeListener(_onFrame);
    if (!c.value.isInitialized || !mounted || _disposing) {
      // Nothing on screen to fade (or no screen left): let it go after the frame.
      Future<void>.delayed(Px.fast, c.dispose);
      return;
    }
    // Keep it in the tree while the fade out runs over its last frame, then take it out and dispose.
    final old = _fading;
    _fading = c;
    if (old != null) WidgetsBinding.instance.addPostFrameCallback((_) => old.dispose());
    Future<void>.delayed(Px.fast, () {
      if (_fading != c) return; // Replaced by a newer fade, which disposes it.
      if (mounted && !_disposing) {
        setState(() => _fading = null);
        WidgetsBinding.instance.addPostFrameCallback((_) => c.dispose());
      } else {
        _fading = null;
        c.dispose();
      }
    });
  }

  bool _disposing = false;

  @override
  void dispose() {
    _disposing = true;
    _position?.removeListener(_measureSoon);
    _position?.isScrollingNotifier.removeListener(_onScrolling);
    _coord?.remove(this);
    _stop();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    _coord = ref.watch(autoplayCoordinatorProvider);
    final allowed = ref.watch(autoplayAllowedProvider) && !(MediaQuery.maybeDisableAnimationsOf(context) ?? false);
    // A covered route (the viewer open on top) turns tickers off: nothing plays under it.
    final enabled = allowed && TickerMode.valuesOf(context).enabled;
    if (enabled != _enabled) {
      _enabled = enabled;
      _measureSoon();
    }
    final c = _c ?? _fading;
    return IgnorePointer(
      child: AnimatedOpacity(
        opacity: _shown ? 1 : 0,
        duration: Px.fast,
        child: c == null || !c.value.isInitialized
            ? const SizedBox.expand()
            : ClipRect(
                child: FittedBox(
                  fit: BoxFit.cover,
                  child: SizedBox(width: c.value.size.width, height: c.value.size.height, child: VideoPlayer(c)),
                ),
              ),
      ),
    );
  }
}

/// Account sheet row for the setting.
class AutoplayTile extends ConsumerWidget {
  const AutoplayTile({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final mode = ref.watch(autoplayModeProvider);
    return ListTile(
      leading: const Icon(Icons.play_circle_outline_rounded),
      title: const Text('Autoplay videos'),
      subtitle: Text(mode.label),
      trailing: const Icon(Icons.chevron_right_rounded),
      onTap: () => showModalBottomSheet<void>(
        context: context,
        useRootNavigator: true,
        useSafeArea: true,
        showDragHandle: true,
        isScrollControlled: true,
        builder: (_) => const AutoplaySheet(),
      ),
    );
  }
}

class AutoplaySheet extends ConsumerWidget {
  const AutoplaySheet({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final mode = ref.watch(autoplayModeProvider);
    final t = Theme.of(context).textTheme;
    return SingleChildScrollView(
      padding: const EdgeInsets.fromLTRB(Px.s4, 0, Px.s4, Px.s6),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: Px.s4),
            child: Text('Autoplay videos', style: t.titleLarge),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(Px.s4, Px.s1, Px.s4, Px.s3),
            child: Text('Big tiles in Photos play a few silent seconds of videos and Live Photos.', style: t.bodyMedium),
          ),
          for (final m in AutoplayMode.values)
            RadioListTileLike(selected: m == mode, title: m.label, subtitle: m.detail, onTap: () => ref.read(autoplayModeProvider.notifier).set(m)),
        ],
      ),
    );
  }
}
