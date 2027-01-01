import 'dart:ui' show ImageFilter;

import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';
import 'package:video_player/video_player.dart';

import '../../api/models.g.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/px_image.dart';
import '../viewer/video_source.dart';
import '../viewer/viewer_screen.dart';
import 'memories_controller.dart';
import 'memories_strip.dart';

/// How long one photo stays on screen; a video runs for its own length.
const _photoMs = 5000;

/// Opens the story over everything (the root navigator, so the bottom bar
/// goes with it).
Future<void> openStory(BuildContext context, {required List<MemoryCard> cards, int initial = 0}) {
  HapticFeedback.lightImpact();
  return Navigator.of(context, rootNavigator: true).push(
    PageRouteBuilder<void>(
      opaque: false,
      transitionDuration: Px.medium,
      reverseTransitionDuration: Px.fast,
      pageBuilder: (context, a, b) => StoryScreen(cards: cards, initial: initial),
      transitionsBuilder: (context, a, b, child) => FadeTransition(
        opacity: CurvedAnimation(parent: a, curve: Curves.easeOut),
        child: child,
      ),
    ),
  );
}

/// A memory played back like a story: segmented progress at the top, photos
/// for five seconds each, videos muted to their end, tap the sides to step,
/// hold to pause, swipe down to leave. Swiping sideways changes memory.
class StoryScreen extends ConsumerStatefulWidget {
  const StoryScreen({super.key, required this.cards, this.initial = 0});
  final List<MemoryCard> cards;
  final int initial;

  @override
  ConsumerState<StoryScreen> createState() => _StoryScreenState();
}

class _StoryScreenState extends ConsumerState<StoryScreen> with SingleTickerProviderStateMixin {
  late final PageController _pages = PageController(initialPage: widget.initial);
  late final AnimationController _progress = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: _photoMs),
  )..addStatusListener(_onProgress);

  late int _card = widget.initial;
  int _item = 0;
  bool _paused = false;
  double _dragY = 0;
  VideoPlayerController? _video;

  MemoryCard get _current => widget.cards[_card];
  TimelineAsset? get _asset => _item < _current.items.length ? _current.items[_item] : null;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => _play());
  }

  @override
  void dispose() {
    _progress.dispose();
    _pages.dispose();
    _dropVideo();
    super.dispose();
  }

  void _onProgress(AnimationStatus s) {
    if (s == AnimationStatus.completed) _next();
  }

  /// Starts the item on screen: a video gets a muted player and lends the
  /// progress bar its length.
  void _play() {
    final a = _asset;
    if (a == null) return;
    _dropVideo();
    final ms = a.type == 'video' ? (a.durationMs ?? _photoMs.toDouble()).round().clamp(1000, 60000) : _photoMs;
    _progress.duration = Duration(milliseconds: ms);
    _progress.forward(from: 0);
    if (_paused) _progress.stop();
    if (a.type != 'video') return;
    _openVideo(a.id);
  }

  Future<void> _openVideo(String id) async {
    final src = await resolveVideo(ref.read(apiProvider), id);
    if (!mounted || _asset?.id != id || _video != null) return;
    _playSource(id, src);
  }

  void _playSource(String id, VideoSource src) {
    final c = src.controller(ref.read(authHeadersProvider), options: VideoPlayerOptions(mixWithOthers: true));
    _video = c;
    c.initialize().then(
      (_) async {
        if (!mounted || _video != c) return;
        await c.setVolume(0);
        if (!_paused) await c.play();
        if (mounted && _video == c) setState(() {});
      },
      onError: (_) {
        final f = src.fallback;
        if (!mounted || _video != c || f == null) return;
        _dropVideo();
        _playSource(id, f);
      },
    );
  }

  void _dropVideo() {
    final c = _video;
    _video = null;
    c?.dispose();
  }

  void _next() {
    if (_item + 1 < _current.items.length) {
      setState(() => _item++);
      _play();
    } else if (_card + 1 < widget.cards.length) {
      _pages.nextPage(duration: Px.medium, curve: Px.emphasized);
    } else {
      Navigator.of(context).maybePop();
    }
  }

  void _prev() {
    if (_item > 0) {
      setState(() => _item--);
      _play();
    } else if (_card > 0) {
      _pages.previousPage(duration: Px.medium, curve: Px.emphasized);
    }
  }

  void _setPaused(bool on) {
    if (_paused == on) return;
    setState(() => _paused = on);
    if (on) {
      _progress.stop();
      _video?.pause();
    } else {
      _progress.forward();
      _video?.play();
    }
  }

  void _onCard(int i) {
    setState(() {
      _card = i;
      _item = 0;
    });
    _play();
  }

  /// Hands the memory over to the normal viewer, paused where it stood.
  Future<void> _openInViewer() async {
    final a = _asset;
    if (a == null) return;
    _setPaused(true);
    await openViewerFor(context, source: storyViewerSource(_current.id), assetId: a.id);
    if (mounted) _setPaused(false);
  }

  void _onTapUp(TapUpDetails d, double width) {
    HapticFeedback.selectionClick();
    if (d.localPosition.dx < width * 0.33) {
      _prev();
    } else {
      _next();
    }
  }

  @override
  Widget build(BuildContext context) {
    final reduced = MediaQuery.disableAnimationsOf(context);
    return Scaffold(
      backgroundColor: Colors.black,
      body: LayoutBuilder(
        builder: (context, box) => GestureDetector(
          behavior: HitTestBehavior.opaque,
          onTapUp: (d) => _onTapUp(d, box.maxWidth),
          onLongPressStart: (_) => _setPaused(true),
          onLongPressEnd: (_) => _setPaused(false),
          onLongPressCancel: () => _setPaused(false),
          onVerticalDragUpdate: (d) => setState(() => _dragY = (_dragY + d.delta.dy).clamp(0, 400)),
          onVerticalDragEnd: (d) {
            if (_dragY > 110 || d.primaryVelocity! > 700) {
              Navigator.of(context).maybePop();
            } else {
              setState(() => _dragY = 0);
            }
          },
          child: Transform.translate(
            offset: Offset(0, _dragY),
            child: Stack(
              children: [
                Positioned.fill(
                  child: PageView.builder(
                    controller: _pages,
                    itemCount: widget.cards.length,
                    onPageChanged: _onCard,
                    itemBuilder: (context, i) => i == _card
                        ? _StoryPage(progress: _progress, asset: _asset, video: _video, kenBurns: !reduced && !_paused)
                        : _StoryPage(progress: _progress, asset: coverOf(widget.cards[i]), video: null, kenBurns: false),
                  ),
                ),
                Positioned(left: 0, right: 0, top: 0, child: _header(context)),
                Positioned(
                  left: 0,
                  right: 0,
                  bottom: MediaQuery.paddingOf(context).bottom + Px.s4,
                  child: Center(
                    child: TextButton.icon(
                      onPressed: _openInViewer,
                      icon: const Icon(Icons.photo_library_outlined, size: 18),
                      label: const Text('Open in viewer'),
                      style: TextButton.styleFrom(
                        foregroundColor: Colors.white,
                        backgroundColor: Colors.white24,
                        padding: const EdgeInsets.symmetric(horizontal: Px.s4, vertical: Px.s3),
                        shape: const StadiumBorder(),
                      ),
                    ),
                  ),
                ),
                Positioned(
                  right: Px.s2,
                  top: MediaQuery.paddingOf(context).top + Px.s1,
                  child: IconButton(
                    icon: const Icon(Icons.close_rounded, color: Colors.white),
                    tooltip: 'Close',
                    onPressed: () => Navigator.of(context).maybePop(),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  Widget _header(BuildContext context) {
    final card = _current;
    return Container(
      padding: EdgeInsets.fromLTRB(Px.s3, MediaQuery.paddingOf(context).top + Px.s2, Px.s10, Px.s6),
      decoration: const BoxDecoration(
        gradient: LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: [Color(0xB3000000), Color(0x00000000)]),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          AnimatedBuilder(
            animation: _progress,
            builder: (context, _) => Row(
              children: [
                for (var n = 0; n < card.items.length; n++) ...[
                  if (n > 0) const SizedBox(width: 3),
                  Expanded(
                    child: ClipRRect(
                      borderRadius: BorderRadius.circular(2),
                      child: LinearProgressIndicator(
                        value: n < _item
                            ? 1
                            : n == _item
                            ? _progress.value
                            : 0,
                        minHeight: 2.5,
                        backgroundColor: Colors.white24,
                        valueColor: const AlwaysStoppedAnimation(Colors.white),
                      ),
                    ),
                  ),
                ],
              ],
            ),
          ),
          const SizedBox(height: Px.s3),
          Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      card.title,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(color: Colors.white, fontSize: 18, fontWeight: FontWeight.w700),
                    ),
                    Text(
                      card.subtitle,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(color: Colors.white.withValues(alpha: 0.75), fontSize: 12),
                    ),
                  ],
                ),
              ),
              if (_paused) const Icon(Icons.pause_rounded, color: Colors.white70, size: 20),
            ],
          ),
        ],
      ),
    );
  }
}

/// One frame of a story: the photo (with a slow Ken Burns drift) or the video.
class _StoryPage extends ConsumerWidget {
  const _StoryPage({required this.progress, required this.asset, required this.video, required this.kenBurns});
  final Animation<double> progress;
  final TimelineAsset? asset;
  final VideoPlayerController? video;
  final bool kenBurns;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final a = asset;
    if (a == null) return const SizedBox.shrink();
    final v = video;
    final ready = v != null && v.value.isInitialized && v.value.aspectRatio > 0;
    final image = PxImage(
      image: assetImage(ref, a, size: 'preview'),
      hash: a.thumbhash,
      fit: BoxFit.contain,
    );
    return Stack(
      fit: StackFit.expand,
      children: [
        // The letterbox bars get a blurred, darkened copy of the same photo.
        ImageFiltered(
          imageFilter: ImageFilter.blur(sigmaX: 28, sigmaY: 28, tileMode: TileMode.clamp),
          child: Transform.scale(
            scale: 1.2,
            child: PxImage(
              image: assetImage(ref, a, size: 'thumb'),
              hash: a.thumbhash,
            ),
          ),
        ),
        const ColoredBox(color: Color(0x8C000000)),
        if (kenBurns)
          AnimatedBuilder(
            animation: progress,
            builder: (context, child) => Transform.scale(scale: 1 + 0.08 * progress.value, child: child),
            child: image,
          )
        else
          image,
        if (ready)
          Center(
            child: AspectRatio(aspectRatio: v.value.aspectRatio, child: VideoPlayer(v)),
          ),
      ],
    );
  }
}
