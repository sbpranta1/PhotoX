import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../api/models.g.dart';
import '../../core/theme.dart';
import '../../widgets/px_image.dart';
import 'create_api.dart';
import 'create_progress_screen.dart';

/// Space between photos and around the edge, as a share of the side
/// (server/src/media/create/collage.ts GUTTER), so the preview matches.
const collageGutter = 0.012;

/// Where each cell of [t] lands in a square [side] wide, gutters included.
List<Rect> collageRects(CollageTemplate t, double side) {
  final g = collageGutter * side;
  final inner = side - g;
  return [for (final c in t.cells) Rect.fromLTRB(g + c.x * inner, g + c.y * inner, g + (c.x + c.w) * inner - g, g + (c.y + c.h) * inner - g)];
}

/// Picks a layout and background for [assetIds], then saves the collage.
class CollageScreen extends ConsumerStatefulWidget {
  const CollageScreen({super.key, required this.assetIds, required this.options});
  final List<String> assetIds;
  final CreateOptions options;

  @override
  ConsumerState<CollageScreen> createState() => _CollageScreenState();
}

class _CollageScreenState extends ConsumerState<CollageScreen> {
  late final _templates = templatesFor(widget.options, widget.assetIds.length);
  late var _template = _templates.isEmpty ? null : _templates.first;
  late var _ids = [...widget.assetIds];
  var _black = false;
  int? _swapFrom;

  void _tapCell(int i) {
    HapticFeedback.selectionClick();
    final from = _swapFrom;
    setState(() {
      if (from == null) {
        _swapFrom = i;
      } else {
        if (from != i) {
          final next = [..._ids];
          final tmp = next[from];
          next[from] = next[i];
          next[i] = tmp;
          _ids = next;
        }
        _swapFrom = null;
      }
    });
  }

  void _save() {
    final t = _template;
    if (t == null) return;
    final ids = _ids, bg = _black ? 'black' : 'white';
    runCreation(
      context,
      noun: 'collage',
      icon: Icons.dashboard_rounded,
      colors: const [Color(0xFFA78BFA), Color(0xFF6366F1)],
      replace: true,
      start: (api) async => (await api.postCreateCollage(
        body: PostCreateCollageBody(assetIds: ids, templateId: t.id, background: bg, tzOffsetMin: tzOffsetNow()),
      )).jobId,
    );
  }

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final scheme = Theme.of(context).colorScheme;
    final template = _template;
    return Scaffold(
      appBar: AppBar(
        leading: IconButton(tooltip: 'Close', onPressed: () => Navigator.maybePop(context), icon: const Icon(Icons.close_rounded)),
        title: const Text('Collage'),
        actions: [
          Padding(
            padding: const EdgeInsets.only(right: Px.s3),
            child: FilledButton(onPressed: template == null ? null : _save, child: const Text('Save')),
          ),
        ],
      ),
      body: template == null
          ? Center(child: Text('No layouts for ${widget.assetIds.length} photos', style: t.bodyLarge))
          : Column(
              children: [
                Expanded(
                  child: Padding(
                    padding: const EdgeInsets.all(Px.s4),
                    child: Center(
                      child: AspectRatio(
                        aspectRatio: 1,
                        child: LayoutBuilder(
                          builder: (context, box) => CollagePreview(
                            template: template,
                            assetIds: _ids,
                            side: box.maxWidth,
                            background: _black ? Colors.black : Colors.white,
                            highlighted: _swapFrom,
                            onTapCell: _tapCell,
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
                Text(
                  _swapFrom == null ? 'Tap two photos to swap them' : 'Now tap where it should go',
                  style: t.bodySmall?.copyWith(color: scheme.onSurfaceVariant),
                ),
                const SizedBox(height: Px.s3),
                SizedBox(
                  height: 76,
                  child: ListView.separated(
                    scrollDirection: Axis.horizontal,
                    padding: const EdgeInsets.symmetric(horizontal: Px.s4),
                    itemCount: _templates.length,
                    separatorBuilder: (_, _) => const SizedBox(width: Px.s3),
                    itemBuilder: (context, i) {
                      final tp = _templates[i];
                      final on = tp.id == template.id;
                      return Semantics(
                        button: true,
                        selected: on,
                        label: 'Layout ${i + 1}',
                        child: InkWell(
                          borderRadius: BorderRadius.circular(Px.rSm),
                          onTap: () {
                            HapticFeedback.selectionClick();
                            setState(() {
                              _template = tp;
                              _swapFrom = null;
                            });
                          },
                          child: AnimatedContainer(
                            duration: Px.fast,
                            width: 76,
                            padding: const EdgeInsets.all(6),
                            decoration: BoxDecoration(
                              borderRadius: BorderRadius.circular(Px.rSm),
                              border: Border.all(color: on ? scheme.primary : scheme.outlineVariant, width: on ? 2 : 1),
                            ),
                            child: CustomPaint(painter: TemplateThumbPainter(tp, color: on ? scheme.primary : scheme.onSurfaceVariant.withValues(alpha: 0.55))),
                          ),
                        ),
                      );
                    },
                  ),
                ),
                const SizedBox(height: Px.s3),
                SegmentedButton<bool>(
                  segments: const [
                    ButtonSegment(value: false, label: Text('White'), icon: Icon(Icons.crop_square_rounded)),
                    ButtonSegment(value: true, label: Text('Black'), icon: Icon(Icons.square_rounded)),
                  ],
                  selected: {_black},
                  onSelectionChanged: (v) => setState(() => _black = v.first),
                ),
                SizedBox(height: MediaQuery.paddingOf(context).bottom + Px.s4),
              ],
            ),
    );
  }
}

/// The collage as it will be saved, drawn from thumbnails.
class CollagePreview extends ConsumerWidget {
  const CollagePreview({
    super.key,
    required this.template,
    required this.assetIds,
    required this.side,
    this.background = Colors.white,
    this.highlighted,
    this.onTapCell,
  });

  final CollageTemplate template;
  final List<String> assetIds;
  final double side;
  final Color background;
  final int? highlighted;
  final ValueChanged<int>? onTapCell;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final rects = collageRects(template, side);
    final scheme = Theme.of(context).colorScheme;
    return DecoratedBox(
      decoration: BoxDecoration(
        color: background,
        boxShadow: const [BoxShadow(color: Color(0x33000000), blurRadius: 12, offset: Offset(0, 4))],
      ),
      child: Stack(
        children: [
          for (var i = 0; i < rects.length && i < assetIds.length; i++)
            Positioned.fromRect(
              rect: rects[i],
              child: GestureDetector(
                onTap: onTapCell == null ? null : () => onTapCell!(i),
                child: AnimatedContainer(
                  duration: Px.fast,
                  foregroundDecoration: BoxDecoration(
                    border: highlighted == i ? Border.all(color: scheme.primary, width: 3) : null,
                    color: highlighted == i ? scheme.primary.withValues(alpha: 0.18) : null,
                  ),
                  child: PxImage(key: ValueKey(assetIds[i]), image: createImage(ref, assetIds[i])),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

/// A layout's cells as small rounded blocks, for the template strip.
class TemplateThumbPainter extends CustomPainter {
  TemplateThumbPainter(this.template, {required this.color});
  final CollageTemplate template;
  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    final side = size.shortestSide;
    final dx = (size.width - side) / 2, dy = (size.height - side) / 2;
    final paint = Paint()..color = color;
    final g = side * 0.04;
    for (final c in template.cells) {
      final r = Rect.fromLTRB(dx + c.x * side + g / 2, dy + c.y * side + g / 2, dx + (c.x + c.w) * side - g / 2, dy + (c.y + c.h) * side - g / 2);
      canvas.drawRRect(RRect.fromRectAndRadius(r, const Radius.circular(2)), paint);
    }
  }

  @override
  bool shouldRepaint(TemplateThumbPainter old) => old.template.id != template.id || old.color != color;
}
