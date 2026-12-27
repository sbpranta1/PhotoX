import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../api/api_error.dart';
import '../../api/models.g.dart';
import '../../core/session.dart';
import '../search/search_controller.dart' show refreshMainTimeline;
import '../search/search_filter.dart' show mergePage;
import '../viewer/viewer_screen.dart';

/// Rows per request for a person's photos (the server's own default).
const personPageSize = 200;

/// Everyone found in the signed-in person's own library. Hidden people are
/// left out unless asked for, which is what the People screen's toggle does.
final peopleProvider = FutureProvider.family<PeopleList, bool>(
  (ref, includeHidden) => ref.watch(apiProvider).getPeople(includeHidden: includeHidden ? 'true' : null),
);

/// One person, for the header of their screen.
final personProvider = FutureProvider.family<Person, String>((ref, id) => ref.watch(apiProvider).getPeopleById(id));

/// The faces in one photo, for the info sheet's "People in this photo".
final assetFacesProvider = FutureProvider.autoDispose.family<List<AssetFace>, String>((ref, assetId) => ref.watch(apiProvider).getAssetsByIdFaces(assetId));

/// Re-reads everything about people after a rename, a merge or a correction.
void invalidatePeople(WidgetRef ref) {
  ref.invalidate(peopleProvider);
  ref.invalidate(personProvider);
}

@immutable
class PersonAssetsState {
  const PersonAssetsState({this.items = const [], this.total = 0, this.nextCursor, this.loadingMore = false, this.error});

  final List<TimelineAsset> items;
  final int total;

  /// Offset of the next page, or null when everything is loaded.
  final int? nextCursor;
  final bool loadingMore;
  final String? error;

  PersonAssetsState copyWith({
    List<TimelineAsset>? items,
    int? total,
    int? nextCursor,
    bool clearCursor = false,
    bool? loadingMore,
    String? error,
    bool clearError = false,
  }) => PersonAssetsState(
    items: items ?? this.items,
    total: total ?? this.total,
    nextCursor: clearCursor ? null : nextCursor ?? this.nextCursor,
    loadingMore: loadingMore ?? this.loadingMore,
    error: clearError ? null : error ?? this.error,
  );
}

/// A person's photos, paged. A provider rather than widget state so the
/// full-screen viewer pages through the same list and stays in step with it.
class PersonAssetsController extends AsyncNotifier<PersonAssetsState> {
  PersonAssetsController(this.personId);
  final String personId;

  @override
  Future<PersonAssetsState> build() async {
    final page = await ref.watch(apiProvider).getPeopleByIdAssets(personId, limit: personPageSize, cursor: 0);
    return PersonAssetsState(items: page.items, total: page.total.toInt(), nextCursor: page.nextCursor?.toInt());
  }

  Future<void> refresh() async {
    final page = await ref.read(apiProvider).getPeopleByIdAssets(personId, limit: personPageSize, cursor: 0);
    if (!ref.mounted) return;
    state = AsyncData(PersonAssetsState(items: page.items, total: page.total.toInt(), nextCursor: page.nextCursor?.toInt()));
  }

  /// Infinite scroll. Safe to call on every frame near the end.
  Future<void> loadMore() async {
    final now = state.value;
    final cursor = now?.nextCursor;
    if (now == null || cursor == null || now.loadingMore) return;
    state = AsyncData(now.copyWith(loadingMore: true, clearError: true));
    try {
      final page = await ref.read(apiProvider).getPeopleByIdAssets(personId, limit: personPageSize, cursor: cursor);
      if (!ref.mounted) return;
      final cur = state.value ?? now;
      state = AsyncData(
        cur.copyWith(
          items: mergePage(cur.items, page.items),
          total: page.total.toInt(),
          nextCursor: page.nextCursor?.toInt(),
          clearCursor: page.nextCursor == null,
          loadingMore: false,
        ),
      );
    } catch (e) {
      if (!ref.mounted) return;
      state = AsyncData((state.value ?? now).copyWith(loadingMore: false, error: ApiError.from(e).message));
    }
  }

  void removeAssets(Set<String> ids) {
    final now = state.value;
    if (now == null || ids.isEmpty || !now.items.any((a) => ids.contains(a.id))) {
      return;
    }
    final kept = [
      for (final a in now.items)
        if (!ids.contains(a.id)) a,
    ];
    state = AsyncData(now.copyWith(items: kept, total: (now.total - (now.items.length - kept.length)).clamp(0, 1 << 31)));
  }

  void setFavorite(Set<String> ids, bool value) {
    final now = state.value;
    if (now == null || !now.items.any((a) => ids.contains(a.id))) return;
    state = AsyncData(
      now.copyWith(
        items: [
          for (final a in now.items)
            if (ids.contains(a.id)) a.copyWith(isFavorite: value) else a,
        ],
      ),
    );
  }

  /// Server-side bulk action, mirrored into this list.
  Future<void> bulk(Set<String> ids, String action) async {
    await ref
        .read(apiProvider)
        .postAssetsBulk(
          body: BulkAssetRequest(ids: ids.toList(), action: action),
        );
    switch (action) {
      case 'favorite':
        setFavorite(ids, true);
      case 'unfavorite':
        setFavorite(ids, false);
      default:
        removeAssets(ids);
    }
  }
}

final personAssetsProvider = AsyncNotifierProvider.family<PersonAssetsController, PersonAssetsState, String>(PersonAssetsController.new);

/// The viewer over one person's photos.
ViewerSource personViewerSource(String personId) => ViewerSource(
  id: 'person:$personId',
  items: personAssetsProvider(personId).select<List<TimelineAsset>?>((s) => s.value?.items),
  bulk: (c, ids, action) async {
    await c.read(personAssetsProvider(personId).notifier).bulk(ids, action);
    unawaited(refreshMainTimeline(c));
  },
  refresh: (c) => c.read(personAssetsProvider(personId).notifier).refresh(),
  nearEdge: (c, i) {
    final s = c.read(personAssetsProvider(personId)).value;
    if (s != null && i >= s.items.length - 8) {
      unawaited(c.read(personAssetsProvider(personId).notifier).loadMore());
    }
  },
);
