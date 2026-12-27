import 'dart:ui' show Offset, Rect;

import 'package:flutter_test/flutter_test.dart';
import 'package:photox/api/models.g.dart';
import 'package:photox/features/map/cluster.dart';
import 'package:photox/features/map/map_screen.dart';
import 'package:photox/features/search/search_filter.dart';
import 'package:photox/widgets/asset_grid.dart';

TimelineAsset asset(String id) => TimelineAsset(
  id: id,
  type: 'image',
  status: 'ready',
  width: 4000,
  height: 3000,
  takenAt: '2026-01-01T12:00:00',
  durationMs: null,
  isFavorite: false,
  thumbhash: null,
  deletedAt: null,
);

MapMarkersItem marker(String id, double lat, double lon, {String takenAt = '2026-01-01T12:00:00'}) =>
    MapMarkersItem(id: id, lat: lat, lon: lon, takenAt: takenAt, type: 'image');

MapConfig config({String tileUrl = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', String provider = 'osm'}) =>
    MapConfig(enabled: true, provider: provider, tileUrl: tileUrl, attribution: '', google: null);

/// Pretends 1 degree is 10 px, so marker coordinates map to screen pixels.
Offset Function(MapMarkersItem) projector({double scale = 10}) =>
    (m) => Offset(m.lon * scale, -m.lat * scale);

void main() {
  group('SearchFilter', () {
    test('text only', () {
      const f = SearchFilter(q: '  beach  ');
      expect(f.text, 'beach');
      expect(f.isEmpty, isFalse);
      expect(f.hasFacet, isFalse);
      expect(f.toQuery(), {'q': 'beach'});
    });

    test('blank text is an empty filter', () {
      expect(const SearchFilter(q: '   ').isEmpty, isTrue);
      expect(const SearchFilter().toQuery(), isEmpty);
    });

    test('facets become query parameters, off booleans are left out', () {
      const f = SearchFilter(q: 'dog', city: 'Paris', type: 'video', favorite: true, facetLabel: 'Videos');
      expect(f.toQuery(), {'q': 'dog', 'city': 'Paris', 'type': 'video', 'favorite': 'true'});
      expect(const SearchFilter(camera: 'X-T5').toQuery(), {'camera': 'X-T5'});
      expect(const SearchFilter(hasLocation: true).toQuery(), {'hasLocation': 'true'});
    });

    test('a year becomes an inclusive date range', () {
      final f = SearchFilter.year('2024');
      expect(f.toQuery(), {'dateFrom': '2024-01-01', 'dateTo': '2024-12-31'});
      expect(f.facetLabel, '2024');
      expect(f.hasFacet, isTrue);
    });

    test('the key is stable, order independent, and identifies the query', () {
      const a = SearchFilter(q: 'dog', city: 'Paris');
      const b = SearchFilter(city: 'Paris', q: 'dog');
      expect(a.key, b.key);
      expect(a, b);
      expect(a.key, isNot(const SearchFilter(q: 'dog').key));
      expect(const SearchFilter().key, '');
    });

    test('withText keeps the facet, withoutFacet keeps the text', () {
      const f = SearchFilter(q: 'dog', city: 'Paris', facetLabel: 'Paris');
      expect(f.withText('cat').city, 'Paris');
      expect(f.withText('cat').text, 'cat');
      expect(f.withoutFacet.hasFacet, isFalse);
      expect(f.withoutFacet.text, 'dog');
    });
  });

  group('mergePage', () {
    test('appends and keeps the list identical when nothing is new', () {
      final first = [asset('a'), asset('b')];
      expect(mergePage(first, []), same(first));
      expect(mergePage(first, [asset('a')]), same(first));
      final merged = mergePage(first, [asset('b'), asset('c')]);
      expect(merged.map((a) => a.id), ['a', 'b', 'c']);
    });
  });

  group('clusterMarkers', () {
    test('markers in one cell become one cluster, far ones stay apart', () {
      final clusters = clusterMarkers([marker('a', 0, 0), marker('b', 0, 1), marker('c', 0, 50)], project: projector(), cell: 64);
      expect(clusters.length, 2);
      expect(clusters.map((c) => c.count), containsAll([2, 1]));
      final big = clusters.firstWhere((c) => c.count == 2);
      expect(big.lon, closeTo(0.5, 1e-9));
      expect(big.single, isFalse);
    });

    test('the newest member is the one shown, and the list is newest first', () {
      final clusters = clusterMarkers([
        marker('old', 0, 0, takenAt: '2020-01-01T00:00:00'),
        marker('new', 0, 0.1, takenAt: '2026-06-01T00:00:00'),
      ], project: projector());
      expect(clusters.single.newest.id, 'new');
      expect(clusters.single.items.map((m) => m.id), ['new', 'old']);
    });

    test('spread tells whether zooming in can split the cluster', () {
      final same = clusterMarkers([marker('a', 0, 0), marker('b', 0, 0)], project: projector());
      expect(same.single.spread, isFalse);
      final apart = clusterMarkers([marker('a', 0, 0), marker('b', 0, 1)], project: projector());
      expect(apart.single.spread, isTrue);
    });

    test('off-screen markers are dropped outside the padded viewport', () {
      final markers = [marker('on', 0, 0), marker('off', 0, 100)];
      final inView = clusterMarkers(markers, project: projector(), viewport: const Rect.fromLTWH(-50, -50, 100, 100), pad: 0);
      expect(inView.single.items.single.id, 'on');
      // 1000 px away is inside a 2000 px pad.
      final padded = clusterMarkers(markers, project: projector(), viewport: const Rect.fromLTWH(-50, -50, 100, 100), pad: 2000);
      expect(padded.length, 2);
    });

    test('a smaller cell splits what a bigger one merges', () {
      final markers = [marker('a', 0, 0), marker('b', 0, 3)];
      expect(clusterMarkers(markers, project: projector(), cell: 64).length, 1);
      expect(clusterMarkers(markers, project: projector(), cell: 16).length, 2);
    });
  });

  group('cluster assets', () {
    test('a cluster only ever shows its own photos', () {
      const state = (
        key: 'a1:3',
        items: [
          TimelineAsset(
            id: 'a1',
            type: 'image',
            status: 'ready',
            width: null,
            height: null,
            takenAt: '2026-01-01T12:00:00',
            durationMs: null,
            isFavorite: false,
            thumbhash: null,
            deletedAt: null,
          ),
        ],
      );
      expect(clusterItemsFor(state, 'a1:3'), state.items);
      // The sheet opened before left its photos behind: not these.
      expect(clusterItemsFor(state, 'b7:2'), isNull);
      expect(clusterItemsFor(null, 'a1:3'), isNull);
    });
  });

  group('map config', () {
    test('an XYZ template is used as is, anything else falls back to OSM', () {
      expect(tileUrlFor(config(tileUrl: 'https://tiles.example/{z}/{x}/{y}.png')), 'https://tiles.example/{z}/{x}/{y}.png');
      expect(tileUrlFor(config(tileUrl: '', provider: 'google')), osmTileUrl);
      expect(tileUrlFor(config(tileUrl: 'not a url')), osmTileUrl);
    });

    test('attribution HTML becomes plain text', () {
      expect(plainAttribution('&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'), '(c) OpenStreetMap contributors');
      expect(plainAttribution(''), '');
    });
  });

  group('assetGridColumns', () {
    test('three on phones, more as the window grows', () {
      expect(assetGridColumns(390), 3);
      expect(assetGridColumns(700), 4);
      expect(assetGridColumns(900), 5);
      expect(assetGridColumns(1600), 7);
    });
  });
}
