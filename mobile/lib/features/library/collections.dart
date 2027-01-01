import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../api/api_error.dart';
import '../../core/session.dart';
import '../albums/album_widgets.dart';
import '../albums/albums_controller.dart';
import '../timeline/timeline_controller.dart';
import '../timeline/timeline_view.dart';

TimelineQuery viewQuery(String view) => (view: view, albumId: null, who: 'all');

Widget backButton(BuildContext context) =>
    IconButton(tooltip: 'Back', onPressed: () => context.canPop() ? context.pop() : context.go('/collections'), icon: const Icon(Icons.arrow_back_rounded));

class FavoritesScreen extends StatelessWidget {
  const FavoritesScreen({super.key});

  @override
  Widget build(BuildContext context) => TimelineView(
    query: viewQuery('favorites'),
    title: 'Favorites',
    leading: backButton(context),
    emptyIcon: Icons.favorite_border_rounded,
    emptyTitle: 'No favorites yet',
    emptyMessage: 'Tap the heart on a photo to keep it here.',
  );
}

class ArchiveScreen extends StatelessWidget {
  const ArchiveScreen({super.key});

  @override
  Widget build(BuildContext context) => TimelineView(
    query: viewQuery('archive'),
    title: 'Archive',
    leading: backButton(context),
    emptyIcon: Icons.archive_outlined,
    emptyTitle: 'Archive is empty',
    emptyMessage: 'Archived photos leave your Photos view but stay in albums and search.',
  );
}

class TrashScreen extends ConsumerWidget {
  const TrashScreen({super.key});

  Future<void> _all(BuildContext context, WidgetRef ref, bool empty) async {
    final ok = await confirm(
      context,
      icon: empty ? Icons.delete_forever_rounded : Icons.restore_rounded,
      title: empty ? 'Empty trash?' : 'Restore everything?',
      message: empty ? 'Everything in trash is deleted forever. This cannot be undone.' : 'Every item in trash goes back to your library.',
      action: empty ? 'Empty trash' : 'Restore all',
    );
    if (!ok || !context.mounted) return;
    final messenger = ScaffoldMessenger.of(context);
    final api = ref.read(apiProvider);
    try {
      final n = empty ? (await api.postTrashEmpty()).affected : (await api.postTrashRestoreAll()).affected;
      ref.invalidate(timelineProvider(viewQuery('trash')));
      if (!empty) ref.read(timelineProvider(timelineMain).notifier).refresh().ignore();
      messenger.showSnackBar(SnackBar(content: Text('${itemCount(n)} ${empty ? 'deleted' : 'restored'}')));
    } catch (e) {
      messenger.showSnackBar(SnackBar(content: Text(ApiError.from(e).message)));
    }
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final days = ref.watch(authProvider.select((a) => a.value?.info?.trashRetentionDays?.toInt()));
    final has = ref.watch(timelineProvider(viewQuery('trash')).select((v) => (v.value?.buckets.isNotEmpty ?? false)));
    return TimelineView(
      query: viewQuery('trash'),
      title: 'Trash',
      leading: backButton(context),
      emptyIcon: Icons.delete_outline_rounded,
      emptyTitle: 'Trash is empty',
      emptyMessage: days == null || days <= 0
          ? 'Items you delete wait here before they are gone for good.'
          : 'Items you delete stay here for $days days, then are gone for good.',
      actions: [
        if (has)
          PopupMenuButton<bool>(
            tooltip: 'More',
            icon: const Icon(Icons.more_vert_rounded),
            onSelected: (empty) => _all(context, ref, empty),
            itemBuilder: (_) => const [PopupMenuItem(value: false, child: Text('Restore all')), PopupMenuItem(value: true, child: Text('Empty trash'))],
          ),
      ],
    );
  }
}
