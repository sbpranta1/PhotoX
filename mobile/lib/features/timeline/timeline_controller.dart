import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../api/api_error.dart';
import '../../api/client.g.dart';
import '../../api/models.g.dart';
import '../../core/session.dart';
import 'photos_who.dart';

/// Which slice of the library a timeline shows. Records compare by value, so
/// the same query always maps to the same provider instance.
typedef TimelineQuery = ({String view, String? albumId, String who});

/// The Photos tab. While a Duo is active it shows one of two tabs, my
/// library or what my partner shares ([photosWhoProvider]); otherwise everything.
const timelineMain = (view: 'timeline', albumId: null, who: 'all');

@immutable
class TimelineData {
  TimelineData({required this.buckets, required this.months, required this.version, this.failed = const {}});

  /// Newest month first, with counts: enough to lay out the whole scroll range.
  final List<TimelineBucket> buckets;

  /// Months fetched so far.
  final Map<String, List<TimelineAsset>> months;

  /// Bumped on every change, so layouts can memoize on one int.
  final int version;
  final Set<String> failed;

  int get total => buckets.fold(0, (a, b) => a + b.count.toInt());

  /// Every loaded asset in display order (what the viewer pages through).
  /// Computed once per data version, so repeated reads are free and the list
  /// is identity-stable for `select`.
  late final List<TimelineAsset> flat = List.unmodifiable([for (final b in buckets) ...?months[b.month]]);

  /// Position of each asset id in [flat].
  late final Map<String, int> indexOf = {for (var i = 0; i < flat.length; i++) flat[i].id: i};

  /// (first [flat] index, month) for each non-empty loaded month, in display
  /// order; used to map a flat index back to its month.
  late final List<(int, String)> _monthStarts = () {
    final out = <(int, String)>[];
    var n = 0;
    for (final b in buckets) {
      final m = months[b.month];
      if (m == null || m.isEmpty) continue;
      out.add((n, b.month));
      n += m.length;
    }
    return out;
  }();

  /// The month that holds flat[i], or null when out of range.
  String? monthOfIndex(int i) {
    if (i < 0 || i >= flat.length) return null;
    var lo = 0, hi = _monthStarts.length - 1, ans = 0;
    while (lo <= hi) {
      final mid = (lo + hi) >> 1;
      if (_monthStarts[mid].$1 <= i) {
        ans = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return _monthStarts[ans].$2;
  }

  TimelineData copyWith({List<TimelineBucket>? buckets, Map<String, List<TimelineAsset>>? months, Set<String>? failed}) =>
      TimelineData(buckets: buckets ?? this.buckets, months: months ?? this.months, version: version + 1, failed: failed ?? this.failed);
}

class TimelineController extends AsyncNotifier<TimelineData> {
  TimelineController(this.query);
  final TimelineQuery query;
  final _inflight = <String>{};

  /// [TimelineQuery.who], except on the Photos tab, where the Me / partner tab decides.
  late String _who = query.who;
  DuoStatusDuoPartner? _partner;

  /// Bumped on every build, so a month that was loading for the other Photos tab is dropped.
  int _gen = 0;

  @override
  Future<TimelineData> build() async {
    final api = ref.watch(apiProvider);
    final gen = ++_gen;
    _inflight.clear();
    if (query == timelineMain) {
      // Both watched before the first await, so a tab switch or a new Duo rebuilds this.
      final tab = ref.watch(photosWhoProvider);
      final partner = ref.watch(duoPartnerProvider.future);
      _partner = await partner;
      _who = _partner == null ? 'all' : tab;
    }
    final buckets = await api.getTimelineBuckets(view: query.view, albumId: query.albumId, who: _who);
    final data = TimelineData(buckets: buckets, months: const {}, version: 0);
    // Fetch the newest two months right away so the first screen paints with
    // real tiles. An event-queue task (not a microtask) so it runs after
    // Riverpod has stored this result in `state`; loadMonth needs it.
    Future(() {
      if (!ref.mounted || gen != _gen) return;
      for (final b in buckets.take(2)) {
        loadMonth(b.month);
      }
    });
    return data;
  }

  /// Loads one month (idempotent; concurrent calls share the request).
  Future<void> loadMonth(String month) async {
    // The notifier is disposed on sign-out, a 401 or a server change; `state`
    // throws after that, so every read below is guarded.
    if (!ref.mounted) return;
    final cur = state.value;
    if (cur == null || cur.months.containsKey(month) || _inflight.contains(month)) return;
    _inflight.add(month);
    final gen = _gen;
    try {
      final api = ref.read(apiProvider);
      final assets = await api.getTimelineBucket(view: query.view, albumId: query.albumId, who: _who, month: month);
      if (!ref.mounted || gen != _gen) return;
      final now = state.value;
      if (now == null) return;
      state = AsyncData(now.copyWith(months: {...now.months, month: assets}, failed: {...now.failed}..remove(month)));
    } catch (e) {
      if (!ref.mounted || gen != _gen) return;
      final now = state.value;
      if (now != null) state = AsyncData(now.copyWith(failed: {...now.failed, month}));
      if (kDebugMode) debugPrint('timeline: month $month failed: ${ApiError.from(e)}');
    } finally {
      if (gen == _gen) _inflight.remove(month);
    }
  }

  /// Pull to refresh: re-read the month list and drop loaded months so the
  /// visible ones reload.
  Future<void> refresh() async {
    final api = ref.read(apiProvider);
    if (query == timelineMain && await _duoChanged(api)) {
      // A Duo started or ended since: rebuild with the right tabs.
      ref.invalidate(duoPartnerProvider);
      return;
    }
    final buckets = await api.getTimelineBuckets(view: query.view, albumId: query.albumId, who: _who);
    final now = state.value;
    state = AsyncData(TimelineData(buckets: buckets, months: const {}, version: (now?.version ?? 0) + 1));
  }

  Future<bool> _duoChanged(PhotoxApi api) async {
    try {
      final d = (await api.getDuo()).duo;
      final id = d != null && d.status == 'active' ? d.partner.id : null;
      return id != _partner?.id;
    } catch (_) {
      return false;
    }
  }

  /// Local update after a bulk action so the grid reacts instantly.
  void removeAssets(Set<String> ids) {
    final now = state.value;
    if (now == null || ids.isEmpty) return;
    final months = <String, List<TimelineAsset>>{};
    final counts = <String, int>{};
    now.months.forEach((m, list) {
      if (!list.any((a) => ids.contains(a.id))) {
        months[m] = list; // Untouched: keep identity so its layout is reused.
        return;
      }
      final kept = list.where((a) => !ids.contains(a.id)).toList();
      months[m] = kept;
      counts[m] = list.length - kept.length;
    });
    final buckets = [
      for (final b in now.buckets)
        if (counts[b.month] == null) b else if (b.count - counts[b.month]! > 0) b.copyWith(count: b.count - counts[b.month]!),
    ];
    // An emptied month leaves the bucket list, so its loaded list must go too.
    final live = {for (final b in buckets) b.month};
    months.removeWhere((m, _) => !live.contains(m));
    state = AsyncData(now.copyWith(buckets: buckets, months: months));
  }

  void setFavorite(Set<String> ids, bool value) {
    final now = state.value;
    if (now == null) return;
    state = AsyncData(
      now.copyWith(
        months: {
          for (final e in now.months.entries)
            e.key: e.value.any((a) => ids.contains(a.id)) ? [for (final a in e.value) ids.contains(a.id) ? a.copyWith(isFavorite: value) : a] : e.value,
        },
      ),
    );
  }

  /// Runs a bulk action on the server, then mirrors it locally.
  Future<int> bulk(Set<String> ids, String action) async {
    final api = ref.read(apiProvider);
    final res = await api.postAssetsBulk(
      body: BulkAssetRequest(ids: ids.toList(), action: action),
    );
    switch (action) {
      case 'favorite':
        setFavorite(ids, true);
      case 'unfavorite':
        setFavorite(ids, false);
        if (query.view == 'favorites') removeAssets(ids);
      case 'archive':
      case 'trash':
      case 'lock':
      case 'delete':
        removeAssets(ids);
      case 'unarchive':
      case 'restore':
      case 'unlock':
        if (query.view != 'timeline') removeAssets(ids);
        // Restored items reappear in the main timeline after a refresh.
        unawaited(ref.read(timelineProvider(timelineMain).notifier).refresh().catchError((_) {}));
    }
    return res.affected.toInt();
  }
}

final timelineProvider = AsyncNotifierProvider.family<TimelineController, TimelineData, TimelineQuery>(TimelineController.new);
