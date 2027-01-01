import 'dart:math' as math;

import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/theme.dart';
import 'backup_controller.dart';
import 'backup_engine.dart';

/// Headline and detail line for a backup state, shared by the chip and the screen.
({String title, String detail, IconData icon}) describeBackup(BackupState s) {
  final p = s.progress;
  String left(int n) => n == 1 ? '1 item left' : '${_n(n)} items left';
  switch (p.phase) {
    case BackupPhase.off:
      return (title: 'Backup is off', detail: 'Turn it on to keep this phone\'s photos safe on your server', icon: Icons.cloud_off_rounded);
    case BackupPhase.needsPermission:
      return (title: 'Allow photo access', detail: 'PhotoX needs access to your photos to back them up', icon: Icons.no_photography_outlined);
    case BackupPhase.waitingForWifi:
      return (title: 'Waiting for Wi-Fi', detail: p.remaining > 0 ? left(p.remaining) : 'Backup continues on Wi-Fi', icon: Icons.wifi_off_rounded);
    case BackupPhase.scanning:
      return (title: 'Getting ready', detail: p.total > 0 ? 'Checking ${_n(p.total)} items on this phone' : 'Looking through this phone\'s photos', icon: Icons.manage_search_rounded);
    case BackupPhase.uploading:
      return (title: 'Backing up', detail: left(p.remaining), icon: Icons.cloud_upload_rounded);
    case BackupPhase.done:
      return (title: 'Backup complete', detail: p.total == 0 ? 'Nothing to back up yet' : '${_n(p.total)} items safe on your server', icon: Icons.cloud_done_rounded);
    case BackupPhase.error:
      return (title: 'Backup paused', detail: p.message ?? 'Trying again shortly', icon: Icons.cloud_sync_rounded);
  }
}

String _n(int n) {
  final s = n.toString();
  final b = StringBuffer();
  for (var i = 0; i < s.length; i++) {
    if (i > 0 && (s.length - i) % 3 == 0) b.write(',');
    b.write(s[i]);
  }
  return b.toString();
}

String formatCount(int n) => _n(n);

/// The backup status in the Photos header: a glass pill that says
/// "Backing up · 42" while it works and folds into a cloud icon when idle.
class BackupStatusButton extends ConsumerWidget {
  const BackupStatusButton({super.key, this.flat = false});

  /// No fill of its own, for sitting inside a glass pill.
  final bool flat;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = ref.watch(backupProvider);
    if (!s.loaded) return const SizedBox.shrink();
    final scheme = Theme.of(context).colorScheme;
    final t = Theme.of(context).textTheme;
    final d = describeBackup(s);
    final p = s.progress;
    final busy = p.busy && p.remaining > 0;
    final warn = p.phase == BackupPhase.error || p.phase == BackupPhase.needsPermission;
    final color = warn
        ? scheme.error
        : p.phase == BackupPhase.done
        ? scheme.primary
        : scheme.onSurfaceVariant;
    final label = busy ? (p.phase == BackupPhase.uploading ? 'Backing up · ${_n(p.remaining)}' : 'Getting ready') : null;
    return Semantics(
      button: true,
      label: '${d.title}. ${d.detail}',
      child: Material(
        color: flat ? Colors.transparent : scheme.surfaceContainerHighest.withValues(alpha: 0.55),
        shape: const StadiumBorder(),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: () {
            HapticFeedback.selectionClick();
            context.push('/backup');
          },
          child: AnimatedSize(
            duration: Px.medium,
            curve: Px.emphasized,
            child: Padding(
              padding: EdgeInsets.symmetric(horizontal: label == null ? 8 : 12, vertical: 8),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  SizedBox.square(
                    dimension: 20,
                    child: busy
                        ? CustomPaint(
                            painter: ProgressRingPainter(value: p.fraction, track: scheme.outlineVariant.withValues(alpha: 0.4), colors: const [Px.brand, Px.accent], stroke: 2.4),
                            child: Center(child: Icon(Icons.arrow_upward_rounded, size: 12, color: scheme.primary)),
                          )
                        : Icon(d.icon, size: 20, color: color),
                  ),
                  if (label != null) ...[
                    const SizedBox(width: Px.s2),
                    Text(label, style: t.labelLarge?.copyWith(fontWeight: FontWeight.w600, letterSpacing: -0.1)),
                  ],
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// A round progress ring with a gradient sweep.
class ProgressRingPainter extends CustomPainter {
  ProgressRingPainter({required this.value, required this.track, required this.colors, this.stroke = 6});
  final double value;
  final Color track;
  final List<Color> colors;
  final double stroke;

  @override
  void paint(Canvas canvas, Size size) {
    final r = (math.min(size.width, size.height) - stroke) / 2;
    final c = size.center(Offset.zero);
    final rect = Rect.fromCircle(center: c, radius: r);
    canvas.drawCircle(c, r, Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = stroke
      ..color = track);
    final v = value.clamp(0.0, 1.0);
    if (v <= 0) return;
    final paint = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = stroke
      ..strokeCap = StrokeCap.round
      ..shader = SweepGradient(colors: colors, startAngle: 0, endAngle: math.pi * 2, transform: const GradientRotation(-math.pi / 2)).createShader(rect);
    canvas.drawArc(rect, -math.pi / 2, math.pi * 2 * v, false, paint);
  }

  @override
  bool shouldRepaint(ProgressRingPainter old) => old.value != value || old.track != track || old.stroke != stroke;
}
