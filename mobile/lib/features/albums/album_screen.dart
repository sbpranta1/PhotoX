import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../api/api_error.dart';
import '../../api/models.g.dart';
import '../../core/theme.dart';
import '../sharing/share_link_sheet.dart';
import '../timeline/timeline_parts.dart';
import '../timeline/timeline_view.dart';
import 'album_members_sheet.dart';
import 'album_widgets.dart';
import 'albums_controller.dart';

/// One album: its photos as a timeline, plus album actions.
class AlbumScreen extends ConsumerStatefulWidget {
  const AlbumScreen({super.key, required this.id});
  final String id;

  @override
  ConsumerState<AlbumScreen> createState() => _AlbumScreenState();
}

class _AlbumScreenState extends ConsumerState<AlbumScreen> {
  Object? _error;
  bool _loading = false;

  @override
  void initState() {
    super.initState();
    // Deep links and fresh starts land here before the list has loaded.
    if (ref.read(albumProvider(widget.id)) == null) _load();
  }

  Future<void> _load() async {
    setState(() {
      _error = null;
      _loading = true;
    });
    try {
      await ref.read(albumsProvider.notifier).reload(widget.id);
    } catch (e) {
      if (mounted) setState(() => _error = e);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _addPhotos(Album a) async {
    final messenger = ScaffoldMessenger.of(context);
    final albums = ref.read(albumsProvider.notifier);
    await Navigator.of(context, rootNavigator: true).push(
      MaterialPageRoute<void>(
        fullscreenDialog: true,
        builder: (c) => Scaffold(
          body: TimelineView(
            title: 'Add to ${a.title}',
            pick: (
              label: 'Add',
              onDone: (ids) async {
                try {
                  final n = await albums.addAssets(a.id, ids);
                  messenger.showSnackBar(SnackBar(content: Text(n == 0 ? 'Already in this album' : 'Added ${itemCount(n)}')));
                  if (c.mounted) Navigator.pop(c);
                } catch (e) {
                  messenger.showSnackBar(SnackBar(content: Text(ApiError.from(e).message)));
                }
              },
            ),
          ),
        ),
      ),
    );
  }

  Future<void> _menu(String v, Album a) async {
    final ctrl = ref.read(albumsProvider.notifier);
    final messenger = ScaffoldMessenger.of(context);
    final router = GoRouter.of(context);
    try {
      switch (v) {
        case 'rename':
          final t = await promptText(context, title: 'Rename album', initial: a.title);
          if (t != null && t != a.title) await ctrl.rename(a.id, t);
        case 'people':
          await showAlbumMembers(context, a);
        case 'link':
          await showShareLinkSheet(context, albumId: a.id, title: a.title);
        case 'delete':
          final ok = await confirm(
            context,
            icon: Icons.delete_outline_rounded,
            title: 'Delete "${a.title}"?',
            message: 'The album goes away for everyone it is shared with. The photos stay in your library.',
            action: 'Delete',
          );
          if (!ok) return;
          await ctrl.delete(a.id);
          router.pop();
          messenger.showSnackBar(const SnackBar(content: Text('Album deleted')));
        case 'leave':
          final ok = await confirm(
            context,
            icon: Icons.logout_rounded,
            title: 'Leave "${a.title}"?',
            message: 'You will stop seeing this album. Photos you added stay in it.',
            action: 'Leave',
          );
          if (!ok) return;
          await ctrl.leave(a.id);
          router.pop();
      }
    } catch (e) {
      messenger.showSnackBar(SnackBar(content: Text(ApiError.from(e).message)));
    }
  }

  @override
  Widget build(BuildContext context) {
    final a = ref.watch(albumProvider(widget.id));
    final back = IconButton(tooltip: 'Back', onPressed: () => context.pop(), icon: const Icon(Icons.arrow_back_rounded));
    if (a == null) {
      return Scaffold(
        appBar: AppBar(leading: back),
        body: _loading
            ? const Center(child: CircularProgressIndicator())
            : _error == null
            // Deleted, or you were removed, while it was open (e.g. from another device).
            ? const EmptyState(icon: Icons.photo_album_outlined, title: 'This album is gone', message: 'It was deleted or is no longer shared with you.')
            : EmptyState(
                icon: Icons.photo_album_outlined,
                title: "Couldn't open this album",
                message: ApiError.from(_error!).message,
                action: FilledButton.tonalIcon(onPressed: _load, icon: const Icon(Icons.refresh_rounded), label: const Text('Try again')),
              ),
      );
    }
    final owner = a.role == 'owner';
    final canEdit = a.role != 'viewer';
    return TimelineView(
      key: ValueKey(a.id),
      query: albumQuery(a.id),
      title: a.title.isEmpty ? 'Untitled' : a.title,
      leading: back,
      selectionActions: selectionActionsFor('album', canEdit: canEdit),
      emptyIcon: Icons.photo_album_outlined,
      emptyTitle: 'This album is empty',
      emptyMessage: canEdit ? 'Add photos from your library.' : 'Photos added to this album show up here.',
      emptyAction: canEdit
          ? FilledButton.tonalIcon(onPressed: () => _addPhotos(a), icon: const Icon(Icons.add_photo_alternate_outlined), label: const Text('Add photos'))
          : null,
      actions: [
        if (canEdit) IconButton(tooltip: 'Add photos', onPressed: () => _addPhotos(a), icon: const Icon(Icons.add_photo_alternate_outlined)),
        IconButton(
          tooltip: 'Shared with',
          onPressed: () => showAlbumMembers(context, a),
          icon: Icon(isSharedAlbum(a) ? Icons.people_alt_rounded : Icons.person_add_alt_1_outlined),
        ),
        PopupMenuButton<String>(
          tooltip: 'More',
          icon: const Icon(Icons.more_vert_rounded),
          onSelected: (v) => _menu(v, a),
          itemBuilder: (_) => [
            if (owner) const PopupMenuItem(value: 'link', child: _MenuRow(Icons.link_rounded, 'Create link')),
            const PopupMenuItem(value: 'people', child: _MenuRow(Icons.people_alt_outlined, 'Shared with')),
            if (owner) const PopupMenuItem(value: 'rename', child: _MenuRow(Icons.edit_outlined, 'Rename')),
            const PopupMenuDivider(),
            if (owner)
              const PopupMenuItem(value: 'delete', child: _MenuRow(Icons.delete_outline_rounded, 'Delete album'))
            else
              const PopupMenuItem(value: 'leave', child: _MenuRow(Icons.logout_rounded, 'Leave album')),
          ],
        ),
      ],
    );
  }
}

class _MenuRow extends StatelessWidget {
  const _MenuRow(this.icon, this.label);
  final IconData icon;
  final String label;

  @override
  Widget build(BuildContext context) => Row(
    children: [
      Icon(icon, size: 20),
      const SizedBox(width: Px.s3),
      Text(label),
    ],
  );
}
