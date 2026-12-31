import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';
import 'package:video_player/video_player.dart';

import '../../api/models.g.dart';
import '../../core/format.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/px_image.dart';
import 'video_controls.dart';
import 'video_source.dart';

/// One full-screen photo or video: fitted to the screen, pinch / double-tap
/// zoom, and the grid thumbnail underneath while the preview streams in.
class ViewerPage extends ConsumerStatefulWidget {
  const ViewerPage({
    super.key,
    required this.asset,
    required this.heroTag,
    required this.onTap,
    required this.onZoomChanged,
    this.video,
    this.current = true,
    this.chrome = true,
    this.onVideoRetry,
  });
  final TimelineAsset asset;
  final Object heroTag;
  final VoidCallback onTap;
  final ValueChanged<bool> onZoomChanged;

  /// The player, given only to the page on screen; the viewer owns it.
  final VideoPlayerController? video;

  /// Whether this page is the one on screen (a Live photo stops when not).
  final bool current;
  final bool chrome;
  final VoidCallback? onVideoRetry;

  @override
  ConsumerState<ViewerPage> createState() => _ViewerPageState();
}

class _ViewerPageState extends ConsumerState<ViewerPage> with SingleTickerProviderStateMixin {
  final _tc = TransformationController();
  late final _anim = AnimationController(vsync: this, duration: const Duration(milliseconds: 260));
  Animation<Matrix4>? _tween;
  Offset _tapPos = Offset.zero;
  bool _zoomed = false;

  // Live photo: the short motion clip, fetched the first time it is played.
  VideoPlayerController? _live;
  bool _livePlaying = false;
  bool _holding = false;
  bool _liveOpening = false;
  // Bumped when the clip is dropped, so an open still in flight knows it is stale.
  int _liveGen = 0;

  bool get _hasLive => widget.asset.type != 'video' && widget.asset.livePhotoVideoId != null;

  @override
  void initState() {
    super.initState();
    _tc.addListener(_onMatrix);
    _anim.addListener(() {
      final t = _tween;
      if (t != null) _tc.value = t.value;
    });
  }

  @override
  void didUpdateWidget(ViewerPage old) {
    super.didUpdateWidget(old);
    if (!widget.current && _livePlaying) _stopLive();
    if (old.asset.livePhotoVideoId != widget.asset.livePhotoVideoId) _dropLive();
  }

  @override
  void dispose() {
    _dropLive();
    _tc.removeListener(_onMatrix);
    _tc.dispose();
    _anim.dispose();
    super.dispose();
  }

  /// Plays the motion clip muted from the start; a press-and-hold plays it
  /// while held, the LIVE chip plays it once.
  Future<void> _playLive() async {
    final id = widget.asset.livePhotoVideoId;
    if (!_hasLive || id == null || _zoomed) return;
    HapticFeedback.selectionClick();
    var c = _live;
    setState(() => _livePlaying = true);
    if (c == null) {
      if (_liveOpening) return;
      _liveOpening = true;
      final gen = _liveGen;
      VideoPlayerController? opened;
      try {
        // The clip is usually an iPhone HEVC .MOV: try it as stored, then the converted stream.
        final src = await resolveVideo(ref.read(apiProvider), id);
        opened = mounted && gen == _liveGen ? await _openLive(src) : null;
        final fb = src.fallback;
        if (opened == null && fb != null && mounted && gen == _liveGen) opened = await _openLive(fb);
      } catch (_) {
        opened = null;
      } finally {
        _liveOpening = false;
      }
      if (!mounted || gen != _liveGen) {
        await opened?.dispose();
        return;
      }
      if (opened == null) return setState(() => _livePlaying = false);
      _live = c = opened;
      c.addListener(_onLive);
      if (!_livePlaying) return setState(() {});
    } else {
      await c.seekTo(Duration.zero);
    }
    if (_live != c || !mounted || !_livePlaying) return;
    setState(() {});
    await c.play();
  }

  Future<VideoPlayerController?> _openLive(VideoSource src) async {
    final c = src.controller(ref.read(authHeadersProvider), options: VideoPlayerOptions(mixWithOthers: true));
    try {
      await c.initialize();
      await c.setVolume(0);
      return c;
    } catch (_) {
      await c.dispose();
      return null;
    }
  }

  void _onLive() {
    final c = _live;
    if (c == null || !_livePlaying) return;
    if (isVideoEnded(c.value) && mounted) setState(() => _livePlaying = false);
  }

  void _stopLive() {
    _live?.pause();
    if (mounted) setState(() => _livePlaying = false);
  }

  void _dropLive() {
    final c = _live;
    _live = null;
    _livePlaying = false;
    _liveGen++;
    if (c != null) {
      c.removeListener(_onLive);
      c.dispose();
    }
  }

  void _endHold() {
    if (!_holding) return;
    _holding = false;
    _stopLive();
  }

  void _onMatrix() {
    final z = _tc.value.getMaxScaleOnAxis() > 1.01;
    if (z != _zoomed) {
      _zoomed = z;
      widget.onZoomChanged(z);
    }
  }

  void _animateTo(Matrix4 m) {
    _tween = Matrix4Tween(begin: _tc.value, end: m).animate(CurvedAnimation(parent: _anim, curve: Curves.easeOutCubic));
    _anim.forward(from: 0);
  }

  void _toggleZoom() {
    if (_zoomed) {
      _animateTo(Matrix4.identity());
      return;
    }
    const s = 2.5;
    final p = _tapPos;
    _animateTo(
      Matrix4.identity()
        ..setEntry(0, 0, s)
        ..setEntry(1, 1, s)
        ..setEntry(0, 3, -p.dx * (s - 1))
        ..setEntry(1, 3, -p.dy * (s - 1)),
    );
  }

  @override
  Widget build(BuildContext context) {
    final a = widget.asset;
    // The viewer rebuilds this page when its player becomes ready; the
    // player's size wins over the library's (rotated phone videos).
    final video = widget.video;
    final ready = video != null && video.value.isInitialized && video.value.aspectRatio > 0;
    final real = ready
        ? video.value.aspectRatio
        : (a.width != null && a.height != null && a.width! > 0 && a.height! > 0)
        ? a.width! / a.height!
        : 1.0;
    final thumb = assetImage(ref, a, decodeHeight: gridThumbDecodeHeight);
    final preview = assetImage(ref, a, size: 'preview');
    final live = _live;
    final liveReady = live != null && live.value.isInitialized && live.value.size.width > 0;
    final page = LayoutBuilder(
      builder: (context, box) {
        final s = box.biggest;
        var fw = s.width, fh = s.width / real;
        if (fh > s.height) {
          fh = s.height;
          fw = fh * real;
        }
        return GestureDetector(
          onTap: widget.onTap,
          onDoubleTapDown: (d) => _tapPos = d.localPosition,
          onDoubleTap: _toggleZoom,
          onLongPressStart: _hasLive
              ? (_) {
                  _holding = true;
                  _playLive();
                }
              : null,
          onLongPressEnd: _hasLive ? (_) => _endHold() : null,
          onLongPressCancel: _hasLive ? _endHold : null,
          child: InteractiveViewer(
            transformationController: _tc,
            minScale: 1,
            maxScale: 6,
            clipBehavior: Clip.none,
            child: SizedBox.expand(
              child: Stack(
                alignment: Alignment.center,
                children: [
                  SizedBox(
                    width: fw,
                    height: fh,
                    child: Stack(
                      fit: StackFit.expand,
                      children: [
                        Hero(
                          tag: widget.heroTag,
                          child: PxImage(image: preview, underlay: thumb, hash: a.thumbhash),
                        ),
                        if (ready) VideoPlayer(video),
                        if (liveReady)
                          AnimatedOpacity(
                            opacity: _livePlaying ? 1 : 0,
                            duration: const Duration(milliseconds: 220),
                            child: FittedBox(
                              fit: BoxFit.cover,
                              clipBehavior: Clip.hardEdge,
                              child: SizedBox(width: live.value.size.width, height: live.value.size.height, child: VideoPlayer(live)),
                            ),
                          ),
                      ],
                    ),
                  ),
                  if (video != null)
                    VideoCenter(video: video, chrome: widget.chrome, onRetry: widget.onVideoRetry ?? () {})
                  else if (a.type == 'video')
                    const RoundPlayButton(),
                ],
              ),
            ),
          ),
        );
      },
    );
    if (!_hasLive) return page;
    final top = MediaQuery.paddingOf(context).top;
    return Stack(
      children: [
        Positioned.fill(child: page),
        Positioned(
          left: Px.s3,
          top: top + 76,
          child: IgnorePointer(
            ignoring: !widget.chrome || _zoomed,
            child: AnimatedOpacity(
              opacity: widget.chrome && !_zoomed ? 1 : 0,
              duration: Px.fast,
              child: LiveChip(playing: _livePlaying, onTap: _livePlaying ? _stopLive : _playLive),
            ),
          ),
        ),
      ],
    );
  }
}

/// "Mar 9, 2024" / "3:42 PM" for the viewer title.
(String, String) viewerTitle(TimelineAsset a) {
  final d = DateTime.tryParse(a.takenAt)?.toLocal();
  if (d == null) return ('', '');
  return (shortDate(d), clock(d));
}

/// "LIVE" pill on a Live photo: tap to play the motion once.
class LiveChip extends StatelessWidget {
  const LiveChip({super.key, required this.playing, required this.onTap});
  final bool playing;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Tooltip(
      message: playing ? 'Stop' : 'Play Live photo (or press and hold the photo)',
      child: Material(
        color: Colors.black.withValues(alpha: playing ? 0.65 : 0.4),
        shape: const StadiumBorder(),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: onTap,
          child: Padding(
            padding: const EdgeInsets.fromLTRB(8, 5, 11, 5),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(playing ? Icons.motion_photos_pause_rounded : Icons.motion_photos_on_rounded, color: Colors.white, size: 18),
                const SizedBox(width: 5),
                const Text(
                  'LIVE',
                  style: TextStyle(color: Colors.white, fontSize: 12, fontWeight: FontWeight.w700, letterSpacing: 1.2),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
