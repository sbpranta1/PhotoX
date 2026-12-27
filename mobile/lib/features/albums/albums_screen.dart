import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../api/api_error.dart';
import '../../api/models.g.dart';
import '../../core/theme.dart';
import '../home/home_shell.dart';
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

class AlbumsScreen extends ConsumerStatefulWidget {
  const AlbumsScreen({super.key});

  @override
  ConsumerState<AlbumsScreen> createState() => _AlbumsScreenState();
}

class _AlbumsScreenState extends ConsumerState<AlbumsScreen> {
  AlbumFilter _filter = 'all';

  @override
  Widget build(BuildContext context) {
    final async = ref.watch(albumsProvider);
    final wide = MediaQuery.sizeOf(context).width >= 840;
    final bottom = MediaQuery.paddingOf(context).bottom;
    final all = async.value;

    final Widget content;
    if (all != null) {
      final list = filterAlbums(all, _filter);
      content = list.isEmpty
          ? SliverFillRemaining(
              hasScrollBody: false,
              child: EmptyState(
                icon: _filter == 'shared' ? Icons.people_alt_outlined : Icons.photo_album_outlined,
                title: _filter == 'shared' ? 'No shared albums' : 'No albums yet',
                message: _filter == 'shared'
                    ? 'Albums you share, and albums people share with you, show up here.'
                    : 'Group photos into albums. Select photos in Photos and pick Add to album, or start one here.',
                action: _filter == 'shared'
                    ? null
                    : FilledButton.tonalIcon(
                        onPressed: () => createAlbumAndOpen(context, ref),
                        icon: const Icon(Icons.add_rounded),
                        label: const Text('New album'),
                      ),
              ),
            )
          : _grid(list);
    } else if (async.hasError) {
      content = SliverFillRemaining(
        hasScrollBody: false,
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
      );
    } else {
      content = const SliverFillRemaining(hasScrollBody: false, child: Center(child: CircularProgressIndicator()));
    }

    return RefreshIndicator(
      edgeOffset: MediaQuery.paddingOf(context).top + 64,
      onRefresh: () => ref.read(albumsProvider.notifier).refresh().catchError((_) {}),
      child: CustomScrollView(
        physics: const AlwaysScrollableScrollPhysics(),
        slivers: [
          SliverAppBar.large(
            title: const Text('Albums'),
            actions: [
              IconButton(tooltip: 'New album', onPressed: () => createAlbumAndOpen(context, ref), icon: const Icon(Icons.add_rounded)),
              if (!wide)
                const Padding(
                  padding: EdgeInsets.only(left: Px.s1, right: Px.s4),
                  child: AccountButton(),
                ),
            ],
          ),
          SliverToBoxAdapter(
            child: Padding(
              padding: const EdgeInsets.fromLTRB(Px.s4, 0, Px.s4, Px.s3),
              child: Wrap(
                spacing: Px.s2,
                children: [
                  for (final (v, label) in const [('all', 'All'), ('mine', 'My albums'), ('shared', 'Shared')])
                    ChoiceChip(label: Text(label), selected: _filter == v, onSelected: (_) => setState(() => _filter = v)),
                ],
              ),
            ),
          ),
          content,
          SliverPadding(padding: EdgeInsets.only(bottom: bottom + Px.s4)),
        ],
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
