import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../api/models.g.dart';
import '../../core/session.dart';
import '../timeline/timeline_controller.dart';

/// The timeline query for one album's photos.
TimelineQuery albumQuery(String id) => (view: 'album', albumId: id, who: 'all');

/// Every album you can see (yours and shared with you), most recently
/// changed first, as the server orders them.
class AlbumsController extends AsyncNotifier<List<Album>> {
  @override
  Future<List<Album>> build() => ref.watch(apiProvider).getAlbums(filter: 'all');

  Future<void> refresh() async {
    final list = await ref.read(apiProvider).getAlbums(filter: 'all');
    if (ref.mounted) state = AsyncData(list);
  }

  void _put(Album a) {
    final now = state.value ?? const <Album>[];
    final i = now.indexWhere((x) => x.id == a.id);
    state = AsyncData(i < 0 ? [a, ...now] : [for (final x in now) x.id == a.id ? a : x]);
  }

  void _drop(String id) {
    final now = state.value;
    if (now == null) return;
    state = AsyncData([
      for (final x in now)
        if (x.id != id) x,
    ]);
  }

  /// Re-reads one album (count and cover change when photos move).
  Future<Album> reload(String id) async {
    final a = await ref.read(apiProvider).getAlbumsById(id);
    if (ref.mounted) _put(a);
    return a;
  }

  Future<Album> create(String title, {List<String> assetIds = const []}) async {
    final a = await ref
        .read(apiProvider)
        .postAlbums(
          body: CreateAlbumRequest(title: title, assetIds: assetIds.isEmpty ? null : assetIds),
        );
    _put(a);
    return a;
  }

  Future<Album> rename(String id, String title) async {
    final a = await ref.read(apiProvider).patchAlbumsById(id, body: UpdateAlbumRequest(title: title));
    _put(a);
    return a;
  }

  Future<Album> setCover(String id, String assetId) async {
    final a = await ref.read(apiProvider).patchAlbumsById(id, body: UpdateAlbumRequest(coverAssetId: assetId));
    _put(a);
    return a;
  }

  Future<void> delete(String id) async {
    await ref.read(apiProvider).deleteAlbumsById(id);
    _drop(id);
  }

  Future<void> leave(String id) async {
    await ref.read(apiProvider).postAlbumsByIdLeave(id);
    _drop(id);
  }

  /// Adds photos; returns how many were new to the album.
  Future<int> addAssets(String id, Set<String> ids) async {
    final res = await ref.read(apiProvider).postAlbumsByIdAssets(id, body: AssetIdsRequest(ids: ids.toList()));
    ref.invalidate(timelineProvider(albumQuery(id)));
    unawaited(reload(id).then((_) {}, onError: (_) {}));
    return res.affected.toInt();
  }

  Future<int> removeAssets(String id, Set<String> ids) async {
    final res = await ref.read(apiProvider).postAlbumsByIdAssetsRemove(id, body: AssetIdsRequest(ids: ids.toList()));
    ref.read(timelineProvider(albumQuery(id)).notifier).removeAssets(ids);
    unawaited(reload(id).then((_) {}, onError: (_) {}));
    return res.affected.toInt();
  }
}

final albumsProvider = AsyncNotifierProvider<AlbumsController, List<Album>>(AlbumsController.new);

/// One album from the loaded list, or null until it is known.
final albumProvider = Provider.autoDispose.family<Album?, String>((ref, id) {
  final list = ref.watch(albumsProvider).value;
  if (list == null) return null;
  for (final a in list) {
    if (a.id == id) return a;
  }
  return null;
});

/// Albums you can add photos to (yours, and shared ones where you contribute).
List<Album> writableAlbums(List<Album> all) => [
  for (final a in all)
    if (a.role != 'viewer') a,
];

bool isSharedAlbum(Album a) => a.role != 'owner' || a.memberCount > 0;

/// "12 items", "1 item".
String itemCount(num n) => '${n.toInt()} ${n == 1 ? 'item' : 'items'}';
