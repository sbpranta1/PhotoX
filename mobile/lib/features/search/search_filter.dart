import 'package:flutter/foundation.dart';

import '../../api/models.g.dart';

/// Everything the Search tab can ask the server for. Free text plus at most
/// one facet (a place, a year, a camera or a quick filter), which is what the
/// removable chip under the field shows.
@immutable
class SearchFilter {
  const SearchFilter({
    this.q = '',
    this.city,
    this.country,
    this.camera,
    this.type,
    this.favorite = false,
    this.hasLocation = false,
    this.dateFrom,
    this.dateTo,
    this.facetLabel,
  });

  /// A whole year, as the suggestion list offers it.
  factory SearchFilter.year(String year, {String q = ''}) => SearchFilter(q: q, dateFrom: '$year-01-01', dateTo: '$year-12-31', facetLabel: year);

  final String q;
  final String? city;
  final String? country;

  /// Exact camera model (the server matches it exactly).
  final String? camera;

  /// 'image' or 'video'.
  final String? type;
  final bool favorite;
  final bool hasLocation;

  /// Inclusive 'yyyy-MM-dd' bounds.
  final String? dateFrom;
  final String? dateTo;

  /// What the facet chip reads ('Paris, France', '2024', 'Videos').
  final String? facetLabel;

  String get text => q.trim();
  bool get hasFacet => city != null || country != null || camera != null || type != null || favorite || hasLocation || dateFrom != null || dateTo != null;
  bool get isEmpty => text.isEmpty && !hasFacet;

  /// Keeps the typed words, drops the facet (the chip's close button).
  SearchFilter get withoutFacet => SearchFilter(q: q);

  SearchFilter withText(String value) => SearchFilter(
    q: value,
    city: city,
    country: country,
    camera: camera,
    type: type,
    favorite: favorite,
    hasLocation: hasLocation,
    dateFrom: dateFrom,
    dateTo: dateTo,
    facetLabel: facetLabel,
  );

  /// Query parameters for `GET /api/search`; absent values are left out.
  /// Booleans only appear when on, so "not a favorite" is never requested.
  Map<String, String> toQuery() => {
    if (text.isNotEmpty) 'q': text,
    'city': ?city,
    'country': ?country,
    'camera': ?camera,
    'type': ?type,
    if (favorite) 'favorite': 'true',
    if (hasLocation) 'hasLocation': 'true',
    'dateFrom': ?dateFrom,
    'dateTo': ?dateTo,
  };

  /// Stable identity of this query: the viewer's hero namespace and the key
  /// that tells one result list from another.
  String get key {
    final q = toQuery();
    final keys = q.keys.toList()..sort();
    return keys.map((k) => '$k=${q[k]}').join('&');
  }

  @override
  bool operator ==(Object other) => other is SearchFilter && other.key == key;

  @override
  int get hashCode => key.hashCode;
}

/// Appends a page, skipping ids already in the list: the server pages by
/// offset, so an item added or removed meanwhile can repeat a row.
List<TimelineAsset> mergePage(List<TimelineAsset> current, List<TimelineAsset> page) {
  if (page.isEmpty) return current;
  final seen = {for (final a in current) a.id};
  final added = [
    for (final a in page)
      if (seen.add(a.id)) a,
  ];
  return added.isEmpty ? current : [...current, ...added];
}
