import 'dart:math' as math;

import '../../api/models.g.dart';

/// One justified row: assets [start, end) of a day, all at [height], with
/// per-tile widths that exactly fill the available width.
class JustifiedRow {
  const JustifiedRow(this.start, this.end, this.height, this.widths);
  final int start;
  final int end;
  final double height;
  final List<double> widths;
}

/// Display aspect for a tile: real ratio when known, clamped so panoramas and
/// tall screenshots do not produce absurd tiles (they are cropped to fit).
double tileAspect(double? w, double? h) {
  if (w == null || h == null || w <= 0 || h <= 0) return 1;
  return (w / h).clamp(0.5, 2.6);
}

/// Greedy justified layout (the Google Photos / Flickr approach): add tiles
/// until the row would overflow at [target] height, then shrink the row to
/// fit exactly. The last row is stretched to fill the width when that needs
/// at most [maxStretch] x target height (a nearly full row looks finished);
/// otherwise it keeps the target height and stays left aligned.
List<JustifiedRow> justify(List<double> aspects, double width, double target, double gap, {double maxStretch = 1.2}) {
  final rows = <JustifiedRow>[];
  if (aspects.isEmpty || width <= 0) return rows;
  var start = 0;
  var sum = 0.0;
  for (var i = 0; i < aspects.length; i++) {
    sum += aspects[i];
    final n = i - start + 1;
    if (sum * target + gap * (n - 1) >= width) {
      final h = (width - gap * (n - 1)) / sum;
      rows.add(JustifiedRow(start, i + 1, h, [for (var k = start; k <= i; k++) aspects[k] * h]));
      start = i + 1;
      sum = 0;
    }
  }
  if (start < aspects.length) {
    final n = aspects.length - start;
    // Few wide tiles left over: stretch a little so they do not look orphaned.
    final fill = (width - gap * (n - 1)) / sum;
    final h = fill <= target * maxStretch ? fill : target;
    rows.add(JustifiedRow(start, aspects.length, h, [for (var k = start; k < aspects.length; k++) aspects[k] * h]));
  }
  return rows;
}

/// Zoom levels for pinch / ctrl+wheel. Larger index = bigger thumbnails.
class ZoomLevel {
  const ZoomLevel(this.target, {this.days = true, this.label = ''});
  final double target;
  final bool days;
  final String label;
}

const zoomLevels = [
  ZoomLevel(64, days: false, label: 'Months'),
  ZoomLevel(104, label: 'Compact'),
  ZoomLevel(150, label: 'Comfortable'),
  ZoomLevel(240, label: 'Large'),
];
const defaultZoom = 2;

/// Scales row targets on big screens so a desktop window is not a wall of
/// tiny tiles, without making phones change.
double scaledTarget(ZoomLevel z, double width) => z.target * (width / 420).clamp(1.0, 1.7);

enum ItemKind { spacer, month, day, row, placeholder }

/// A flat list entry for the scroll view. Every entry knows its exact extent
/// up front, so the list lays out in O(1) per frame and the scrubber can jump
/// anywhere instantly.
class TimelineItem {
  const TimelineItem.spacer(this.extent) : kind = ItemKind.spacer, month = '', day = null, row = null, assets = const [], monthIndex = -1, firstGlobal = 0;
  const TimelineItem.month(this.month, this.extent, this.monthIndex) : kind = ItemKind.month, day = null, row = null, assets = const [], firstGlobal = 0;
  const TimelineItem.day(this.month, this.day, this.extent, this.monthIndex) : kind = ItemKind.day, row = null, assets = const [], firstGlobal = 0;
  const TimelineItem.row(this.month, this.row, this.assets, this.extent, this.monthIndex, this.firstGlobal) : kind = ItemKind.row, day = null;
  const TimelineItem.placeholder(this.month, this.extent, this.monthIndex)
    : kind = ItemKind.placeholder,
      day = null,
      row = null,
      assets = const [],
      firstGlobal = 0;
  const TimelineItem._copy(this.kind, this.month, this.day, this.row, this.assets, this.extent, this.monthIndex, this.firstGlobal);

  /// Same item at a different month position / flat offset (cheap: shares
  /// the row and asset slice).
  TimelineItem moved(int monthIndex, int globalDelta) =>
      TimelineItem._copy(kind, month, day, row, assets, extent, monthIndex, kind == ItemKind.row ? firstGlobal + globalDelta : firstGlobal);

  final ItemKind kind;
  final String month;
  final DateTime? day;
  final JustifiedRow? row;

  /// The assets in this row (a slice of the month list).
  final List<TimelineAsset> assets;
  final double extent;
  final int monthIndex;

  /// Index of assets.first in the flat "all loaded assets" list.
  final int firstGlobal;
}

const monthHeaderExtent = 60.0;
const dayHeaderExtent = 40.0;

/// Local calendar day of an ISO timestamp.
DateTime localDay(String iso) {
  final d = DateTime.tryParse(iso)?.toLocal() ?? DateTime.fromMillisecondsSinceEpoch(0);
  return DateTime(d.year, d.month, d.day);
}

/// Lays out one loaded month: header, then per-day headers and rows.
List<TimelineItem> layoutMonth({
  required String month,
  required int monthIndex,
  required List<TimelineAsset> assets,
  required int firstGlobal,
  required double width,
  required ZoomLevel zoom,
  double gap = 2,
}) {
  final out = <TimelineItem>[TimelineItem.month(month, monthHeaderExtent, monthIndex)];
  final target = scaledTarget(zoom, width);
  void addRows(int from, int to) {
    final slice = assets.sublist(from, to);
    final rows = justify([for (final a in slice) tileAspect(a.width, a.height)], width, target, gap);
    for (final r in rows) {
      out.add(
        TimelineItem.row(
          month,
          JustifiedRow(r.start, r.end, r.height, r.widths),
          slice.sublist(r.start, r.end),
          r.height + gap,
          monthIndex,
          firstGlobal + from + r.start,
        ),
      );
    }
  }

  if (!zoom.days) {
    addRows(0, assets.length);
    return out;
  }
  var start = 0;
  while (start < assets.length) {
    final day = localDay(assets[start].takenAt);
    var end = start + 1;
    while (end < assets.length && localDay(assets[end].takenAt) == day) {
      end++;
    }
    out.add(TimelineItem.day(month, day, dayHeaderExtent, monthIndex));
    addRows(start, end);
    start = end;
  }
  return out;
}

/// Height guess for a month that is not loaded yet, from its count alone.
/// Assumes an average aspect of 1.0 and roughly one day header per 6 items.
double estimateMonth(int count, double width, ZoomLevel zoom, {double gap = 2}) {
  final target = scaledTarget(zoom, width);
  final perRow = math.max(1.0, (width + gap) / (target + gap));
  final rows = (count / perRow).ceil();
  final days = zoom.days ? math.max(1, (count / 6).ceil()) : 0;
  return monthHeaderExtent + rows * (target + gap) + days * dayHeaderExtent;
}

/// Per-month layouts from the previous build, so a month load or a favorite
/// toggle only re-justifies the month that changed. Keyed by month; an entry
/// is valid while the month's asset list is the identical object and the
/// width / zoom / gap match.
class MonthLayoutCache {
  final _m = <String, _MonthEntry>{};
  int get length => _m.length;
}

class _MonthEntry {
  _MonthEntry(this.assets, this.width, this.zoom, this.gap, this.monthIndex, this.firstGlobal, this.items);
  final List<TimelineAsset> assets;
  final double width;
  final ZoomLevel zoom;
  final double gap;
  int monthIndex;
  int firstGlobal;
  List<TimelineItem> items;
}

/// The whole scroll range as flat items with precomputed offsets. Built once
/// per (data version, width, zoom), then every frame is a binary search.
class TimelineLayout {
  TimelineLayout._({
    required this.items,
    required this.starts,
    required this.monthKeys,
    required this.monthIndex,
    required this.monthStart,
    required this.monthExtent,
    required this.monthFirstItem,
    required this.flat,
    required this.total,
  });

  factory TimelineLayout.build({
    required List<TimelineBucket> buckets,
    required Map<String, List<TimelineAsset>> months,
    required double width,
    required ZoomLevel zoom,
    double top = 0,
    double bottom = 0,
    double gap = 2,
    MonthLayoutCache? cache,
  }) {
    final items = <TimelineItem>[TimelineItem.spacer(top)];
    final starts = <double>[0];
    final keys = <String>[];
    final index = <String, int>{};
    final mStart = <double>[];
    final mExtent = <double>[];
    final mFirst = <int>[];
    final flat = <TimelineAsset>[];
    var offset = top;
    for (var i = 0; i < buckets.length; i++) {
      final b = buckets[i];
      keys.add(b.month);
      index[b.month] = i;
      mStart.add(offset);
      mFirst.add(items.length);
      final loaded = months[b.month];
      final List<TimelineItem> part;
      if (loaded == null) {
        part = [TimelineItem.placeholder(b.month, estimateMonth(b.count.toInt(), width, zoom, gap: gap), i)];
      } else {
        final hit = cache?._m[b.month];
        if (hit != null && identical(hit.assets, loaded) && hit.width == width && identical(hit.zoom, zoom) && hit.gap == gap) {
          if (hit.monthIndex != i || hit.firstGlobal != flat.length) {
            final delta = flat.length - hit.firstGlobal;
            hit.items = [for (final it in hit.items) it.moved(i, delta)];
            hit.monthIndex = i;
            hit.firstGlobal = flat.length;
          }
          part = hit.items;
        } else {
          part = layoutMonth(month: b.month, monthIndex: i, assets: loaded, firstGlobal: flat.length, width: width, zoom: zoom, gap: gap);
          cache?._m[b.month] = _MonthEntry(loaded, width, zoom, gap, i, flat.length, part);
        }
      }
      if (loaded != null) flat.addAll(loaded);
      for (final it in part) {
        starts.add(offset);
        items.add(it);
        offset += it.extent;
      }
      mExtent.add(offset - mStart[i]);
    }
    if (cache != null) cache._m.removeWhere((m, e) => !identical(months[m], e.assets));
    starts.add(offset);
    items.add(TimelineItem.spacer(bottom));
    offset += bottom;
    return TimelineLayout._(
      items: items,
      starts: starts,
      monthKeys: keys,
      monthIndex: index,
      monthStart: mStart,
      monthExtent: mExtent,
      monthFirstItem: mFirst,
      flat: flat,
      total: offset,
    );
  }

  final List<TimelineItem> items;

  /// starts[i] is the scroll offset of items[i].
  final List<double> starts;
  final List<String> monthKeys;
  final Map<String, int> monthIndex;
  final List<double> monthStart;
  final List<double> monthExtent;
  final List<int> monthFirstItem;

  /// Loaded assets in display order; TimelineItem.firstGlobal indexes this.
  final List<TimelineAsset> flat;
  final double total;

  /// Position of an asset id in [flat], built on first use.
  late final Map<String, int> flatIndex = {for (var i = 0; i < flat.length; i++) flat[i].id: i};

  static int _lastLE(List<double> xs, double y) {
    var lo = 0, hi = xs.length - 1, ans = -1;
    while (lo <= hi) {
      final mid = (lo + hi) >> 1;
      if (xs[mid] <= y) {
        ans = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return ans;
  }

  /// Item under scroll offset [y] (clamped to the list).
  int itemAt(double y) => _lastLE(starts, y).clamp(0, items.length - 1);

  /// Month under scroll offset [y], or -1 above the first month.
  int monthAt(double y) => _lastLE(monthStart, y);

  /// Index into [flat] of the tile at ([x], [y]) in list coordinates, or null
  /// when the point is over a header or gap row.
  int? assetAt(double x, double y, {double gap = 2}) {
    final it = items[itemAt(y)];
    final row = it.row;
    if (it.kind != ItemKind.row || row == null) return null;
    var left = 0.0;
    for (var k = 0; k < row.widths.length; k++) {
      left += row.widths[k] + gap;
      if (x < left) return it.firstGlobal + k;
    }
    return it.firstGlobal + row.widths.length - 1;
  }

  /// The first and last+1 item index of the day that starts at [dayItem].
  (int, int) dayRange(int dayItem) {
    var end = dayItem + 1;
    while (end < items.length && items[end].kind == ItemKind.row) {
      end++;
    }
    return (dayItem + 1, end);
  }
}

/// What the user is looking at, in layout-independent terms, so the view can
/// stay put when months load above it, the window resizes or the zoom changes.
typedef ScrollAnchor = ({String month, String? assetId, double intra, double rowExtent, double monthIntra, double monthExtent});

ScrollAnchor? anchorAt(TimelineLayout l, double y) {
  final m = l.monthAt(y);
  if (m < 0) return null;
  final i = l.itemAt(y);
  final it = l.items[i];
  return (
    month: l.monthKeys[m],
    assetId: it.kind == ItemKind.row && it.assets.isNotEmpty ? it.assets.first.id : null,
    intra: y - l.starts[i],
    rowExtent: it.extent,
    monthIntra: y - l.monthStart[m],
    monthExtent: l.monthExtent[m],
  );
}

/// Where [a] now sits in [l], or null when its month is gone.
double? resolveAnchor(TimelineLayout l, ScrollAnchor a) {
  final m = l.monthIndex[a.month];
  if (m == null) return null;
  if (a.assetId != null) {
    for (var i = l.monthFirstItem[m]; i < l.items.length && l.items[i].monthIndex == m; i++) {
      final it = l.items[i];
      if (it.kind == ItemKind.row && it.assets.any((x) => x.id == a.assetId)) {
        final scale = a.rowExtent > 0 ? it.extent / a.rowExtent : 1.0;
        return l.starts[i] + a.intra * scale;
      }
    }
  }
  final scale = a.monthExtent > 0 ? l.monthExtent[m] / a.monthExtent : 1.0;
  return l.monthStart[m] + a.monthIntra * scale;
}
