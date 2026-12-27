import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../api/api_error.dart';
import '../../api/models.g.dart';
import '../../core/session.dart';
import '../timeline/timeline_controller.dart';
import '../viewer/viewer_screen.dart';
import 'search_filter.dart';

/// Rows per request. The server's own default; big enough that most searches
/// are one page.
const searchPageSize = 200;

/// How long typing settles before a request goes out.
const searchDebounce = Duration(milliseconds: 350);

@immutable
class SearchState {
  const SearchState({
    this.filter = const SearchFilter(),
    this.items = const [],
    this.total = 0,
    this.nextCursor,
    this.loading = false,
    this.loadingMore = false,
    this.error,
  });

  final SearchFilter filter;
  final List<TimelineAsset> items;
  final int total;

  /// Offset of the next page, or null when everything is loaded.
  final int? nextCursor;
  final bool loading;
  final bool loadingMore;
  final String? error;

  /// True once there is something to search for (otherwise: suggestions).
  bool get active => !filter.isEmpty;

  SearchState copyWith({
    SearchFilter? filter,
    List<TimelineAsset>? items,
    int? total,
    int? nextCursor,
    bool clearCursor = false,
    bool? loading,
    bool? loadingMore,
    String? error,
    bool clearError = false,
  }) => SearchState(
    filter: filter ?? this.filter,
    items: items ?? this.items,
    total: total ?? this.total,
    nextCursor: clearCursor ? null : nextCursor ?? this.nextCursor,
    loading: loading ?? this.loading,
    loadingMore: loadingMore ?? this.loadingMore,
    error: clearError ? null : error ?? this.error,
  );
}

/// The Search tab's results. A provider, not widget state, so the full-screen
/// viewer can page through the same list and update it after a bulk action.
class SearchResultsController extends Notifier<SearchState> {
  Timer? _debounce;

  /// Bumped per request so a slow answer never overwrites a newer query.
  int _generation = 0;

  @override
  SearchState build() {
    ref.onDispose(() => _debounce?.cancel());
    return const SearchState();
  }

  /// As-you-type: keeps the text immediately, searches once typing settles.
  void setText(String value) {
    final filter = state.filter.withText(value);
    _debounce?.cancel();
    if (filter.isEmpty) {
      _generation++;
      state = SearchState(filter: filter);
      return;
    }
    state = state.copyWith(filter: filter);
    _debounce = Timer(searchDebounce, () => search(filter));
  }

  /// Keyboard "search" key: no waiting.
  void submit() {
    _debounce?.cancel();
    if (state.filter.isEmpty) return;
    search(state.filter);
  }

  /// Runs a suggestion or quick filter (and shows it as the facet chip).
  void apply(SearchFilter filter) {
    _debounce?.cancel();
    if (filter.isEmpty) {
      _generation++;
      state = SearchState(filter: filter);
      return;
    }
    search(filter);
  }

  /// The chip's close button: keep the typed words, drop the facet.
  void clearFacet() => apply(state.filter.withoutFacet);

  void clear() => apply(const SearchFilter());

  Future<void> refresh() => search(state.filter);

  Future<void> search(SearchFilter filter) async {
    if (filter.isEmpty) return;
    final generation = ++_generation;
    state = state.copyWith(filter: filter, loading: true, loadingMore: false, clearError: true);
    try {
      final page = await _fetch(filter, 0);
      if (!ref.mounted || generation != _generation) return;
      state = SearchState(filter: filter, items: page.items, total: page.total.toInt(), nextCursor: page.nextCursor?.toInt());
    } catch (e) {
      if (!ref.mounted || generation != _generation) return;
      state = state.copyWith(loading: false, error: ApiError.from(e).message);
    }
  }

  /// Infinite scroll. Safe to call on every frame near the end.
  Future<void> loadMore() async {
    final now = state;
    final cursor = now.nextCursor;
    if (cursor == null || now.loading || now.loadingMore) return;
    final generation = _generation;
    state = now.copyWith(loadingMore: true, clearError: true);
    try {
      final page = await _fetch(now.filter, cursor);
      if (!ref.mounted || generation != _generation) return;
      state = state.copyWith(
        items: mergePage(state.items, page.items),
        total: page.total.toInt(),
        nextCursor: page.nextCursor?.toInt(),
        clearCursor: page.nextCursor == null,
        loadingMore: false,
      );
    } catch (e) {
      if (!ref.mounted || generation != _generation) return;
      state = state.copyWith(loadingMore: false, error: ApiError.from(e).message);
    }
  }

  Future<SearchResult> _fetch(SearchFilter filter, int cursor) {
    final p = filter.toQuery();
    return ref
        .read(apiProvider)
        .getSearch(
          q: p['q'],
          city: p['city'],
          country: p['country'],
          camera: p['camera'],
          type: p['type'],
          favorite: p['favorite'],
          hasLocation: p['hasLocation'],
          dateFrom: p['dateFrom'],
          dateTo: p['dateTo'],
          limit: searchPageSize,
          cursor: cursor,
        );
  }

  void removeAssets(Set<String> ids) {
    final now = state;
    if (ids.isEmpty || !now.items.any((a) => ids.contains(a.id))) return;
    final kept = [
      for (final a in now.items)
        if (!ids.contains(a.id)) a,
    ];
    state = now.copyWith(items: kept, total: (now.total - (now.items.length - kept.length)).clamp(0, 1 << 31));
  }

  void setFavorite(Set<String> ids, bool value) {
    final now = state;
    if (!now.items.any((a) => ids.contains(a.id))) return;
    state = now.copyWith(
      items: [
        for (final a in now.items)
          if (ids.contains(a.id)) a.copyWith(isFavorite: value) else a,
      ],
    );
  }

  /// Server-side bulk action, mirrored into the result list.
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
        if (state.filter.favorite) removeAssets(ids);
      default:
        removeAssets(ids);
    }
  }
}

final searchProvider = NotifierProvider<SearchResultsController, SearchState>(SearchResultsController.new);

/// Cameras, places and years to offer before anything is typed.
final searchSuggestionsProvider = FutureProvider<SearchSuggestions>((ref) => ref.watch(apiProvider).getSearchSuggestions());

/// Keeps a bulk action from a result list in step with the main timeline.
Future<void> refreshMainTimeline(ProviderContainer c) => c.read(timelineProvider(timelineMain).notifier).refresh().catchError((Object _) {});

/// The viewer over the current search results. [key] is the filter's key, so
/// the hero tags match the grid that opened it.
ViewerSource searchViewerSource(String key) => ViewerSource(
  id: 'search:$key',
  items: searchProvider.select<List<TimelineAsset>?>((s) => s.items),
  bulk: (c, ids, action) async {
    await c.read(searchProvider.notifier).bulk(ids, action);
    unawaited(refreshMainTimeline(c));
  },
  refresh: (c) => c.read(searchProvider.notifier).refresh(),
  nearEdge: (c, i) {
    final s = c.read(searchProvider);
    if (i >= s.items.length - 8) unawaited(c.read(searchProvider.notifier).loadMore());
  },
);
