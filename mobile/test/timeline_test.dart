import 'package:flutter_test/flutter_test.dart';
import 'package:photox/api/models.g.dart';
import 'package:photox/core/format.dart';
import 'package:photox/features/timeline/layout.dart';
import 'package:photox/features/timeline/timeline_controller.dart';

TimelineAsset asset(String id, String takenAt, {double w = 4000, double h = 3000}) => TimelineAsset(
  id: id,
  type: 'image',
  status: 'ready',
  width: w,
  height: h,
  takenAt: takenAt,
  durationMs: null,
  isFavorite: false,
  thumbhash: null,
  deletedAt: null,
);

List<TimelineAsset> month(String prefix, int n, {int day = 10}) => [
  for (var i = 0; i < n; i++)
    asset('$prefix-$i', '$prefix-${(day - i % 3).toString().padLeft(2, '0')}T12:00:00', w: i.isEven ? 4000 : 3000, h: i.isEven ? 3000 : 4000),
];

void main() {
  group('justify', () {
    test('full rows fill the width exactly', () {
      final aspects = [1.5, 0.75, 1.0, 1.33, 2.0, 0.66, 1.5, 1.5, 1.0];
      final rows = justify(aspects, 400, 120, 2);
      expect(rows, isNotEmpty);
      for (final r in rows.take(rows.length - 1)) {
        final used = r.widths.fold(0.0, (a, b) => a + b) + 2 * (r.widths.length - 1);
        expect(used, closeTo(400, 0.01));
      }
      expect(rows.last.end, aspects.length);
      expect(rows.last.height, lessThanOrEqualTo(120));
    });

    test('a nearly full last row stretches to fill, a sparse one does not', () {
      // 3 squares at 120 on 400 wide: 364 used, fill height 132 <= 1.2 x 120.
      final near = justify([1.0, 1.0, 1.0], 400, 120, 2).last;
      expect(near.widths.fold(0.0, (a, b) => a + b) + 2 * 2, closeTo(400, 0.01));
      final sparse = justify([1.0], 400, 120, 2).last;
      expect(sparse.height, 120);
    });

    test('month keys never throw', () {
      expect(monthYear('2024'), isNotEmpty);
      expect(monthYear('2024-00'), startsWith('January'));
      expect(monthYear(''), isNotEmpty);
    });

    test('tileAspect clamps extremes', () {
      expect(tileAspect(10000, 100), 2.6);
      expect(tileAspect(100, 10000), 0.5);
      expect(tileAspect(null, 5), 1);
    });
  });

  group('TimelineLayout', () {
    final buckets = [const TimelineBucket(month: '2024-03', count: 12), const TimelineBucket(month: '2024-02', count: 30)];

    test('month cache reuses unchanged months and shifts their flat indexes', () {
      final cache = MonthLayoutCache();
      final feb = month('2024-02', 30);
      final first = TimelineLayout.build(buckets: buckets, months: {'2024-02': feb}, width: 400, zoom: zoomLevels[defaultZoom], cache: cache);
      final febRow = first.items.firstWhere((i) => i.kind == ItemKind.row);
      expect(febRow.firstGlobal, 0);

      // March loads above February: February is not re-justified (same row
      // object), but its flat indexes move down by March's 12 photos.
      final second = TimelineLayout.build(
        buckets: buckets,
        months: {'2024-03': month('2024-03', 12), '2024-02': feb},
        width: 400,
        zoom: zoomLevels[defaultZoom],
        cache: cache,
      );
      final febRow2 = second.items.firstWhere((i) => i.kind == ItemKind.row && i.month == '2024-02');
      expect(identical(febRow2.row, febRow.row), isTrue);
      expect(febRow2.firstGlobal, 12);
      for (final it in second.items.where((i) => i.kind == ItemKind.row)) {
        expect(second.flat[it.firstGlobal].id, it.assets.first.id);
      }
      expect(second.flatIndex['2024-02-0'], 12);

      // A different zoom must not reuse rows.
      final third = TimelineLayout.build(
        buckets: buckets,
        months: {'2024-03': month('2024-03', 12), '2024-02': feb},
        width: 400,
        zoom: zoomLevels[0],
        cache: cache,
      );
      expect(identical(third.items.firstWhere((i) => i.kind == ItemKind.row && i.month == '2024-02').row, febRow.row), isFalse);
      expect(cache.length, 2);
    });

    test('TimelineData maps flat indexes and ids', () {
      final d = TimelineData(buckets: buckets, months: {'2024-03': month('2024-03', 12), '2024-02': month('2024-02', 30)}, version: 0);
      expect(identical(d.flat, d.flat), isTrue);
      expect(d.flat.length, 42);
      expect(d.indexOf['2024-02-0'], 12);
      expect(d.monthOfIndex(0), '2024-03');
      expect(d.monthOfIndex(11), '2024-03');
      expect(d.monthOfIndex(12), '2024-02');
      expect(d.monthOfIndex(41), '2024-02');
      expect(d.monthOfIndex(42), isNull);
      expect(TimelineData(buckets: buckets, months: const {}, version: 0).monthOfIndex(0), isNull);
    });

    test('offsets are contiguous and flat indexes line up', () {
      final l = TimelineLayout.build(
        buckets: buckets,
        months: {'2024-03': month('2024-03', 12)},
        width: 400,
        zoom: zoomLevels[defaultZoom],
        top: 60,
        bottom: 16,
      );
      for (var i = 0; i < l.items.length - 1; i++) {
        expect(l.starts[i + 1], closeTo(l.starts[i] + l.items[i].extent, 1e-9));
      }
      expect(l.total, closeTo(l.starts.last + l.items.last.extent, 1e-9));
      expect(l.flat.length, 12);
      expect(l.items.where((i) => i.kind == ItemKind.placeholder).length, 1);
      for (final it in l.items.where((i) => i.kind == ItemKind.row)) {
        expect(l.flat[it.firstGlobal].id, it.assets.first.id);
      }
      // Tapping the left edge of the first row hits its first asset.
      final firstRow = l.items.indexWhere((i) => i.kind == ItemKind.row);
      expect(l.assetAt(1, l.starts[firstRow] + 5), l.items[firstRow].firstGlobal);
      expect(l.assetAt(1, 70), isNull); // month header
    });

    test('anchor keeps the same photo in place when a month above loads', () {
      final before = TimelineLayout.build(buckets: buckets, months: {'2024-02': month('2024-02', 30)}, width: 400, zoom: zoomLevels[defaultZoom]);
      final rowIdx = before.items.indexWhere((i) => i.kind == ItemKind.row && i.month == '2024-02');
      final y = before.starts[rowIdx + 2] + 10;
      final a = anchorAt(before, y)!;
      final after = TimelineLayout.build(
        buckets: buckets,
        months: {'2024-03': month('2024-03', 12), '2024-02': month('2024-02', 30)},
        width: 400,
        zoom: zoomLevels[defaultZoom],
      );
      final target = resolveAnchor(after, a)!;
      final hit = after.items[after.itemAt(target)];
      expect(hit.assets.first.id, before.items[rowIdx + 2].assets.first.id);
      expect(target - after.starts[after.itemAt(target)], closeTo(10, 0.01));
    });

    test('anchor survives a zoom change', () {
      final months = {'2024-03': month('2024-03', 12), '2024-02': month('2024-02', 30)};
      final big = TimelineLayout.build(buckets: buckets, months: months, width: 400, zoom: zoomLevels[3]);
      final small = TimelineLayout.build(buckets: buckets, months: months, width: 400, zoom: zoomLevels[1]);
      final i = big.items.lastIndexWhere((it) => it.kind == ItemKind.row);
      final a = anchorAt(big, big.starts[i])!;
      final t = resolveAnchor(small, a)!;
      expect(small.items[small.itemAt(t)].assets.map((x) => x.id), contains(big.items[i].assets.first.id));
    });
  });

  group('format', () {
    final now = DateTime(2026, 12, 27, 10);
    test('day titles', () {
      expect(dayTitle(DateTime(2026, 12, 27), now: now), 'Today');
      expect(dayTitle(DateTime(2026, 12, 26), now: now), 'Yesterday');
      expect(dayTitle(DateTime(2026, 3, 9), now: now), 'Mon, Mar 9');
      expect(dayTitle(DateTime(2024, 3, 9), now: now), 'Sat, Mar 9, 2024');
      expect(monthTitle('2026-03', now: now), 'March');
      expect(monthTitle('2023-11', now: now), 'November 2023');
    });
    test('durations and sizes', () {
      expect(duration(7000), '0:07');
      expect(duration(3723000), '1:02:03');
      expect(bytes(512), '512 B');
      expect(bytes(3.2 * 1024 * 1024), '3.2 MB');
    });
  });
  test('lens label drops the model and focal length', () {
    expect(lensLabel('iPhone 16 Pro back triple camera 6.765mm f/1.78', 'iPhone 16 Pro'), 'Back triple camera');
    expect(lensLabel('iPhone 16 Pro front TrueDepth camera 2.69mm f/1.9', 'iPhone 16 Pro'), 'Front TrueDepth camera');
    expect(lensLabel('EF24-70mm f/2.8L II USM', 'Canon EOS R5'), 'EF24-70mm f/2.8L II USM');
    expect(lensLabel('iPhone 16 Pro', 'iPhone 16 Pro'), isNull);
    expect(lensLabel(null, 'x'), isNull);
  });
}
