import 'dart:async';
import 'dart:math' as math;

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../api/models.g.dart';
import '../../core/format.dart';
import '../../core/theme.dart';
import '../../widgets/px_image.dart';
import 'autoplay.dart';
import 'layout.dart';

String bulkVerb(String action) => switch (action) {
  'trash' => 'moved to trash',
  'archive' => 'archived',
  'unarchive' => 'unarchived',
  'restore' => 'restored',
  'delete' => 'deleted',
  'favorite' => 'added to favorites',
  'unfavorite' => 'removed from favorites',
  'lock' => 'moved to Locked',
  'unlock' => 'moved out of Locked',
  _ => 'updated',
};

Future<bool> confirmDeleteForever(BuildContext context, int n) async {
  final ok = await showDialog<bool>(
    context: context,
    builder: (c) => AlertDialog(
      icon: const Icon(Icons.delete_forever_rounded),
      title: Text('Delete ${n == 1 ? 'this item' : '$n items'} forever?'),
      content: const Text('This cannot be undone.'),
      actions: [
        TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('Cancel')),
        FilledButton(onPressed: () => Navigator.pop(c, true), child: const Text('Delete')),
      ],
    ),
  );
  return ok ?? false;
}

class EmptyState extends StatelessWidget {
  const EmptyState({super.key, required this.icon, required this.title, required this.message, this.action});
  final IconData icon;
  final String title;
  final String message;
  final Widget? action;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final t = Theme.of(context).textTheme;
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(Px.s8),
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 420),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Container(
                width: 96,
                height: 96,
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  gradient: LinearGradient(
                    begin: Alignment.topLeft,
                    end: Alignment.bottomRight,
                    colors: [scheme.primary.withValues(alpha: 0.28), Px.accent.withValues(alpha: 0.22)],
                  ),
                ),
                child: Icon(icon, size: 44, color: scheme.primary),
              ),
              const SizedBox(height: Px.s5),
              Text(
                title,
                textAlign: TextAlign.center,
                style: t.headlineSmall?.copyWith(fontWeight: FontWeight.w700),
              ),
              const SizedBox(height: Px.s2),
              Text(
                message,
                textAlign: TextAlign.center,
                style: t.bodyLarge?.copyWith(color: scheme.onSurfaceVariant),
              ),
              if (action != null) ...[const SizedBox(height: Px.s5), action!],
            ],
          ),
        ),
      ),
    );
  }
}

/// A month's title in the grid. Tapping it selects (or unselects) the whole
/// month, in or out of selection mode; the check shows while selecting.
class MonthHeader extends StatelessWidget {
  const MonthHeader({super.key, required this.title, this.trailing, this.selecting = false, this.allSelected = false, this.onToggle});
  final String title;
  final Widget? trailing;
  final bool selecting;
  final bool allSelected;
  final VoidCallback? onToggle;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final scheme = Theme.of(context).colorScheme;
    // The row has a fixed extent (monthHeaderExtent), so the text may only grow so far.
    return MediaQuery.withClampedTextScaling(
      maxScaleFactor: 1.2,
      child: Semantics(
        button: onToggle != null,
        hint: onToggle == null ? null : (allSelected ? 'Unselect this month' : 'Select all of this month'),
        child: InkWell(
          onTap: onToggle,
          child: Padding(
            padding: const EdgeInsets.fromLTRB(Px.s4, Px.s5, Px.s3, Px.s2),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.end,
              children: [
                AnimatedSize(
                  duration: Px.fast,
                  curve: Px.emphasized,
                  child: selecting
                      ? Padding(
                          padding: const EdgeInsets.only(right: Px.s2, bottom: 3),
                          child: SelectCheck(selected: allSelected, size: 22, onSurface: true),
                        )
                      : const SizedBox.shrink(),
                ),
                Flexible(
                  child: Text(
                    title,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: t.titleLarge?.copyWith(fontWeight: FontWeight.w700, letterSpacing: -0.3, color: scheme.onSurface),
                  ),
                ),
                const Spacer(),
                ?trailing,
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// The round selection mark: a filled brand-colour circle with a white tick
/// when selected, a thin ring when not. [onSurface] draws the empty ring for
/// plain backgrounds (headers) instead of over a photo.
class SelectCheck extends StatelessWidget {
  const SelectCheck({super.key, required this.selected, this.size = 22, this.onSurface = false});
  final bool selected;
  final double size;
  final bool onSurface;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final ring = onSurface ? scheme.onSurfaceVariant.withValues(alpha: 0.7) : Colors.white;
    return AnimatedContainer(
      duration: Px.fast,
      curve: Px.emphasized,
      width: size,
      height: size,
      decoration: BoxDecoration(
        shape: BoxShape.circle,
        color: selected ? scheme.primary : (onSurface ? Colors.transparent : Colors.black.withValues(alpha: 0.18)),
        border: Border.all(color: selected ? (onSurface ? scheme.primary : Colors.white) : ring, width: selected ? 1.6 : 1.8),
        boxShadow: onSurface ? null : const [BoxShadow(color: Color(0x33000000), blurRadius: 4)],
      ),
      child: selected ? Icon(Icons.check_rounded, size: size * 0.68, color: scheme.onPrimary) : null,
    );
  }
}

class DayHeader extends StatelessWidget {
  const DayHeader({super.key, required this.title, required this.selecting, required this.allSelected, required this.onToggle});
  final String title;
  final bool selecting;
  final bool allSelected;
  final VoidCallback onToggle;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final scheme = Theme.of(context).colorScheme;
    return MediaQuery.withClampedTextScaling(
      maxScaleFactor: 1.2,
      child: InkWell(
        onTap: selecting ? onToggle : null,
        onLongPress: onToggle,
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: Px.s4),
          child: Row(
            children: [
              AnimatedSize(
                duration: Px.fast,
                curve: Px.emphasized,
                child: selecting
                    ? Padding(
                        padding: const EdgeInsets.only(right: Px.s2),
                        child: SelectCheck(selected: allSelected, size: 20, onSurface: true),
                      )
                    : const SizedBox.shrink(),
              ),
              Expanded(
                child: Text(
                  title,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: t.titleSmall?.copyWith(fontWeight: FontWeight.w600, color: scheme.onSurface.withValues(alpha: 0.85)),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// Stand-in for a month that is not loaded yet. Asks for its data only if it
/// stays on screen for a moment, so flinging the scrubber across ten years
/// does not fire a hundred requests.
class MonthPlaceholder extends StatefulWidget {
  const MonthPlaceholder({super.key, required this.title, required this.target, required this.failed, required this.onNeed});
  final String title;
  final double target;
  final bool failed;
  final VoidCallback onNeed;

  @override
  State<MonthPlaceholder> createState() => _MonthPlaceholderState();
}

class _MonthPlaceholderState extends State<MonthPlaceholder> {
  Timer? _t;

  @override
  void initState() {
    super.initState();
    if (!widget.failed) _t = Timer(const Duration(milliseconds: 90), widget.onNeed);
  }

  @override
  void dispose() {
    _t?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final t = Theme.of(context).textTheme;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        SizedBox(
          height: monthHeaderExtent,
          child: Padding(
            padding: const EdgeInsets.fromLTRB(Px.s4, Px.s5, Px.s3, Px.s2),
            child: Row(
              children: [
                Expanded(
                  child: Text(widget.title, style: t.titleLarge?.copyWith(fontWeight: FontWeight.w700, letterSpacing: -0.3)),
                ),
                if (widget.failed && widget.title.isNotEmpty)
                  TextButton.icon(onPressed: widget.onNeed, icon: const Icon(Icons.refresh_rounded, size: 18), label: const Text('Retry')),
              ],
            ),
          ),
        ),
        Expanded(
          // One painter for the whole ghost grid: a big unloaded month can be
          // tens of thousands of pixels tall, far too many cells for widgets.
          child: ClipRect(
            child: CustomPaint(
              painter: _GhostGrid(target: widget.target, gap: Px.gridGap, color: scheme.surfaceContainerHigh.withValues(alpha: 0.6)),
              child: const SizedBox.expand(),
            ),
          ),
        ),
      ],
    );
  }
}

class _GhostGrid extends CustomPainter {
  _GhostGrid({required this.target, required this.gap, required this.color});
  final double target;
  final double gap;
  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    if (size.width <= 0 || size.height <= 0) return;
    final per = math.max(1, (size.width / target).round());
    final w = (size.width - gap * (per - 1)) / per;
    final step = w + gap;
    // Only the rows inside the current clip (the viewport) are drawn.
    // Intersect with our own box: an unbounded clip (Rect.largest) would
    // saturate the row math below and paint nothing.
    final clip = canvas.getLocalClipBounds().intersect(Offset.zero & size);
    final first = math.max(0, (clip.top / step).floor());
    final last = math.min((size.height / step).ceil(), (clip.bottom / step).ceil() + 1);
    final paint = Paint()..color = color;
    for (var r = first; r < last; r++) {
      final y = r * step;
      for (var c = 0; c < per; c++) {
        canvas.drawRect(Rect.fromLTWH(c * step, y, w, math.min(w, size.height - y)), paint);
      }
    }
  }

  @override
  bool shouldRepaint(_GhostGrid old) => old.target != target || old.gap != gap || old.color != color;
}

/// First-load shimmer: a pulsing placeholder month.
class TimelineSkeleton extends StatefulWidget {
  const TimelineSkeleton({super.key, required this.top, required this.target});
  final double top;
  final double target;

  @override
  State<TimelineSkeleton> createState() => _TimelineSkeletonState();
}

class _TimelineSkeletonState extends State<TimelineSkeleton> with SingleTickerProviderStateMixin {
  late final _c = AnimationController(vsync: this, duration: const Duration(milliseconds: 900))..repeat(reverse: true);

  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Padding(
    padding: EdgeInsets.only(top: widget.top),
    child: FadeTransition(
      opacity: Tween(begin: 0.4, end: 1.0).animate(_c),
      child: MonthPlaceholder(title: '', target: widget.target, failed: true, onNeed: () {}),
    ),
  );
}

/// One grid tile: thumbhash, fading thumbnail, badges, and the Google Photos
/// selection treatment (the photo insets a little into a rounded card with a
/// filled check, so a selected grid stays dense).
class TimelineTile extends ConsumerWidget {
  const TimelineTile({
    super.key,
    required this.asset,
    required this.heroTag,
    required this.selecting,
    required this.selected,
    required this.small,
    required this.onTap,
    this.decodeHeight,
    this.feature = false,
  });

  final TimelineAsset asset;
  final Object heroTag;
  final bool selecting;
  final bool selected;
  final bool small;
  final VoidCallback onTap;

  /// Physical decode height for the thumbnail (see thumbDecodeHeightFor).
  final int? decodeHeight;

  /// A 2x2 highlight tile: bigger badges, and videos may play in place.
  final bool feature;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final scheme = Theme.of(context).colorScheme;
    final a = asset;
    const shadow = [Shadow(color: Colors.black54, blurRadius: 6)];
    final badge = Theme.of(context).textTheme.labelSmall?.copyWith(color: Colors.white, fontWeight: FontWeight.w600, shadows: shadow);
    final check = small ? 18.0 : 22.0;
    final inset = selected ? (small ? 4.0 : 7.0) : 0.0;
    // Big tiles play a few silent seconds (not while picking items).
    final clip = feature && !selecting ? autoplayClipId(a) : null;
    return Semantics(
      button: true,
      selected: selected,
      label: a.type == 'video'
          ? 'Video'
          : a.livePhotoVideoId != null
          ? 'Live photo'
          : 'Photo',
      child: GestureDetector(
        onTap: onTap,
        child: ColoredBox(
          color: selected ? scheme.primary.withValues(alpha: 0.10) : Colors.transparent,
          child: Stack(
            fit: StackFit.expand,
            children: [
              AnimatedPadding(
                duration: Px.fast,
                curve: Px.emphasized,
                padding: EdgeInsets.all(inset),
                child: AnimatedContainer(
                  duration: Px.fast,
                  clipBehavior: Clip.antiAlias,
                  decoration: BoxDecoration(borderRadius: BorderRadius.circular(selected ? (small ? 8 : 12) : 0)),
                  child: Stack(
                    fit: StackFit.expand,
                    children: [
                      Hero(
                        tag: heroTag,
                        child: PxImage(
                          image: assetImage(ref, a, decodeHeight: decodeHeight),
                          hash: a.thumbhash,
                        ),
                      ),
                      if (clip != null) AutoplayClip(key: ValueKey(clip), clipId: clip),
                    ],
                  ),
                ),
              ),
              if (a.type == 'video')
                Positioned(
                  top: small ? 4 : 6,
                  right: small ? 4 : 6,
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      if (a.durationMs != null && !small) ...[Text(duration(a.durationMs!), style: badge), const SizedBox(width: 3)],
                      Icon(Icons.play_circle_fill_rounded, size: small ? 13 : 16, color: Colors.white, shadows: shadow),
                    ],
                  ),
                ),
              if (a.type != 'video' && a.livePhotoVideoId != null)
                Positioned(
                  top: small ? 4 : 6,
                  right: small ? 4 : 6,
                  child: Icon(Icons.motion_photos_on_rounded, size: small ? 13 : 16, color: Colors.white, shadows: shadow),
                ),
              if (a.isFavorite)
                Positioned(
                  left: 6,
                  bottom: 6,
                  child: Icon(Icons.favorite_rounded, size: small ? 12 : 16, color: Colors.white, shadows: shadow),
                ),
              if (selecting)
                Positioned(
                  top: small ? 4 : 6,
                  left: small ? 4 : 6,
                  child: SelectCheck(selected: selected, size: check),
                ),
            ],
          ),
        ),
      ),
    );
  }
}
