import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/theme.dart';
import '../albums/albums_controller.dart';
import '../albums/albums_screen.dart';
import '../home/home_shell.dart';
import '../library/import_card.dart';
import '../library/locked.dart';
import '../map/map_screen.dart';
import '../people/people_screen.dart';

/// One shortcut on the Collections tab.
typedef CollectionShortcut = ({IconData icon, String label, Color color, void Function(BuildContext) open});

final collectionShortcuts = <CollectionShortcut>[
  (icon: Icons.favorite_rounded, label: 'Favorites', color: Px.favorite, open: (c) => c.push('/collections/favorites')),
  (icon: Icons.map_rounded, label: 'Places', color: const Color(0xFF10B981), open: (c) => Navigator.of(c).push(MaterialPageRoute<void>(builder: (_) => const MapScreen()))),
  (icon: Icons.link_rounded, label: 'Shared links', color: Px.brand, open: (c) => c.push('/collections/links')),
  (icon: Icons.archive_rounded, label: 'Archive', color: const Color(0xFFF59E0B), open: (c) => c.push('/collections/archive')),
  (icon: Icons.lock_rounded, label: 'Locked folder', color: Px.accent, open: openLocked),
  (icon: Icons.delete_rounded, label: 'Trash', color: const Color(0xFF64748B), open: (c) => c.push('/collections/trash')),
];

/// Everything that is not the timeline, in one place (Google Photos'
/// Collections): shortcuts, people, then every album.
class CollectionsScreen extends ConsumerStatefulWidget {
  const CollectionsScreen({super.key});

  @override
  ConsumerState<CollectionsScreen> createState() => _CollectionsScreenState();
}

class _CollectionsScreenState extends ConsumerState<CollectionsScreen> {
  AlbumFilter _filter = 'all';

  @override
  Widget build(BuildContext context) {
    final wide = MediaQuery.sizeOf(context).width >= 840;
    final bottom = MediaQuery.paddingOf(context).bottom;
    final t = Theme.of(context).textTheme;
    return RefreshIndicator(
      edgeOffset: MediaQuery.paddingOf(context).top + 64,
      onRefresh: () => ref.read(albumsProvider.notifier).refresh().catchError((_) {}),
      child: CustomScrollView(
        physics: const AlwaysScrollableScrollPhysics(),
        slivers: [
          SliverAppBar.large(
            title: const Text('Collections'),
            actions: [
              IconButton(tooltip: 'New album', onPressed: () => createAlbumAndOpen(context, ref), icon: const Icon(Icons.add_rounded)),
              if (!wide)
                const Padding(
                  padding: EdgeInsets.only(left: Px.s1, right: Px.s4),
                  child: AccountButton(),
                ),
            ],
          ),
          SliverPadding(
            padding: const EdgeInsets.symmetric(horizontal: Px.s4),
            sliver: SliverGrid(
              gridDelegate: const SliverGridDelegateWithMaxCrossAxisExtent(
                maxCrossAxisExtent: 260,
                mainAxisExtent: 68,
                crossAxisSpacing: Px.s2,
                mainAxisSpacing: Px.s2,
              ),
              delegate: SliverChildListDelegate([for (final s in collectionShortcuts) ShortcutTile(shortcut: s)]),
            ),
          ),
          const SliverToBoxAdapter(child: ImportCard()),
          const SliverToBoxAdapter(child: PeopleStrip()),
          SliverToBoxAdapter(
            child: Padding(
              padding: const EdgeInsets.fromLTRB(Px.s4, Px.s6, Px.s4, Px.s3),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text('Albums', style: t.headlineSmall?.copyWith(fontWeight: FontWeight.w700)),
                  const SizedBox(height: Px.s3),
                  AlbumFilterChips(value: _filter, onChanged: (v) => setState(() => _filter = v)),
                ],
              ),
            ),
          ),
          AlbumsSliver(filter: _filter),
          SliverPadding(padding: EdgeInsets.only(bottom: bottom + Px.s6)),
        ],
      ),
    );
  }
}

/// A soft card with a tinted, gently lit icon badge.
class ShortcutTile extends StatelessWidget {
  const ShortcutTile({super.key, required this.shortcut});
  final CollectionShortcut shortcut;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final dark = scheme.brightness == Brightness.dark;
    final c = shortcut.color;
    return Material(
      color: scheme.surfaceContainerHigh.withValues(alpha: dark ? 0.9 : 1),
      borderRadius: BorderRadius.circular(Px.rMd + 2),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: () {
          HapticFeedback.selectionClick();
          shortcut.open(context);
        },
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: Px.s3),
          child: Row(
            children: [
              Container(
                width: 42,
                height: 42,
                decoration: BoxDecoration(
                  borderRadius: BorderRadius.circular(Px.rSm + 2),
                  gradient: LinearGradient(
                    begin: Alignment.topLeft,
                    end: Alignment.bottomRight,
                    colors: [Color.lerp(c, Colors.white, 0.18)!, c],
                  ),
                  boxShadow: [BoxShadow(color: c.withValues(alpha: dark ? 0.35 : 0.3), blurRadius: 10, offset: const Offset(0, 3))],
                ),
                child: Icon(shortcut.icon, color: Colors.white, size: 22),
              ),
              const SizedBox(width: Px.s3),
              Expanded(
                child: Text(
                  shortcut.label,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: Theme.of(context).textTheme.titleSmall?.copyWith(fontWeight: FontWeight.w600),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
