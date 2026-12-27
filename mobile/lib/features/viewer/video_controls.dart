import 'package:material_ui/material_ui.dart';
import 'package:video_player/video_player.dart';

import '../../core/format.dart';
import '../../core/theme.dart';

/// The centre of a video page: a spinner while it connects or buffers, a
/// big play / pause / replay button, or an error with a retry.
class VideoCenter extends StatelessWidget {
  const VideoCenter({super.key, required this.video, required this.chrome, required this.onRetry});
  final VideoPlayerController video;

  /// Whether the viewer's bars are showing; the button hides with them
  /// while a video plays.
  final bool chrome;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    return ValueListenableBuilder<VideoPlayerValue>(
      valueListenable: video,
      builder: (context, v, _) {
        if (v.hasError) return _VideoError(onRetry: onRetry);
        if (!v.isInitialized) return const IgnorePointer(child: _Spinner());
        final ended = isVideoEnded(v);
        final show = chrome || !v.isPlaying;
        return Stack(
          alignment: Alignment.center,
          children: [
            if (v.isBuffering && v.isPlaying) const IgnorePointer(child: _Spinner()),
            IgnorePointer(
              ignoring: !show,
              child: AnimatedOpacity(
                opacity: show && !(v.isBuffering && v.isPlaying) ? 1 : 0,
                duration: Px.fast,
                child: RoundPlayButton(
                  icon: ended
                      ? Icons.replay_rounded
                      : v.isPlaying
                      ? Icons.pause_rounded
                      : Icons.play_arrow_rounded,
                  tooltip: ended ? 'Replay' : (v.isPlaying ? 'Pause' : 'Play'),
                  onTap: () => toggleVideo(video),
                ),
              ),
            ),
          ],
        );
      },
    );
  }
}

bool isVideoEnded(VideoPlayerValue v) =>
    v.isInitialized && !v.isPlaying && v.duration > Duration.zero && v.position >= v.duration - const Duration(milliseconds: 250);

/// Play, pause, or start over once it reached the end.
Future<void> toggleVideo(VideoPlayerController c) async {
  final v = c.value;
  if (!v.isInitialized) return;
  if (v.isPlaying) return c.pause();
  if (isVideoEnded(v)) await c.seekTo(Duration.zero);
  return c.play();
}

/// A dark round button, also used (non-interactive) as the "this is a video"
/// mark on pages that are not playing.
class RoundPlayButton extends StatelessWidget {
  const RoundPlayButton({super.key, this.icon = Icons.play_arrow_rounded, this.onTap, this.tooltip});
  final IconData icon;
  final VoidCallback? onTap;
  final String? tooltip;

  @override
  Widget build(BuildContext context) {
    final button = Material(
      color: Colors.black.withValues(alpha: 0.45),
      shape: const CircleBorder(),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onTap,
        child: SizedBox(
          width: 72,
          height: 72,
          child: AnimatedSwitcher(
            duration: Px.fast,
            transitionBuilder: (c, a) => ScaleTransition(scale: a, child: c),
            child: Icon(icon, key: ValueKey(icon), color: Colors.white, size: 44),
          ),
        ),
      ),
    );
    if (onTap == null) return IgnorePointer(child: button);
    return tooltip == null ? button : Tooltip(message: tooltip!, child: button);
  }
}

class _Spinner extends StatelessWidget {
  const _Spinner();

  @override
  Widget build(BuildContext context) {
    return Container(
      width: 56,
      height: 56,
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(color: Colors.black.withValues(alpha: 0.35), shape: BoxShape.circle),
      child: const CircularProgressIndicator(strokeWidth: 3, color: Colors.white),
    );
  }
}

class _VideoError extends StatelessWidget {
  const _VideoError({required this.onRetry});
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.fromLTRB(Px.s4, Px.s3, Px.s2, Px.s3),
      decoration: BoxDecoration(color: Colors.black.withValues(alpha: 0.6), borderRadius: BorderRadius.circular(16)),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          const Icon(Icons.error_outline_rounded, color: Colors.white, size: 20),
          const SizedBox(width: Px.s2),
          const Text("Couldn't play this video", style: TextStyle(color: Colors.white)),
          const SizedBox(width: Px.s2),
          TextButton(
            onPressed: onRetry,
            style: TextButton.styleFrom(foregroundColor: Colors.white),
            child: const Text('Retry'),
          ),
        ],
      ),
    );
  }
}

/// Elapsed time, a scrubber, the length and a mute switch, shown above the
/// viewer's action row while a video is on screen.
class VideoBar extends StatefulWidget {
  const VideoBar({super.key, required this.video, required this.muted, required this.onMute, this.fallbackMs});
  final VideoPlayerController video;
  final bool muted;
  final VoidCallback onMute;

  /// Length from the library, shown until the player knows better.
  final double? fallbackMs;

  @override
  State<VideoBar> createState() => _VideoBarState();
}

class _VideoBarState extends State<VideoBar> {
  double? _drag;
  bool _resume = false;

  @override
  Widget build(BuildContext context) {
    return ValueListenableBuilder<VideoPlayerValue>(
      valueListenable: widget.video,
      builder: (context, v, _) {
        final total = v.isInitialized ? v.duration.inMilliseconds.toDouble() : (widget.fallbackMs ?? 0);
        final pos = (_drag ?? v.position.inMilliseconds.toDouble()).clamp(0.0, total <= 0 ? 0.0 : total);
        final buffered = v.buffered.isEmpty || total <= 0 ? 0.0 : (v.buffered.last.end.inMilliseconds / total).clamp(0.0, 1.0);
        const style = TextStyle(color: Colors.white, fontSize: 12, fontFeatures: [FontFeature.tabularFigures()]);
        return Row(
          children: [
            const SizedBox(width: Px.s3),
            Text(duration(pos), style: style),
            Expanded(
              child: SliderTheme(
                data: SliderTheme.of(context).copyWith(
                  trackHeight: 3,
                  activeTrackColor: Colors.white,
                  inactiveTrackColor: Colors.white.withValues(alpha: 0.25),
                  secondaryActiveTrackColor: Colors.white.withValues(alpha: 0.5),
                  thumbColor: Colors.white,
                  overlayColor: Colors.white.withValues(alpha: 0.12),
                  thumbShape: const RoundSliderThumbShape(enabledThumbRadius: 7),
                  overlayShape: const RoundSliderOverlayShape(overlayRadius: 16),
                ),
                child: Slider(
                  value: total <= 0 ? 0 : pos / total,
                  secondaryTrackValue: buffered,
                  onChangeStart: !v.isInitialized
                      ? null
                      : (x) {
                          _resume = v.isPlaying;
                          widget.video.pause();
                          setState(() => _drag = x * total);
                        },
                  onChanged: !v.isInitialized
                      ? null
                      : (x) {
                          setState(() => _drag = x * total);
                          widget.video.seekTo(Duration(milliseconds: (x * total).round()));
                        },
                  onChangeEnd: !v.isInitialized
                      ? null
                      : (x) async {
                          await widget.video.seekTo(Duration(milliseconds: (x * total).round()));
                          if (!mounted) return;
                          setState(() => _drag = null);
                          if (_resume) widget.video.play();
                        },
                ),
              ),
            ),
            Text(duration(total), style: style),
            IconButton(
              tooltip: widget.muted ? 'Unmute (M)' : 'Mute (M)',
              onPressed: widget.onMute,
              icon: Icon(widget.muted ? Icons.volume_off_rounded : Icons.volume_up_rounded, color: Colors.white),
            ),
          ],
        );
      },
    );
  }
}
