import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../api/models.g.dart';
import '../../core/theme.dart';
import '../../widgets/px_image.dart';
import 'create_api.dart';
import 'create_progress_screen.dart';

const remixColors = [Color(0xFF60A5FA), Color(0xFF2563EB)];

/// An icon and colours per style, for the style strip.
const remixLooks = <String, (IconData, List<Color>)>{
  'pencil': (Icons.edit_rounded, [Color(0xFF94A3B8), Color(0xFF475569)]),
  'watercolor': (Icons.water_drop_rounded, [Color(0xFF7DD3FC), Color(0xFFF9A8D4)]),
  'ink': (Icons.brush_rounded, [Color(0xFF52525B), Color(0xFF18181B)]),
  'anime': (Icons.face_retouching_natural_rounded, [Color(0xFFFDA4AF), Color(0xFFA78BFA)]),
  'dreamy': (Icons.cloud_rounded, [Color(0xFFC4B5FD), Color(0xFFFBCFE8)]),
};

/// The first style that can be made now, or null when none can.
RemixStyle? firstAvailable(List<RemixStyle> styles) {
  for (final s in styles) {
    if (s.available) return s;
  }
  return null;
}

/// Photo remix: one photo redrawn as a pencil sketch, a watercolor, ...
class RemixScreen extends ConsumerStatefulWidget {
  const RemixScreen({super.key, required this.assetId, required this.options});
  final String assetId;
  final CreateOptions options;

  @override
  ConsumerState<RemixScreen> createState() => _RemixScreenState();
}

class _RemixScreenState extends ConsumerState<RemixScreen> {
  late RemixStyle? _style = firstAvailable(widget.options.styles);

  void _create() {
    final s = _style;
    if (s == null) return;
    final id = widget.assetId;
    runCreation(
      context,
      noun: '${s.label.toLowerCase()} remix',
      icon: remixLooks[s.key]?.$1 ?? Icons.brush_rounded,
      colors: remixLooks[s.key]?.$2 ?? remixColors,
      replace: true,
      start: (api) async => (await api.postCreateRemix(
        body: PostCreateRemixBody(assetId: id, style: s.key, tzOffsetMin: tzOffsetNow()),
      )).jobId,
    );
  }

  void _pick(RemixStyle s) {
    if (!s.available) {
      ScaffoldMessenger.of(context)
        ..hideCurrentSnackBar()
        ..showSnackBar(SnackBar(content: Text('${s.label} needs AI creations. An admin can switch them on in the server settings.')));
      return;
    }
    HapticFeedback.selectionClick();
    setState(() => _style = s);
  }

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final scheme = Theme.of(context).colorScheme;
    final style = _style;
    return Scaffold(
      appBar: AppBar(
        leading: IconButton(tooltip: 'Close', onPressed: () => Navigator.maybePop(context), icon: const Icon(Icons.close_rounded)),
        title: const Text('Remix'),
        actions: [
          Padding(
            padding: const EdgeInsets.only(right: Px.s3),
            child: FilledButton(onPressed: style == null ? null : _create, child: const Text('Create')),
          ),
        ],
      ),
      body: Column(
        children: [
          Expanded(
            child: Padding(
              padding: const EdgeInsets.all(Px.s4),
              child: ClipRRect(
                borderRadius: BorderRadius.circular(Px.rMd),
                child: PxImage(
                  image: createImage(ref, widget.assetId, size: 'preview'),
                  fit: BoxFit.contain,
                ),
              ),
            ),
          ),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: Px.s6),
            child: Text(
              style?.description ?? 'No styles can be made right now',
              key: const ValueKey('remix-description'),
              textAlign: TextAlign.center,
              style: t.bodyMedium?.copyWith(color: scheme.onSurfaceVariant),
            ),
          ),
          const SizedBox(height: Px.s4),
          SizedBox(
            height: 104,
            child: ListView.separated(
              scrollDirection: Axis.horizontal,
              padding: const EdgeInsets.symmetric(horizontal: Px.s4),
              itemCount: widget.options.styles.length,
              separatorBuilder: (_, _) => const SizedBox(width: Px.s4),
              itemBuilder: (context, i) {
                final s = widget.options.styles[i];
                return StyleChip(style: s, selected: s.key == style?.key, onTap: () => _pick(s));
              },
            ),
          ),
          SizedBox(height: MediaQuery.paddingOf(context).bottom + Px.s4),
        ],
      ),
    );
  }
}

/// A round style swatch with its name; dimmed with a lock when it needs AI
/// creations the server doesn't have.
class StyleChip extends StatelessWidget {
  const StyleChip({super.key, required this.style, required this.selected, required this.onTap});
  final RemixStyle style;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final scheme = Theme.of(context).colorScheme;
    final (icon, colors) = remixLooks[style.key] ?? (Icons.brush_rounded, remixColors);
    return Semantics(
      button: true,
      selected: selected,
      enabled: style.available,
      label: style.available ? style.label : '${style.label}, needs AI creations',
      excludeSemantics: true,
      child: GestureDetector(
        onTap: onTap,
        child: Opacity(
          opacity: style.available ? 1 : 0.45,
          child: Column(
            children: [
              AnimatedContainer(
                duration: Px.fast,
                width: 68,
                height: 68,
                padding: const EdgeInsets.all(3),
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  border: Border.all(color: selected ? scheme.primary : Colors.transparent, width: 2.5),
                ),
                child: DecoratedBox(
                  decoration: BoxDecoration(
                    shape: BoxShape.circle,
                    gradient: LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: colors),
                  ),
                  child: Icon(style.available ? icon : Icons.lock_outline_rounded, color: Colors.white),
                ),
              ),
              const SizedBox(height: Px.s1),
              Text(
                style.label,
                style: t.labelMedium?.copyWith(color: selected ? scheme.primary : null, fontWeight: selected ? FontWeight.w700 : null),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
