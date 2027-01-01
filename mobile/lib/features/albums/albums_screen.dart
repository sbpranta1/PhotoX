import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../api/api_error.dart';
import '../../api/models.g.dart';
import '../../core/theme.dart';
import '../timeline/timeline_parts.dart';
import 'album_widgets.dart';
import 'albums_controller.dart';

/// all | mine | shared
typedef AlbumFilter = String;

List<Album> filterAlbums(List<Album> all, AlbumFilter f) => switch (f) {
  'mine' => [
    for (final a in all)
      if (a.role == 'owner') a,
  ],
  'shared' => [
    for (final a in all)
      if (isSharedAlbum(a)) a,
  ],
  _ => all,
};

/// Creates an album and opens it.
Future<void> createAlbumAndOpen(BuildContext context, WidgetRef ref) async {
  final title = await promptText(context, title: 'New album', action: 'Create');
  if (title == null || !context.mounted) return;
  final messenger = ScaffoldMessenger.of(context);
  final router = GoRouter.of(context);
  try {
    final a = await ref.read(albumsProvider.notifier).create(title);
    router.push('/albums/${a.id}');
  } catch (e) {
    messenger.showSnackBar(SnackBar(content: Text(ApiError.from(e).message)));
  }
}

/// All / My albums / Shared.
class AlbumFilterChips extends StatelessWidget {
  const AlbumFilterChips({super.key, required this.value, required this.onChanged});
  final AlbumFilter value;
  final ValueChanged<AlbumFilter> onChanged;

  @override
  Widget build(BuildContext context) => Wrap(
    spacing: Px.s2,
    children: [
      for (final (v, label) in const [('all', 'All'), ('mine', 'My albums'), ('shared', 'Shared')])
        ChoiceChip(label: Text(label), selected: value == v, onSelected: (_) => onChanged(v)),
    ],
  );
}

/// The album grid (or its empty, error and loading states) as one sliver.
class AlbumsSliver extends ConsumerWidget {
  const AlbumsSliver({super.key, required this.filter});
  final AlbumFilter filter;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final async = ref.watch(albumsProvider);
    final all = async.value;
    if (all != null) {
      final list = filterAlbums(all, filter);
      if (list.isEmpty) {
        return SliverToBoxAdapter(
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: Px.s6),
            child: EmptyState(
              icon: filter == 'shared' ? Icons.people_alt_outlined : Icons.photo_album_outlined,
              title: filter == 'shared' ? 'No shared albums' : 'No albums yet',
              message: filter == 'shared'
                  ? 'Albums you share, and albums people share with you, show up here.'
                  : 'Group photos into albums. Select photos in Photos and pick Add to album, or start one here.',
              action: filter == 'shared'
                  ? null
                  : FilledButton.tonalIcon(
                      onPressed: () => createAlbumAndOpen(context, ref),
                      icon: const Icon(Icons.add_rounded),
                      label: const Text('New album'),
                    ),
            ),
          ),
        );
      }
      return _grid(list);
    }
    if (async.hasError) {
      return SliverToBoxAdapter(
        child: Padding(
          padding: const EdgeInsets.symmetric(vertical: Px.s6),
          child: EmptyState(
            icon: Icons.cloud_off_rounded,
            title: "Couldn't load albums",
            message: ApiError.from(async.error!).message,
            action: FilledButton.tonalIcon(
              onPressed: () => ref.invalidate(albumsProvider),
              icon: const Icon(Icons.refresh_rounded),
              label: const Text('Try again'),
            ),
          ),
        ),
      );
    }
    return const SliverToBoxAdapter(
      child: Padding(
        padding: EdgeInsets.all(Px.s8),
        child: Center(child: CircularProgressIndicator()),
      ),
    );
  }

  Widget _grid(List<Album> list) {
    return SliverPadding(
      padding: const EdgeInsets.symmetric(horizontal: Px.s4),
      sliver: SliverLayoutBuilder(
        builder: (context, c) {
          final w = c.crossAxisExtent;
          final cols = (w / 200).floor().clamp(2, 8);
          final tile = (w - (cols - 1) * Px.s3) / cols;
          return SliverGrid.builder(
            gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(
              crossAxisCount: cols,
              crossAxisSpacing: Px.s3,
              mainAxisSpacing: Px.s4,
              mainAxisExtent: tile + 52,
            ),
            itemCount: list.length,
            itemBuilder: (context, i) => AlbumCard(key: ValueKey(list[i].id), album: list[i], onTap: () => context.push('/albums/${list[i].id}')),
          );
        },
      ),
    );
  }
}
