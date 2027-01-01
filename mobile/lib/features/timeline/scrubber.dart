import 'dart:async';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/theme.dart';

typedef ScrubMark = ({double offset, String label});

/// Fast-scroll handle on the right edge (Google Photos style): appears while
/// scrolling, drag it to fly through years, a bubble shows the month and
/// year marks line the track while dragging.
class TimelineScrubber extends StatefulWidget {
  const TimelineScrubber({super.key, required this.controller, required this.labelAt, required this.marks, required this.top, required this.bottom});

  final ScrollController controller;
  final String Function(double offset) labelAt;
  final List<ScrubMark> marks;
  final double top;
  final double bottom;

  @override
  State<TimelineScrubber> createState() => _TimelineScrubberState();
}

class _TimelineScrubberState extends State<TimelineScrubber> {
  static const _thumbH = 44.0;
  bool _visible = false;
  bool _dragging = false;
  Timer? _hide;
  DateTime _lastScroll = DateTime(0);
  String _lastLabel = '';
  static const _linger = Duration(milliseconds: 1400);

  @override
  void initState() {
    super.initState();
    widget.controller.addListener(_onScroll);
  }

  @override
  void didUpdateWidget(TimelineScrubber old) {
    super.didUpdateWidget(old);
    if (old.controller != widget.controller) {
      old.controller.removeListener(_onScroll);
      widget.controller.addListener(_onScroll);
    }
  }

  @override
  void dispose() {
    widget.controller.removeListener(_onScroll);
    _hide?.cancel();
    super.dispose();
  }

  bool get _worthIt {
    final c = widget.controller;
    if (!c.hasClients || !c.position.hasContentDimensions) return false;
    return c.position.maxScrollExtent > c.position.viewportDimension * 3;
  }

  void _onScroll() {
    if (!_worthIt) {
      if (_visible) setState(() => _visible = false);
      return;
    }
    _lastScroll = DateTime.now();
    // One timer per visible period, not one per scroll tick.
    _hide ??= Timer(_linger, _maybeHide);
    // Rebuild while visible so the handle tracks the offset.
    setState(() => _visible = true);
  }

  void _maybeHide() {
    _hide = null;
    if (!mounted) return;
    final left = _linger - DateTime.now().difference(_lastScroll);
    if (_dragging || left > Duration.zero) {
      _hide = Timer(_dragging ? _linger : left, _maybeHide);
      return;
    }
    setState(() => _visible = false);
  }

  void _jump(double localY, double trackH) {
    final c = widget.controller;
    if (!c.hasClients) return;
    final f = ((localY - widget.top - _thumbH / 2) / (trackH - _thumbH)).clamp(0.0, 1.0);
    final p = c.position;
    c.jumpTo(p.minScrollExtent + f * (p.maxScrollExtent - p.minScrollExtent));
    final label = widget.labelAt(c.offset);
    if (label != _lastLabel) {
      _lastLabel = label;
      HapticFeedback.selectionClick();
    }
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final t = Theme.of(context).textTheme;
    return LayoutBuilder(
      builder: (context, box) {
        final trackH = box.maxHeight - widget.top - widget.bottom;
        final c = widget.controller;
        if (trackH < _thumbH * 3 || !c.hasClients || !c.position.hasContentDimensions) return const SizedBox.shrink();
        final p = c.position;
        final range = p.maxScrollExtent - p.minScrollExtent;
        double frac(double offset) => range <= 0 ? 0 : ((offset - p.minScrollExtent) / range).clamp(0.0, 1.0);
        final thumbTop = widget.top + frac(p.pixels) * (trackH - _thumbH);
        final show = _visible || _dragging;

        // Year marks, thinned so labels never overlap.
        final marks = <Widget>[];
        if (_dragging) {
          var lastY = -100.0;
          for (final m in widget.marks) {
            final y = widget.top + frac(m.offset) * (trackH - _thumbH) + _thumbH / 2 - 9;
            if (y - lastY < 22) continue;
            lastY = y;
            marks.add(
              Positioned(
                right: 54,
                top: y,
                child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                  decoration: BoxDecoration(color: scheme.surfaceContainerHighest.withValues(alpha: 0.9), borderRadius: BorderRadius.circular(9)),
                  child: Text(m.label, style: t.labelSmall?.copyWith(fontWeight: FontWeight.w600)),
                ),
              ),
            );
          }
        }

        return Stack(
          children: [
            ...marks,
            // The month pill: rides beside the handle while scrolling, and turns
            // into the bold accent bubble while it is dragged.
            Positioned(
              right: 58,
              top: thumbTop + _thumbH / 2 - 18,
              child: IgnorePointer(
                child: AnimatedOpacity(
                  opacity: show ? 1 : 0,
                  duration: Px.fast,
                  child: AnimatedScale(
                    scale: _dragging ? 1.06 : 1,
                    alignment: Alignment.centerRight,
                    duration: Px.fast,
                    child: MonthPill(label: widget.labelAt(p.pixels), strong: _dragging),
                  ),
                ),
              ),
            ),
            AnimatedPositioned(
              duration: _dragging ? Duration.zero : const Duration(milliseconds: 60),
              right: 0,
              top: thumbTop,
              child: IgnorePointer(
                ignoring: !show,
                child: AnimatedOpacity(
                  opacity: show ? 1 : 0,
                  duration: Px.fast,
                  child: AnimatedSlide(
                    offset: show ? Offset.zero : const Offset(0.6, 0),
                    duration: Px.medium,
                    curve: Px.emphasized,
                    child: GestureDetector(
                      behavior: HitTestBehavior.opaque,
                      onVerticalDragStart: (d) {
                        // The hide timer re-arms itself while dragging.
                        setState(() => _dragging = true);
                        HapticFeedback.lightImpact();
                      },
                      onVerticalDragUpdate: (d) {
                        final box = context.findRenderObject() as RenderBox?;
                        if (box == null) return;
                        _jump(box.globalToLocal(d.globalPosition).dy, trackH);
                      },
                      onVerticalDragEnd: (_) {
                        setState(() => _dragging = false);
                        _onScroll();
                      },
                      child: SizedBox(
                        width: 52,
                        height: _thumbH,
                        child: Align(
                          alignment: Alignment.centerRight,
                          child: AnimatedContainer(
                            duration: Px.fast,
                            curve: Px.emphasized,
                            width: _dragging ? 42 : 36,
                            height: _thumbH,
                            margin: const EdgeInsets.only(right: 4),
                            decoration: BoxDecoration(
                              color: _dragging ? scheme.primary : scheme.surfaceContainerHighest.withValues(alpha: 0.96),
                              borderRadius: BorderRadius.circular(_thumbH / 2),
                              border: Border.all(color: Colors.white.withValues(alpha: _dragging ? 0 : 0.08)),
                              boxShadow: const [BoxShadow(color: Colors.black38, blurRadius: 12, offset: Offset(0, 3))],
                            ),
                            child: Icon(Icons.unfold_more_rounded, size: 20, color: _dragging ? scheme.onPrimary : scheme.onSurfaceVariant),
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ],
        );
      },
    );
  }
}

/// Month and year in a rounded pill, frosted while scrolling, accent while
/// the fast-scroll handle is held.
class MonthPill extends StatelessWidget {
  const MonthPill({super.key, required this.label, this.strong = false});
  final String label;
  final bool strong;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final t = Theme.of(context).textTheme;
    return AnimatedContainer(
      duration: Px.fast,
      padding: EdgeInsets.symmetric(horizontal: strong ? 16 : 14, vertical: strong ? 9 : 7),
      decoration: BoxDecoration(
        color: strong ? scheme.primaryContainer : scheme.surfaceContainerHighest.withValues(alpha: 0.94),
        borderRadius: BorderRadius.circular(20),
        border: Border.all(color: Colors.white.withValues(alpha: strong ? 0 : 0.08)),
        boxShadow: const [BoxShadow(color: Colors.black38, blurRadius: 14, offset: Offset(0, 4))],
      ),
      child: Text(
        label,
        maxLines: 1,
        style: (strong ? t.titleSmall : t.labelLarge)?.copyWith(
          color: strong ? scheme.onPrimaryContainer : scheme.onSurface,
          fontWeight: FontWeight.w700,
        ),
      ),
    );
  }
}
