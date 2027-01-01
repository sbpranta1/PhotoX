import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../api/models.g.dart';
import '../../core/theme.dart';
import '../albums/albums_screen.dart';
import '../create/create_api.dart';
import '../create/create_flows.dart';
import '../home/home_shell.dart';

/// One thing the Create tab can make. [key] is what [startCreate] takes.
typedef CreateKind = ({String key, IconData icon, String title, String subtitle, List<Color> colors});

const createKinds = <CreateKind>[
  (key: 'album', icon: Icons.photo_album_rounded, title: 'Album', subtitle: 'Group photos together', colors: [Color(0xFF22D3EE), Color(0xFF0891B2)]),
  (key: 'collage', icon: Icons.dashboard_rounded, title: 'Collage', subtitle: 'Up to 9 photos in one', colors: [Color(0xFFA78BFA), Color(0xFF6366F1)]),
  (
    key: 'movie',
    icon: Icons.movie_filter_rounded,
    title: 'Highlight video',
    subtitle: 'Your best shots set to music',
    colors: [Color(0xFFFB7185), Color(0xFFE11D48)],
  ),
  (key: 'animation', icon: Icons.animation_rounded, title: 'Animation', subtitle: 'A burst brought to life', colors: [Color(0xFFFBBF24), Color(0xFFEA580C)]),
  (
    key: 'cinematic',
    icon: Icons.view_in_ar_rounded,
    title: 'Cinematic photo',
    subtitle: 'A still with 3D depth',
    colors: [Color(0xFF34D399), Color(0xFF059669)],
  ),
  (key: 'remix', icon: Icons.brush_rounded, title: 'Remix', subtitle: 'Sketch, watercolor, anime', colors: [Color(0xFF60A5FA), Color(0xFF2563EB)]),
];

/// The Create tab: big colourful tiles, one per kind of thing to make.
class CreateScreen extends ConsumerWidget {
  const CreateScreen({super.key});

  void _open(BuildContext context, WidgetRef ref, CreateKind k) {
    HapticFeedback.selectionClick();
    if (k.key == 'album') {
      createAlbumAndOpen(context, ref);
      return;
    }
    startCreate(context, ref, k.key);
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final wide = MediaQuery.sizeOf(context).width >= 840;
    final bottom = MediaQuery.paddingOf(context).bottom;
    final t = Theme.of(context).textTheme;
    final scheme = Theme.of(context).colorScheme;
    final options = ref.watch(createOptionsProvider).value;
    return CustomScrollView(
      slivers: [
        SliverAppBar.large(
          title: const Text('Create'),
          actions: [
            if (!wide)
              const Padding(
                padding: EdgeInsets.only(right: Px.s4),
                child: AccountButton(),
              ),
          ],
        ),
        SliverToBoxAdapter(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(Px.s4, 0, Px.s4, Px.s4),
            child: Text('Make something new from your photos', style: t.bodyLarge?.copyWith(color: scheme.onSurfaceVariant)),
          ),
        ),
        SliverPadding(
          padding: const EdgeInsets.symmetric(horizontal: Px.s4),
          sliver: SliverGrid(
            gridDelegate: const SliverGridDelegateWithMaxCrossAxisExtent(
              maxCrossAxisExtent: 240,
              childAspectRatio: 0.92,
              crossAxisSpacing: Px.s3,
              mainAxisSpacing: Px.s3,
            ),
            delegate: SliverChildListDelegate([
              for (final k in createKinds) CreateTile(kind: k, badge: tileBadge(k.key, options), onTap: () => _open(context, ref, k)),
            ]),
          ),
        ),
        SliverPadding(padding: EdgeInsets.only(bottom: bottom + Px.s6)),
      ],
    );
  }
}

/// The small label on a tile that can't be used yet ("Off", "Getting
/// ready"), or null.
String? tileBadge(String kind, CreateOptions? o) {
  if (createBlocker(kind, o) == null) return null;
  if (o != null && o.enabled && o.ai.downloading && kind == 'cinematic') return 'Getting ready';
  return 'Off';
}

class CreateTile extends StatelessWidget {
  const CreateTile({super.key, required this.kind, required this.onTap, this.badge});
  final CreateKind kind;
  final VoidCallback onTap;

  /// Shown in the corner when this kind can't be made right now.
  final String? badge;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    return Semantics(
      button: true,
      label: badge == null ? kind.title : '${kind.title}, ${badge!.toLowerCase()}',
      excludeSemantics: true,
      child: Material(
        borderRadius: BorderRadius.circular(Px.rLg),
        clipBehavior: Clip.antiAlias,
        child: Ink(
          decoration: BoxDecoration(
            gradient: LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: kind.colors),
          ),
          child: InkWell(
            onTap: onTap,
            child: Stack(
              children: [
                // A big, faded echo of the icon gives each tile some depth.
                Positioned(right: -18, bottom: -18, child: Icon(kind.icon, size: 120, color: Colors.white.withValues(alpha: 0.16))),
                Padding(
                  padding: const EdgeInsets.all(Px.s4),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          Container(
                            width: 44,
                            height: 44,
                            decoration: BoxDecoration(color: Colors.white.withValues(alpha: 0.24), borderRadius: BorderRadius.circular(14)),
                            child: Icon(kind.icon, color: Colors.white),
                          ),
                          const Spacer(),
                          if (badge != null)
                            Container(
                              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                              decoration: BoxDecoration(color: Colors.black.withValues(alpha: 0.22), borderRadius: BorderRadius.circular(99)),
                              child: Text(
                                badge!,
                                style: t.labelSmall?.copyWith(color: Colors.white, fontWeight: FontWeight.w700),
                              ),
                            ),
                        ],
                      ),
                      const Spacer(),
                      Text(
                        kind.title,
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: t.titleMedium?.copyWith(color: Colors.white, fontWeight: FontWeight.w700, height: 1.15),
                      ),
                      const SizedBox(height: 2),
                      Text(
                        kind.subtitle,
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: t.bodySmall?.copyWith(color: Colors.white.withValues(alpha: 0.88)),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
