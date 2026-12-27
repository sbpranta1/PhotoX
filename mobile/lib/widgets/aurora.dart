import 'dart:math' as math;
import 'dart:ui' as ui;

import 'package:material_ui/material_ui.dart';

import '../core/theme.dart';

/// Slow drifting colour fields behind the sign-in screens. Cheap: three
/// radial gradients repainted on one layer, no blur filters, and it stops
/// animating when the platform asks for reduced motion.
class AuroraBackground extends StatefulWidget {
  const AuroraBackground({super.key, required this.child});
  final Widget child;

  @override
  State<AuroraBackground> createState() => _AuroraBackgroundState();
}

class _AuroraBackgroundState extends State<AuroraBackground> with SingleTickerProviderStateMixin {
  late final AnimationController _c = AnimationController(vsync: this, duration: const Duration(seconds: 24));

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (MediaQuery.disableAnimationsOf(context)) {
      _c.stop();
    } else if (!_c.isAnimating) {
      _c.repeat();
    }
  }

  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final dark = Theme.of(context).brightness == Brightness.dark;
    return Stack(
      fit: StackFit.expand,
      children: [
        ColoredBox(color: scheme.surface),
        RepaintBoundary(child: CustomPaint(painter: _AuroraPainter(_c, dark ? 0.32 : 0.22))),
        widget.child,
      ],
    );
  }
}

class _AuroraPainter extends CustomPainter {
  _AuroraPainter(this.t, this.strength) : super(repaint: t);
  final Animation<double> t;
  final double strength;

  static const _colors = [Color(0xFF22D3EE), Px.accent, Color(0xFF0EA5E9)];

  @override
  void paint(Canvas canvas, Size size) {
    final a = t.value * 2 * math.pi;
    final d = size.shortestSide;
    final centers = [
      Offset(size.width * (0.18 + 0.08 * math.sin(a)), size.height * (0.12 + 0.05 * math.cos(a))),
      Offset(size.width * (0.86 + 0.06 * math.cos(a * 1.3)), size.height * (0.28 + 0.07 * math.sin(a * 0.7))),
      Offset(size.width * (0.5 + 0.12 * math.sin(a * 0.6)), size.height * (0.95 + 0.04 * math.cos(a))),
    ];
    for (var i = 0; i < 3; i++) {
      final r = d * (0.75 + 0.1 * i);
      final paint = Paint()..shader = ui.Gradient.radial(centers[i], r, [_colors[i].withValues(alpha: strength), _colors[i].withValues(alpha: 0)]);
      canvas.drawCircle(centers[i], r, paint);
    }
  }

  @override
  bool shouldRepaint(covariant _AuroraPainter old) => old.strength != strength;
}
