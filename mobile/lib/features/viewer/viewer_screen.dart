import 'dart:async';

import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show ProviderListenable;
import 'package:material_ui/material_ui.dart';
import 'package:video_player/video_player.dart';
import 'package:wakelock_plus/wakelock_plus.dart';

import '../../api/api_error.dart';
import '../../api/models.g.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/px_image.dart';
import '../albums/album_picker.dart';
import '../editor/editor_screen.dart';
import '../sharing/share_link_sheet.dart';
import '../timeline/timeline_controller.dart';
import '../timeline/timeline_parts.dart';
import 'info_sheet.dart';
import 'video_controls.dart';
import 'video_source.dart';
import 'viewer_page.dart';

Object heroTagFor(String sourceId, String assetId) => 'px:$sourceId:$assetId';

Object viewerHeroTag(TimelineQuery q, String id) => heroTagFor(timelineSourceId(q), id);

String timelineSourceId(TimelineQuery q) => '${q.view}:${q.albumId ?? ''}';

/// What the viewer pages through and how its actions apply. A timeline, a
/// search result, a map cluster: anything with a list of assets.
class ViewerSource {
  const ViewerSource({required this.id, required this.items, required this.bulk, this.view = 'timeline', this.nearEdge, this.refresh});

  /// Hero tag namespace; must match the grid that opened the viewer.
  final String id;

  /// The list, newest first. Null or empty closes the viewer.
  final ProviderListenable<List<TimelineAsset>?> items;

  /// Runs a bulk action ('favorite', 'trash', ...) and updates the list.
  final Future<void> Function(ProviderContainer c, Set<String> ids, String action) bulk;

  /// 'timeline', 'favorites', 'archive', 'trash' or 'album': picks the actions.
  final String view;

  /// Told the index on screen, to load more near the ends.
  final void Function(ProviderContainer c, int index)? nearEdge;

  /// Re-reads the list (after an undo).
  final Future<void> Function(ProviderContainer c)? refresh;
}

/// The viewer over one timeline (main, favorites, an album, ...).
ViewerSource timelineSource(TimelineQuery q) => ViewerSource(
  id: timelineSourceId(q),
  items: timelineProvider(q).select((v) => v.value?.flat),
  view: q.view,
  bulk: (c, ids, action) => c.read(timelineProvider(q).notifier).bulk(ids, action),
  refresh: (c) => c.read(timelineProvider(q).notifier).refresh(),
  nearEdge: (c, i) {
    final d = c.read(timelineProvider(q)).value;
    if (d == null) return;
    final list = d.flat;
    final m = d.monthOfIndex(i);
    final bi = m == null ? -1 : d.buckets.indexWhere((b) => b.month == m);
    if (bi < 0) return;
    final ctrl = c.read(timelineProvider(q).notifier);
    if (i >= list.length - 4 && bi + 1 < d.buckets.length) ctrl.loadMonth(d.buckets[bi + 1].month);
    if (i <= 3 && bi > 0) ctrl.loadMonth(d.buckets[bi - 1].month);
  },
);

/// Opens the full-screen viewer over the current screen. [onShow] is told
/// which asset is on screen so the grid behind can keep it in view, which
/// is what makes the hero fly back to the right tile.
Future<void> openViewer(BuildContext context, {required TimelineQuery query, required String assetId, ValueChanged<String>? onShow}) =>
    openViewerFor(context, source: timelineSource(query), assetId: assetId, onShow: onShow);

Future<void> openViewerFor(BuildContext context, {required ViewerSource source, required String assetId, ValueChanged<String>? onShow}) {
  HapticFeedback.lightImpact();
  return Navigator.of(context, rootNavigator: true).push(
    PageRouteBuilder<void>(
      opaque: false,
      transitionDuration: const Duration(milliseconds: 320),
      reverseTransitionDuration: const Duration(milliseconds: 260),
      pageBuilder: (context, a, b) => ViewerScreen(source: source, initialId: assetId, onShow: onShow),
      transitionsBuilder: (context, a, b, child) => FadeTransition(
        opacity: CurvedAnimation(parent: a, curve: Curves.easeOut),
        child: child,
      ),
    ),
  );
}

class ViewerScreen extends ConsumerStatefulWidget {
  const ViewerScreen({super.key, required this.source, required this.initialId, this.onShow});
  final ViewerSource source;
  final String initialId;
  final ValueChanged<String>? onShow;

  @override
  ConsumerState<ViewerScreen> createState() => _ViewerScreenState();
}

class _ViewerScreenState extends ConsumerState<ViewerScreen> with SingleTickerProviderStateMixin {
  late String _id = widget.initialId;
  int _index = 0;
  late final PageController _pages;
  bool _chrome = true;
  bool _zoomed = false;
  // Dismiss drag offset. A notifier, not setState, so a drag frame does not
  // rebuild the PageView.
  final _dy = ValueNotifier(0.0);
  double _settleFrom = 0;
  late final AnimationController _settle = AnimationController(vsync: this, duration: const Duration(milliseconds: 220))
    ..addListener(() => _dy.value = _settleFrom * (1 - Curves.easeOutCubic.transform(_settle.value)));

  // The one video player: made for the video on screen, thrown away when
  // it is swiped off so a long scroll never holds more than one decoder.
  VideoPlayerController? _video;
  String? _videoId;
  Timer? _videoTimer;
  Timer? _stallTimer;
  VideoSource? _videoSource;
  bool _muted = false;
  bool _wake = false;

  ViewerSource get _src => widget.source;
  ProviderContainer get _container => ProviderScope.containerOf(context, listen: false);
  List<TimelineAsset> _list() => ref.read(_src.items) ?? const [];

  // id -> index for the current list, rebuilt only when the list changes.
  List<TimelineAsset>? _indexed;
  Map<String, int> _indexOf = const {};
  Map<String, int> _indexFor(List<TimelineAsset> list) {
    if (!identical(list, _indexed)) {
      _indexed = list;
      _indexOf = {for (var i = 0; i < list.length; i++) list[i].id: i};
    }
    return _indexOf;
  }

  @override
  void initState() {
    super.initState();
    _index = _indexFor(_list())[_id] ?? 0;
    _pages = PageController(initialPage: _index);
    ref.listenManual(_src.items, (prev, next) {
      final list = next ?? const <TimelineAsset>[];
      if (list.isEmpty) {
        if (mounted) Navigator.of(context).maybePop();
        return;
      }
      var i = _indexFor(list)[_id] ?? -1;
      if (i < 0) {
        // The photo on screen was trashed or archived: show its neighbour.
        i = _index.clamp(0, list.length - 1);
        _id = list[i].id;
        widget.onShow?.call(_id);
      }
      if (i != _index) {
        _index = i;
        if (_pages.hasClients) _pages.jumpToPage(i);
      }
      _syncVideo();
    });
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _prefetch(_index);
      _syncVideo(now: true);
    });
  }

  @override
  void dispose() {
    SystemChrome.setEnabledSystemUIMode(SystemUiMode.edgeToEdge);
    _dropVideo();
    _pages.dispose();
    _settle.dispose();
    _dy.dispose();
    super.dispose();
  }

  void _onPage(int i) {
    final list = _list();
    if (i < 0 || i >= list.length) return;
    setState(() {
      _index = i;
      _id = list[i].id;
      _syncVideo();
    });
    widget.onShow?.call(_id);
    _prefetch(i);
  }

  /// Makes sure the player matches the page on screen. Callers rebuild.
  void _syncVideo({bool now = false}) {
    final list = _list();
    final cur = _index < list.length ? list[_index] : null;
    final want = cur != null && cur.type == 'video' ? cur.id : null;
    if (want == _videoId) return;
    _dropVideo();
    if (want == null) return;
    _videoId = want;
    // A short wait so flinging past a video does not open a connection.
    _videoTimer = Timer(now ? Duration.zero : const Duration(milliseconds: 180), () => _startVideo(want));
  }

  Future<void> _startVideo(String id) async {
    if (!mounted || _videoId != id) return;
    final src = await resolveVideo(ref.read(apiProvider), id);
    if (!mounted || _videoId != id) return;
    _openSource(id, src, Duration.zero);
  }

  /// Plays [src]; if the original cannot be decoded, or stalls for a long time
  /// on a slow connection, switches to the converted stream at the same spot.
  void _openSource(String id, VideoSource src, Duration at) {
    final c = src.controller(ref.read(authHeadersProvider));
    c.addListener(_onVideoValue);
    final old = _video;
    old?.removeListener(_onVideoValue);
    _stallTimer?.cancel();
    _stallTimer = null;
    _videoSource = src;
    setState(() => _video = c);
    // Let the player widget switch to the new controller before freeing the old one.
    if (old != null) WidgetsBinding.instance.addPostFrameCallback((_) => old.dispose());
    c
        .initialize()
        .then((_) async {
          if (_video != c || !mounted) return;
          await c.setVolume(_muted ? 0 : 1);
          if (at > Duration.zero) await c.seekTo(at);
          if (_video != c || !mounted) return;
          setState(() {});
          await c.play();
        })
        .catchError((_) {
          if (_video != c || !mounted) return;
          final f = src.fallback;
          if (f != null) return _openSource(id, f, at);
          setState(() {});
        });
  }

  void _watchStall() {
    final c = _video;
    final f = _videoSource?.fallback;
    if (c == null || f == null || !c.value.isInitialized) return;
    if (c.value.isBuffering && c.value.isPlaying) {
      _stallTimer ??= Timer(const Duration(seconds: 7), () {
        _stallTimer = null;
        final id = _videoId;
        if (!mounted || _video != c || id == null || !c.value.isBuffering) return;
        _openSource(id, f, c.value.position);
      });
    } else {
      _stallTimer?.cancel();
      _stallTimer = null;
    }
  }

  void _retryVideo() {
    final id = _videoId;
    _dropVideo();
    if (id == null) return;
    _videoId = id;
    _startVideo(id);
  }

  void _dropVideo() {
    _videoTimer?.cancel();
    _videoTimer = null;
    _stallTimer?.cancel();
    _stallTimer = null;
    _videoSource = null;
    final c = _video;
    _video = null;
    _videoId = null;
    if (c != null) {
      c.removeListener(_onVideoValue);
      c.dispose();
    }
    _keepAwake(false);
  }

  void _onVideoValue() {
    _keepAwake(_video?.value.isPlaying ?? false);
    _watchStall();
  }

  /// The screen stays on while a video plays.
  void _keepAwake(bool on) {
    if (on == _wake) return;
    _wake = on;
    WakelockPlus.toggle(enable: on).catchError((_) {});
  }

  void _toggleMute() {
    setState(() => _muted = !_muted);
    _video?.setVolume(_muted ? 0 : 1);
  }

  void _togglePlay() {
    final c = _video;
    if (c != null) toggleVideo(c);
  }

  /// Warms the neighbours' previews and loads more near the edges.
  void _prefetch(int i) {
    final list = _list();
    if (!mounted || list.isEmpty) return;
    for (final k in [i + 1, i - 1]) {
      if (k >= 0 && k < list.length) precacheImage(assetImage(ref, list[k], size: 'preview'), context).catchError((_) {});
    }
    _src.nearEdge?.call(_container, i);
  }

  void _toggleChrome() {
    setState(() => _chrome = !_chrome);
    SystemChrome.setEnabledSystemUIMode(_chrome ? SystemUiMode.edgeToEdge : SystemUiMode.immersiveSticky);
  }

  void _go(int dir) {
    final list = _list();
    final t = _index + dir;
    if (t < 0 || t >= list.length) return;
    _pages.animateToPage(t, duration: Px.medium, curve: Px.emphasized);
  }

  void _close() => Navigator.of(context).maybePop();

  Future<void> _act(String action) async {
    final list = _list();
    if (_index >= list.length) return;
    final a = list[_index];
    if (action == 'delete' && !await confirmDeleteForever(context, 1)) return;
    if (!mounted) return;
    final messenger = ScaffoldMessenger.of(context);
    final container = _container;
    final ids = {a.id};
    HapticFeedback.lightImpact();
    try {
      await _src.bulk(container, ids, action);
      if (action == 'favorite' || action == 'unfavorite') return;
      final undo = switch (action) {
        'trash' => 'restore',
        'archive' => 'unarchive',
        _ => null,
      };
      messenger.showSnackBar(
        SnackBar(
          content: Text('1 item ${bulkVerb(action)}'),
          persist: false,
          action: undo == null
              ? null
              : SnackBarAction(
                  label: 'Undo',
                  // The viewer may be closed by now, so this uses the container, not ref.
                  onPressed: () => _src.bulk(container, ids, undo).then((_) => _src.refresh?.call(container)).catchError((_) {}),
                ),
        ),
      );
    } catch (e) {
      messenger.showSnackBar(SnackBar(content: Text(ApiError.from(e).message)));
    }
  }

  /// Only owned photos can be edited; videos have no editor.
  Future<void> _edit() async {
    final list = _list();
    if (_index >= list.length) return;
    final a = list[_index];
    if (a.type != 'image') return;
    final container = _container;
    final updated = await openEditor(context, a.id);
    // A new render means a new editedAt, which is what the image URLs key on.
    if (updated != null) await _src.refresh?.call(container);
  }

  void _info() {
    final list = _list();
    if (_index < list.length) showInfoSheet(context, list[_index].id);
  }

  // Swipe down (or up) to dismiss, like every modern photo app.
  void _dragUpdate(DragUpdateDetails d) {
    _settle.stop();
    _dy.value += d.delta.dy;
  }

  void _dragEnd(DragEndDetails d) {
    final v = d.primaryVelocity ?? 0;
    if (_dy.value.abs() > 110 || v.abs() > 900) {
      _close();
      return;
    }
    _settleFrom = _dy.value;
    _settle.forward(from: 0);
  }

  /// The gesture arena (or a pointer cancel) took the drag: spring back.
  void _dragCancel() {
    if (_dy.value == 0) return;
    _settleFrom = _dy.value;
    _settle.forward(from: 0);
  }

  @override
  Widget build(BuildContext context) {
    final list = ref.watch(_src.items) ?? const <TimelineAsset>[];
    final indexOf = _indexFor(list);
    final wide = MediaQuery.sizeOf(context).width >= 840;
    final cur = _index < list.length ? list[_index] : null;
    final (date, time) = cur == null ? ('', '') : viewerTitle(cur);
    // Photos shared into an album (or by a Duo partner) are read-only for you:
    // the server ignores bulk actions on them, so only their owner gets them.
    final myId = ref.watch(authProvider.select((a) => a.value?.user?.id));
    final mine = cur == null || cur.ownerId == null || cur.ownerId == myId;

    final pages = PageView.builder(
      controller: _pages,
      physics: _zoomed ? const NeverScrollableScrollPhysics() : const PageScrollPhysics(parent: BouncingScrollPhysics()),
      onPageChanged: _onPage,
      itemCount: list.length,
      allowImplicitScrolling: true,
      findChildIndexCallback: (key) => indexOf[(key as ValueKey<String>).value],
      itemBuilder: (context, i) => Padding(
        key: ValueKey(list[i].id),
        padding: const EdgeInsets.symmetric(horizontal: 6),
        child: ViewerPage(
          asset: list[i],
          heroTag: heroTagFor(_src.id, list[i].id),
          onTap: _toggleChrome,
          onZoomChanged: (z) => setState(() => _zoomed = z),
          video: list[i].id == _videoId ? _video : null,
          current: i == _index,
          chrome: _chrome,
          onVideoRetry: _retryVideo,
        ),
      ),
    );

    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: overlayStyleFor(dark: true),
      child: CallbackShortcuts(
        bindings: {
          const SingleActivator(LogicalKeyboardKey.arrowLeft): () => _go(-1),
          const SingleActivator(LogicalKeyboardKey.arrowRight): () => _go(1),
          const SingleActivator(LogicalKeyboardKey.escape): _close,
          const SingleActivator(LogicalKeyboardKey.space): _togglePlay,
          const SingleActivator(LogicalKeyboardKey.keyM): _toggleMute,
          const SingleActivator(LogicalKeyboardKey.keyI): _info,
          const SingleActivator(LogicalKeyboardKey.keyF): () => cur == null || !mine ? null : _act(cur.isFavorite ? 'unfavorite' : 'favorite'),
          const SingleActivator(LogicalKeyboardKey.delete): () => mine ? _act(_src.view == 'trash' ? 'delete' : 'trash') : null,
        },
        child: Focus(
          autofocus: true,
          child: Scaffold(
            backgroundColor: Colors.transparent,
            body: ValueListenableBuilder<double>(
              valueListenable: _dy,
              child: pages,
              builder: (context, dy, pages) {
                final p = (dy.abs() / 420).clamp(0.0, 1.0);
                final chromeOpacity = _chrome ? (1 - p * 3).clamp(0.0, 1.0) : 0.0;
                return Stack(
                  children: [
                    Positioned.fill(
                      child: ColoredBox(color: Colors.black.withValues(alpha: 1 - p)),
                    ),
                    Positioned.fill(
                      child: GestureDetector(
                        onVerticalDragUpdate: _zoomed ? null : _dragUpdate,
                        onVerticalDragEnd: _zoomed ? null : _dragEnd,
                        onVerticalDragCancel: _zoomed ? null : _dragCancel,
                        child: Transform.translate(
                          offset: Offset(0, dy),
                          child: Transform.scale(scale: 1 - p * 0.3, child: pages),
                        ),
                      ),
                    ),
                    // Top bar.
                    Positioned(
                      left: 0,
                      right: 0,
                      top: 0,
                      child: IgnorePointer(
                        ignoring: chromeOpacity == 0,
                        child: AnimatedOpacity(
                          opacity: chromeOpacity,
                          duration: Px.fast,
                          child: _Scrim(
                            top: true,
                            child: Row(
                              children: [
                                IconButton(
                                  tooltip: 'Back',
                                  onPressed: _close,
                                  icon: const Icon(Icons.arrow_back_rounded, color: Colors.white),
                                ),
                                const SizedBox(width: Px.s1),
                                Expanded(
                                  child: Column(
                                    crossAxisAlignment: CrossAxisAlignment.start,
                                    mainAxisSize: MainAxisSize.min,
                                    children: [
                                      Text(
                                        date,
                                        style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w600, fontSize: 16),
                                      ),
                                      if (time.isNotEmpty) Text(time, style: TextStyle(color: Colors.white.withValues(alpha: 0.75), fontSize: 13)),
                                    ],
                                  ),
                                ),
                                IconButton(
                                  tooltip: 'Info (I)',
                                  onPressed: _info,
                                  icon: const Icon(Icons.info_outline_rounded, color: Colors.white),
                                ),
                                const SizedBox(width: Px.s2),
                              ],
                            ),
                          ),
                        ),
                      ),
                    ),
                    // Bottom actions.
                    Positioned(
                      left: 0,
                      right: 0,
                      bottom: 0,
                      child: IgnorePointer(
                        ignoring: chromeOpacity == 0,
                        child: AnimatedOpacity(
                          opacity: chromeOpacity,
                          duration: Px.fast,
                          child: _Scrim(
                            top: false,
                            child: Column(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                if (_video != null && cur?.id == _videoId)
                                  Padding(
                                    padding: const EdgeInsets.only(bottom: Px.s1),
                                    child: VideoBar(video: _video!, muted: _muted, onMute: _toggleMute, fallbackMs: cur?.durationMs),
                                  ),
                                Row(
                                  mainAxisAlignment: MainAxisAlignment.spaceEvenly,
                                  children: cur == null ? const [] : _actions(cur, mine: mine),
                                ),
                              ],
                            ),
                          ),
                        ),
                      ),
                    ),
                    if (wide && chromeOpacity > 0) ...[
                      Positioned(
                        left: Px.s4,
                        top: 0,
                        bottom: 0,
                        child: Center(
                          child: _SideButton(icon: Icons.chevron_left_rounded, onTap: _index > 0 ? () => _go(-1) : null),
                        ),
                      ),
                      Positioned(
                        right: Px.s4,
                        top: 0,
                        bottom: 0,
                        child: Center(
                          child: _SideButton(icon: Icons.chevron_right_rounded, onTap: _index < list.length - 1 ? () => _go(1) : null),
                        ),
                      ),
                    ],
                  ],
                );
              },
            ),
          ),
        ),
      ),
    );
  }

  List<Widget> _actions(TimelineAsset a, {required bool mine}) {
    Widget btn(IconData icon, String label, VoidCallback onTap, {Color? color}) => _ActionButton(icon: icon, label: label, onTap: onTap, color: color);
    // Someone else's photo in a shared album: look, do not touch.
    if (!mine) return [btn(Icons.info_outline_rounded, 'Info', _info)];
    if (_src.view == 'trash') {
      return [btn(Icons.restore_rounded, 'Restore', () => _act('restore')), btn(Icons.delete_forever_rounded, 'Delete', () => _act('delete'))];
    }
    if (_src.view == 'locked') {
      return [
        btn(Icons.lock_open_rounded, 'Move out', () => _act('unlock')),
        btn(Icons.info_outline_rounded, 'Info', _info),
        btn(Icons.delete_forever_rounded, 'Delete', () => _act('delete')),
      ];
    }
    return [
      btn(Icons.ios_share_rounded, 'Share', () => showShareLinkSheet(context, assetIds: [a.id])),
      if (a.type == 'image') btn(Icons.tune_rounded, 'Edit', _edit),
      btn(
        a.isFavorite ? Icons.favorite_rounded : Icons.favorite_border_rounded,
        a.isFavorite ? 'Favorited' : 'Favorite',
        () => _act(a.isFavorite ? 'unfavorite' : 'favorite'),
        color: a.isFavorite ? Px.favorite : null,
      ),
      btn(Icons.library_add_outlined, 'Add to', () => addToAlbum(context, {a.id}, excludeAlbumId: _src.view == 'album' ? _albumIdOf(_src.id) : null)),
      if (_src.view == 'archive')
        btn(Icons.unarchive_outlined, 'Unarchive', () => _act('unarchive'))
      else
        btn(Icons.archive_outlined, 'Archive', () => _act('archive')),
      btn(Icons.delete_outline_rounded, 'Trash', () => _act('trash')),
    ];
  }
}

/// `album:<id>` source ids carry the album (see [timelineSourceId]).
String? _albumIdOf(String sourceId) {
  final i = sourceId.indexOf(':');
  final id = i < 0 ? '' : sourceId.substring(i + 1);
  return id.isEmpty ? null : id;
}

class _Scrim extends StatelessWidget {
  const _Scrim({required this.top, required this.child});
  final bool top;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    return DecoratedBox(
      decoration: BoxDecoration(
        gradient: LinearGradient(
          begin: top ? Alignment.topCenter : Alignment.bottomCenter,
          end: top ? Alignment.bottomCenter : Alignment.topCenter,
          colors: [Colors.black.withValues(alpha: 0.6), Colors.black.withValues(alpha: 0)],
        ),
      ),
      child: SafeArea(
        top: top,
        bottom: !top,
        child: Padding(padding: EdgeInsets.fromLTRB(Px.s1, top ? Px.s1 : Px.s4, Px.s1, top ? Px.s4 : Px.s2), child: child),
      ),
    );
  }
}

class _ActionButton extends StatelessWidget {
  const _ActionButton({required this.icon, required this.label, required this.onTap, this.color});
  final IconData icon;
  final String label;
  final VoidCallback onTap;
  final Color? color;

  @override
  Widget build(BuildContext context) {
    return InkResponse(
      onTap: onTap,
      radius: 36,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: Px.s3, vertical: Px.s2),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            AnimatedSwitcher(
              duration: Px.fast,
              transitionBuilder: (c, a) => ScaleTransition(scale: a, child: c),
              child: Icon(icon, key: ValueKey(icon), color: color ?? Colors.white),
            ),
            const SizedBox(height: 4),
            Text(label, style: TextStyle(color: Colors.white.withValues(alpha: 0.85), fontSize: 12)),
          ],
        ),
      ),
    );
  }
}

class _SideButton extends StatelessWidget {
  const _SideButton({required this.icon, required this.onTap});
  final IconData icon;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    return AnimatedOpacity(
      opacity: onTap == null ? 0 : 1,
      duration: Px.fast,
      child: Material(
        color: Colors.black.withValues(alpha: 0.4),
        shape: const CircleBorder(),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: onTap,
          child: Padding(
            padding: const EdgeInsets.all(10),
            child: Icon(icon, color: Colors.white, size: 30),
          ),
        ),
      ),
    );
  }
}
