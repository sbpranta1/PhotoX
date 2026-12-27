import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../api/api_error.dart';
import '../../api/models.g.dart';
import '../../core/theme.dart';
import 'album_widgets.dart';
import 'albums_controller.dart';

/// Picks an album (or makes a new one) and adds [ids] to it. Shows the
/// outcome as a snackbar; returns the album, or null when cancelled or failed.
/// [onView] lets the caller offer a "View" action that opens the album.
Future<Album?> addToAlbum(BuildContext context, Set<String> ids, {void Function(Album a)? onView, String? excludeAlbumId}) async {
  final container = ProviderScope.containerOf(context);
  final messenger = ScaffoldMessenger.of(context);
  final picked = await showModalBottomSheet<Object>(
    context: context,
    useRootNavigator: true,
    useSafeArea: true,
    isScrollControlled: true,
    showDragHandle: true,
    builder: (_) => _AlbumPickerSheet(count: ids.length, excludeId: excludeAlbumId),
  );
  if (picked == null || !context.mounted) return null;
  final ctrl = container.read(albumsProvider.notifier);
  try {
    final Album album;
    final int added;
    if (picked == _newAlbum) {
      final title = await promptText(context, title: 'New album', action: 'Create');
      if (title == null) return null;
      album = await ctrl.create(title, assetIds: ids.toList());
      added = album.assetCount.toInt();
    } else {
      album = picked as Album;
      added = await ctrl.addAssets(album.id, ids);
    }
    final skipped = ids.length - added;
    final msg = added == 0 ? 'Already in ${album.title}' : 'Added ${itemCount(added)} to ${album.title}${skipped > 0 ? ' ($skipped already there)' : ''}';
    messenger.showSnackBar(
      SnackBar(
        content: Text(msg),
        persist: false,
        action: onView == null ? null : SnackBarAction(label: 'View', onPressed: () => onView(album)),
      ),
    );
    return album;
  } catch (e) {
    messenger.showSnackBar(SnackBar(content: Text(ApiError.from(e).message)));
    return null;
  }
}

const _newAlbum = Object();

class _AlbumPickerSheet extends ConsumerWidget {
  const _AlbumPickerSheet({required this.count, this.excludeId});
  final int count;
  final String? excludeId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final t = Theme.of(context).textTheme;
    final scheme = Theme.of(context).colorScheme;
    final async = ref.watch(albumsProvider);
    final albums = writableAlbums(async.value ?? const []).where((a) => a.id != excludeId).toList();
    final dpr = MediaQuery.devicePixelRatioOf(context);
    return ConstrainedBox(
      constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(context).height * 0.75),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(Px.s5, 0, Px.s5, Px.s2),
            child: Text('Add ${count == 1 ? '1 item' : '$count items'} to', style: t.titleLarge?.copyWith(fontWeight: FontWeight.w700)),
          ),
          ListTile(
            contentPadding: const EdgeInsets.symmetric(horizontal: Px.s5),
            leading: Container(
              width: 52,
              height: 52,
              decoration: BoxDecoration(color: scheme.primaryContainer, borderRadius: BorderRadius.circular(Px.rSm)),
              child: Icon(Icons.add_rounded, color: scheme.onPrimaryContainer),
            ),
            title: const Text('New album'),
            onTap: () => Navigator.pop(context, _newAlbum),
          ),
          if (async.isLoading && async.value == null)
            const Padding(
              padding: EdgeInsets.all(Px.s6),
              child: Center(child: CircularProgressIndicator()),
            )
          else if (async.hasError && async.value == null)
            ListTile(
              contentPadding: const EdgeInsets.symmetric(horizontal: Px.s5),
              leading: const Icon(Icons.cloud_off_rounded),
              title: Text(ApiError.from(async.error!).message),
              trailing: TextButton(onPressed: () => ref.invalidate(albumsProvider), child: const Text('Retry')),
            )
          else
            Flexible(
              child: ListView.builder(
                shrinkWrap: true,
                padding: const EdgeInsets.only(bottom: Px.s4),
                itemCount: albums.length,
                itemBuilder: (context, i) {
                  final a = albums[i];
                  return ListTile(
                    contentPadding: const EdgeInsets.symmetric(horizontal: Px.s5),
                    leading: SizedBox.square(
                      dimension: 52,
                      child: AlbumCover(coverAssetId: a.coverAssetId, radius: Px.rSm, decodeWidth: (52 * dpr).round()),
                    ),
                    title: Text(a.title.isEmpty ? 'Untitled' : a.title, maxLines: 1, overflow: TextOverflow.ellipsis),
                    subtitle: Text([itemCount(a.assetCount), if (isSharedAlbum(a)) 'Shared'].join('  ·  ')),
                    onTap: () => Navigator.pop(context, a),
                  );
                },
              ),
            ),
        ],
      ),
    );
  }
}
