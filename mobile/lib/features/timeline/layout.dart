import 'dart:math' as math;
import 'dart:ui' show Offset, Rect;

import '../../api/models.g.dart';

/// One row of tiles: assets [start, end) of a day, all at [height], with
/// per-tile widths that exactly fill the available width.
///
/// A feature row ([big] >= 0) is two grid rows tall: the asset at index [big]
/// fills a 2x2 square on one side and the rest fill the other columns as
/// small squares, in order, row by row.
class JustifiedRow {
  const JustifiedRow(this.start, this.end, this.height, this.widths, {this.big = -1, this.bigLeft = true, this.cell = 0});
  final int start;
  final int end;
  final double height;
  final List<double> widths;
  final int big;
  final bool bigLeft;

  /// Small square size in a feature row.
  final double cell;

  bool get isFeature => big >= 0;

  /// Where each tile sits, relative to the row's top left.
  List<Rect> rects(double gap) {
    if (!isFeature) {
      final out = <Rect>[];
      var left = 0.0;
      for (final w in widths) {
        out.add(Rect.fromLTWH(left, 0, w, height));
        left += w + gap;
      }
      return out;
    }
    final n = end - start;
    final smallCols = math.max(1, (n - 1) ~/ 2);
    final bigX = bigLeft ? 0.0 : smallCols * (cell + gap);
    final smallX = bigLeft ? height + gap : 0.0;
    final out = <Rect>[];
    var s = 0;
    for (var k = 0; k < n; k++) {
      if (k == big) {
        out.add(Rect.fromLTWH(bigX, 0, height, height));
      } else {
        out.add(Rect.fromLTWH(smallX + (s % smallCols) * (cell + gap), (s ~/ smallCols) * (cell + gap), cell, cell));
        s++;
      }
    }
    return out;
  }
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
///
/// Tiles are square, [cols] across on a phone (Google Photos' grid); the
/// roomier levels also lift videos and favourites into 2x2 feature tiles.
class ZoomLevel {
  const ZoomLevel(this.cols, {this.days = true, this.label = '', this.features = false});
  final int cols;
  final bool days;
  final String label;
  final bool features;

  /// This level with the grid preferences applied: day headers and feature
  /// tiles only where the level allows them in the first place.
  ZoomLevel withPrefs({required bool days, required bool features}) =>
      ZoomLevel(cols, days: this.days && days, label: label, features: this.features && features);

  // Compared by value so a level rebuilt from preferences still hits the
  // per-month layout cache.
  @override
  bool operator ==(Object other) => other is ZoomLevel && other.cols == cols && other.days == days && other.features == features && other.label == label;

  @override
  int get hashCode => Object.hash(cols, days, features, label);
}

const zoomLevels = [
  ZoomLevel(7, days: false, label: 'Months'),
  ZoomLevel(5, label: 'Compact'),
  ZoomLevel(4, label: 'Comfortable', features: true),
  ZoomLevel(3, label: 'Large', features: true),
];
const defaultZoom = 2;

/// Columns at [width]: phones keep the level's count, bigger windows get more
/// so a tablet or desktop is not a wall of huge tiles.
int columnsFor(ZoomLevel z, double width) => math.max(2, (z.cols * (width / 420).clamp(1.0, 2.2)).round());

/// Side of one square tile at [width].
double scaledTarget(ZoomLevel z, double width, {double gap = 2}) {
  final cols = columnsFor(z, width);
  return math.max(1.0, (width - gap * (cols - 1)) / cols);
}

/// Worth a big tile: a video, or a photo someone hearted.
bool isFeatureCandidate(TimelineAsset a) => a.type == 'video' || a.isFavorite;

/// Square grid rows for one day, with an occasional 2x2 feature tile.
///
/// Deterministic, so the same photos always land in the same places. A
/// feature needs a whole block (the big tile plus two rows of small ones
/// beside it) and at least two plain rows since the last one, so big tiles
/// stay a highlight rather than the pattern. [flip] alternates their side.
List<JustifiedRow> squareRows(List<TimelineAsset> assets, int cols, double width, double gap, {bool features = false, int flip = 0}) {
  final rows = <JustifiedRow>[];
  if (assets.isEmpty || width <= 0) return rows;
  final cell = math.max(1.0, (width - gap * (cols - 1)) / cols);
  final block = 1 + 2 * (cols - 2);
  final minGap = cols * 2;
  var since = minGap;
  var i = 0;
  var side = flip;
  while (i < assets.length) {
    if (features && cols >= 3 && since >= minGap && assets.length - i >= block) {
      final window = math.min(cols, assets.length - i);
      var k = -1;
      for (var j = 0; j < window; j++) {
        if (isFeatureCandidate(assets[i + j])) {
          k = j;
          break;
        }
      }
      if (k >= 0) {
        final bigSize = cell * 2 + gap;
        rows.add(
          JustifiedRow(i, i + block, bigSize, [for (var j = 0; j < block; j++) j == k ? bigSize : cell], big: k, bigLeft: side.isEven, cell: cell),
        );
        side++;
        since = 0;
        i += block;
        continue;
      }
    }
    final end = math.min(i + cols, assets.length);
    rows.add(JustifiedRow(i, end, cell, List.filled(end - i, cell)));
    since += end - i;
    i = end;
  }
  return rows;
}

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
  final cols = columnsFor(zoom, width);
  var flip = monthIndex;
  void addRows(int from, int to) {
    final slice = assets.sublist(from, to);
    final rows = squareRows(slice, cols, width, gap, features: zoom.features, flip: flip);
    for (final r in rows) {
      if (r.isFeature) flip++;
      out.add(
        TimelineItem.row(
          month,
          r,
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
  final target = scaledTarget(zoom, width, gap: gap);
  final rows = (count / columnsFor(zoom, width)).ceil();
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
        if (hit != null && identical(hit.assets, loaded) && hit.width == width && hit.zoom == zoom && hit.gap == gap) {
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
    final i = itemAt(y);
    final it = items[i];
    final row = it.row;
    if (it.kind != ItemKind.row || row == null) return null;
    // The tile under the point, or the nearest one when it is in a gap.
    final p = Offset(x, y - starts[i]);
    final rects = row.rects(gap);
    var best = 0;
    var bestD = double.infinity;
    for (var k = 0; k < rects.length; k++) {
      final r = rects[k];
      if (r.contains(p)) return it.firstGlobal + k;
      final dx = math.max(0.0, math.max(r.left - p.dx, p.dx - r.right));
      final dy = math.max(0.0, math.max(r.top - p.dy, p.dy - r.bottom));
      final d = dx * dx + dy * dy;
      if (d < bestD) {
        bestD = d;
        best = k;
      }
    }
    return it.firstGlobal + best;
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
