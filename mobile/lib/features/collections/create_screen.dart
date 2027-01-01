import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/theme.dart';
import '../albums/albums_screen.dart';
import '../home/home_shell.dart';

/// One thing the Create tab can make.
typedef CreateKind = ({IconData icon, String title, String subtitle, List<Color> colors, bool ready});

const createKinds = <CreateKind>[
  (icon: Icons.photo_album_rounded, title: 'Album', subtitle: 'Group photos together', colors: [Color(0xFF22D3EE), Color(0xFF0891B2)], ready: true),
  (icon: Icons.dashboard_rounded, title: 'Collage', subtitle: 'Up to 9 photos in one', colors: [Color(0xFFA78BFA), Color(0xFF6366F1)], ready: false),
  (icon: Icons.movie_filter_rounded, title: 'Highlight video', subtitle: 'Clips set to music', colors: [Color(0xFFFB7185), Color(0xFFE11D48)], ready: false),
  (icon: Icons.animation_rounded, title: 'Animation', subtitle: 'A burst brought to life', colors: [Color(0xFFFBBF24), Color(0xFFEA580C)], ready: false),
  (icon: Icons.view_in_ar_rounded, title: 'Cinematic photo', subtitle: 'A still with 3D depth', colors: [Color(0xFF34D399), Color(0xFF059669)], ready: false),
  (icon: Icons.auto_awesome_rounded, title: 'Memory', subtitle: 'A story of your best shots', colors: [Color(0xFF60A5FA), Color(0xFF2563EB)], ready: false),
];

/// The Create tab: big colourful tiles, one per kind of thing to make.
class CreateScreen extends ConsumerWidget {
  const CreateScreen({super.key});

  void _open(BuildContext context, WidgetRef ref, CreateKind k) {
    HapticFeedback.selectionClick();
    if (k.title == 'Album') {
      createAlbumAndOpen(context, ref);
      return;
    }
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text('${k.title} is coming soon')));
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final wide = MediaQuery.sizeOf(context).width >= 840;
    final bottom = MediaQuery.paddingOf(context).bottom;
    final t = Theme.of(context).textTheme;
    final scheme = Theme.of(context).colorScheme;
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
            delegate: SliverChildListDelegate([for (final k in createKinds) CreateTile(kind: k, onTap: () => _open(context, ref, k))]),
          ),
        ),
        SliverPadding(padding: EdgeInsets.only(bottom: bottom + Px.s6)),
      ],
    );
  }
}

class CreateTile extends StatelessWidget {
  const CreateTile({super.key, required this.kind, required this.onTap});
  final CreateKind kind;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    return Semantics(
      button: true,
      label: kind.ready ? kind.title : '${kind.title}, coming soon',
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
                Positioned(
                  right: -18,
                  bottom: -18,
                  child: Icon(kind.icon, size: 120, color: Colors.white.withValues(alpha: 0.16)),
                ),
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
                          if (!kind.ready)
                            Container(
                              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                              decoration: BoxDecoration(color: Colors.black.withValues(alpha: 0.22), borderRadius: BorderRadius.circular(99)),
                              child: Text('Soon', style: t.labelSmall?.copyWith(color: Colors.white, fontWeight: FontWeight.w700)),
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
