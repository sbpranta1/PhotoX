import 'dart:math' as math;
import 'dart:ui' show Offset, Rect;

import 'package:flutter/foundation.dart';

import '../../api/models.g.dart';

/// A group of located photos that fall into the same screen-space cell.
@immutable
class MarkerCluster {
  const MarkerCluster({required this.items, required this.lat, required this.lon, required this.newest, required this.spread});

  /// Members, newest first.
  final List<MapMarkersItem> items;

  /// Average position of the members (where the pin is drawn).
  final double lat;
  final double lon;

  /// Newest member: the photo shown on the pin.
  final MapMarkersItem newest;

  /// Members sit at different screen positions, so zooming in splits this
  /// cluster. False means they are all at (nearly) the same spot.
  final bool spread;

  int get count => items.length;
  bool get single => items.length == 1;
}

/// Screen-space grid clustering: markers within the same [cell] px square
/// become one pin. Cheap enough to redo on every camera change, and the
/// result only depends on [project], so it is easy to test.
///
/// [viewport] (plus [pad]) drops markers that are off screen.
List<MarkerCluster> clusterMarkers(
  List<MapMarkersItem> markers, {
  required Offset Function(MapMarkersItem marker) project,
  double cell = 64,
  Rect? viewport,
  double pad = 128,
}) {
  final bounds = viewport?.inflate(pad);
  final cells = <(int, int), List<(MapMarkersItem, Offset)>>{};
  for (final m in markers) {
    final p = project(m);
    if (!p.dx.isFinite || !p.dy.isFinite) continue;
    if (bounds != null && !bounds.contains(p)) continue;
    cells.putIfAbsent(((p.dx / cell).floor(), (p.dy / cell).floor()), () => []).add((m, p));
  }
  final keys = cells.keys.toList()..sort((a, b) => a.$2 == b.$2 ? a.$1.compareTo(b.$1) : a.$2.compareTo(b.$2));
  return [
    for (final k in keys)
      () {
        final members = cells[k]!;
        var lat = 0.0, lon = 0.0;
        var minX = double.infinity, maxX = -double.infinity, minY = double.infinity, maxY = -double.infinity;
        var newest = members.first.$1;
        for (final (m, p) in members) {
          lat += m.lat;
          lon += m.lon;
          minX = math.min(minX, p.dx);
          maxX = math.max(maxX, p.dx);
          minY = math.min(minY, p.dy);
          maxY = math.max(maxY, p.dy);
          if (m.takenAt.compareTo(newest.takenAt) > 0) newest = m;
        }
        final items = [for (final (m, _) in members) m]..sort((a, b) => b.takenAt.compareTo(a.takenAt));
        return MarkerCluster(items: items, lat: lat / members.length, lon: lon / members.length, newest: newest, spread: maxX - minX > 1 || maxY - minY > 1);
      }(),
  ];
}

const osmTileUrl = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';

/// The server's tile URL when it is an XYZ template (the Google provider does
/// not have to give one), else plain OpenStreetMap.
String tileUrlFor(MapConfig cfg) {
  final url = cfg.tileUrl.trim();
  final usable = url.startsWith('http') && url.contains('{z}') && url.contains('{x}') && url.contains('{y}');
  return usable ? url : osmTileUrl;
}

/// The attribution as text: the server sends a small snippet of HTML.
String plainAttribution(String html) =>
    html.replaceAll(RegExp(r'<[^>]*>'), '').replaceAll('&copy;', '(c)').replaceAll('&amp;', '&').replaceAll(RegExp(r'\s+'), ' ').trim();
