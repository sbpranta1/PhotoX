import 'package:material_ui/material_ui.dart';

import '../core/theme.dart';

/// The PhotoX mark (same geometry as web/public/favicon.svg), drawn so it is
/// crisp at any size and needs no image asset.
class PxLogo extends StatelessWidget {
  const PxLogo({super.key, this.size = 64});
  final double size;

  @override
  Widget build(BuildContext context) => SizedBox.square(
    dimension: size,
    child: CustomPaint(painter: _LogoPainter()),
  );
}

class _LogoPainter extends CustomPainter {
  @override
  void paint(Canvas canvas, Size size) {
    final k = size.width / 64;
    final rect = Offset.zero & size;
    final bg = Paint()
      ..shader = const LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: [Color(0xFF22D3EE), Px.accent]).createShader(rect);
    canvas.drawRRect(RRect.fromRectAndRadius(rect, Radius.circular(16 * k)), bg);
    final white = Paint()..color = const Color(0xF2FFFFFF);
    canvas.drawCircle(Offset(24 * k, 24 * k), 7 * k, white);
    final p = Path()
      ..moveTo(10 * k, 50 * k)
      ..lineTo(24 * k, 34 * k)
      ..lineTo(33 * k, 44 * k)
      ..lineTo(40 * k, 37 * k)
      ..lineTo(54 * k, 50 * k)
      ..close();
    canvas.drawPath(p, white);
  }

  @override
  bool shouldRepaint(covariant CustomPainter oldDelegate) => false;
}
