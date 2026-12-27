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
            if (_dragging)
              Positioned(
                right: 60,
                top: thumbTop + _thumbH / 2 - 20,
                child: Material(
                  color: scheme.primaryContainer,
                  elevation: 4,
                  shadowColor: Colors.black54,
                  borderRadius: BorderRadius.circular(20),
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
                    child: Text(
                      widget.labelAt(p.pixels),
                      style: t.titleSmall?.copyWith(color: scheme.onPrimaryContainer, fontWeight: FontWeight.w700),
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
                          child: Container(
                            width: _dragging ? 40 : 34,
                            height: _thumbH,
                            decoration: BoxDecoration(
                              color: _dragging ? scheme.primary : scheme.surfaceContainerHighest,
                              borderRadius: const BorderRadius.horizontal(left: Radius.circular(22)),
                              boxShadow: const [BoxShadow(color: Colors.black38, blurRadius: 8, offset: Offset(0, 2))],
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
