import '../../api/models.g.dart';

/// Mirror of the server's EditsSchema (server/src/media/edits.ts). Every field has a
/// neutral default, so an edits row written by an older version still loads.
class CropRect {
  const CropRect({required this.x, required this.y, required this.w, required this.h});
  final double x, y, w, h;

  factory CropRect.fromJson(Map<String, dynamic> j) =>
      CropRect(x: (j['x'] as num).toDouble(), y: (j['y'] as num).toDouble(), w: (j['w'] as num).toDouble(), h: (j['h'] as num).toDouble());

  Map<String, dynamic> toJson() => {'x': x, 'y': y, 'w': w, 'h': h};

  CropRect copyWith({double? x, double? y, double? w, double? h}) => CropRect(x: x ?? this.x, y: y ?? this.y, w: w ?? this.w, h: h ?? this.h);

  @override
  bool operator ==(Object other) => other is CropRect && other.x == x && other.y == y && other.w == w && other.h == h;

  @override
  int get hashCode => Object.hash(x, y, w, h);
}

/// The sliders the Adjust tab lists, in order. Matches ADJUST_KEYS in editmath.ts.
const adjustKeys = <String>[
  'exposure',
  'brilliance',
  'highlights',
  'shadows',
  'contrast',
  'brightness',
  'blackPoint',
  'saturation',
  'vibrance',
  'warmth',
  'tint',
  'sharpness',
  'definition',
  'vignette',
];

const adjustLabels = <String, String>{
  'exposure': 'Exposure',
  'brilliance': 'Brilliance',
  'highlights': 'Highlights',
  'shadows': 'Shadows',
  'contrast': 'Contrast',
  'brightness': 'Brightness',
  'blackPoint': 'Black point',
  'saturation': 'Saturation',
  'vibrance': 'Vibrance',
  'warmth': 'Warmth',
  'tint': 'Tint',
  'sharpness': 'Sharpness',
  'definition': 'Definition',
  'vignette': 'Vignette',
};

class EditValues {
  const EditValues({
    this.rotate = 0,
    this.straighten = 0,
    this.flipH = false,
    this.flipV = false,
    this.crop,
    this.exposure = 0,
    this.brilliance = 0,
    this.highlights = 0,
    this.shadows = 0,
    this.contrast = 0,
    this.brightness = 0,
    this.blackPoint = 0,
    this.saturation = 0,
    this.vibrance = 0,
    this.warmth = 0,
    this.tint = 0,
    this.sharpness = 0,
    this.definition = 0,
    this.vignette = 0,
    this.filter = 'none',
    this.filterStrength = 100,
  });

  final int rotate;
  final double straighten;
  final bool flipH, flipV;
  final CropRect? crop;
  final int exposure, brilliance, highlights, shadows, contrast, brightness, blackPoint;
  final int saturation, vibrance, warmth, tint;
  final int sharpness, definition, vignette;
  final String filter;
  final int filterStrength;

  static const neutral = EditValues();

  factory EditValues.fromJson(Map<String, dynamic>? j) {
    if (j == null) return neutral;
    int i(String k, [int or = 0]) => (j[k] as num?)?.round() ?? or;
    return EditValues(
      rotate: i('rotate'),
      straighten: (j['straighten'] as num?)?.toDouble() ?? 0,
      flipH: j['flipH'] as bool? ?? false,
      flipV: j['flipV'] as bool? ?? false,
      crop: j['crop'] == null ? null : CropRect.fromJson(j['crop'] as Map<String, dynamic>),
      exposure: i('exposure'),
      brilliance: i('brilliance'),
      highlights: i('highlights'),
      shadows: i('shadows'),
      contrast: i('contrast'),
      brightness: i('brightness'),
      blackPoint: i('blackPoint'),
      saturation: i('saturation'),
      vibrance: i('vibrance'),
      warmth: i('warmth'),
      tint: i('tint'),
      sharpness: i('sharpness'),
      definition: i('definition'),
      vignette: i('vignette'),
      filter: j['filter'] as String? ?? 'none',
      filterStrength: i('filterStrength', 100),
    );
  }

  Map<String, dynamic> toJson() => {
    'rotate': rotate,
    'straighten': straighten,
    'flipH': flipH,
    'flipV': flipV,
    'crop': crop?.toJson(),
    'exposure': exposure,
    'brilliance': brilliance,
    'highlights': highlights,
    'shadows': shadows,
    'contrast': contrast,
    'brightness': brightness,
    'blackPoint': blackPoint,
    'saturation': saturation,
    'vibrance': vibrance,
    'warmth': warmth,
    'tint': tint,
    'sharpness': sharpness,
    'definition': definition,
    'vignette': vignette,
    'filter': filter,
    'filterStrength': filterStrength,
  };

  /// The generated request body for PUT /api/assets/{id}/edits.
  Edits toApi() => Edits.fromJson(toJson());

  /// Read one Adjust slider by name.
  int slider(String key) => switch (key) {
    'exposure' => exposure,
    'brilliance' => brilliance,
    'highlights' => highlights,
    'shadows' => shadows,
    'contrast' => contrast,
    'brightness' => brightness,
    'blackPoint' => blackPoint,
    'saturation' => saturation,
    'vibrance' => vibrance,
    'warmth' => warmth,
    'tint' => tint,
    'sharpness' => sharpness,
    'definition' => definition,
    'vignette' => vignette,
    _ => 0,
  };

  /// Set one Adjust slider by name (the tool rail picks a tool, the one slider moves it).
  EditValues withSlider(String key, int value) => switch (key) {
    'exposure' => copyWith(exposure: value),
    'brilliance' => copyWith(brilliance: value),
    'highlights' => copyWith(highlights: value),
    'shadows' => copyWith(shadows: value),
    'contrast' => copyWith(contrast: value),
    'brightness' => copyWith(brightness: value),
    'blackPoint' => copyWith(blackPoint: value),
    'saturation' => copyWith(saturation: value),
    'vibrance' => copyWith(vibrance: value),
    'warmth' => copyWith(warmth: value),
    'tint' => copyWith(tint: value),
    'sharpness' => copyWith(sharpness: value),
    'definition' => copyWith(definition: value),
    'vignette' => copyWith(vignette: value),
    _ => this,
  };

  /// All Adjust sliders back to zero, geometry and look untouched.
  EditValues get withoutAdjustments {
    var v = this;
    for (final k in adjustKeys) {
      v = v.withSlider(k, 0);
    }
    return v;
  }

  EditValues copyWith({
    int? rotate,
    double? straighten,
    bool? flipH,
    bool? flipV,
    CropRect? crop,
    bool clearCrop = false,
    int? exposure,
    int? brilliance,
    int? highlights,
    int? shadows,
    int? contrast,
    int? brightness,
    int? blackPoint,
    int? saturation,
    int? vibrance,
    int? warmth,
    int? tint,
    int? sharpness,
    int? definition,
    int? vignette,
    String? filter,
    int? filterStrength,
  }) => EditValues(
    rotate: rotate ?? this.rotate,
    straighten: straighten ?? this.straighten,
    flipH: flipH ?? this.flipH,
    flipV: flipV ?? this.flipV,
    crop: clearCrop ? null : (crop ?? this.crop),
    exposure: exposure ?? this.exposure,
    brilliance: brilliance ?? this.brilliance,
    highlights: highlights ?? this.highlights,
    shadows: shadows ?? this.shadows,
    contrast: contrast ?? this.contrast,
    brightness: brightness ?? this.brightness,
    blackPoint: blackPoint ?? this.blackPoint,
    saturation: saturation ?? this.saturation,
    vibrance: vibrance ?? this.vibrance,
    warmth: warmth ?? this.warmth,
    tint: tint ?? this.tint,
    sharpness: sharpness ?? this.sharpness,
    definition: definition ?? this.definition,
    vignette: vignette ?? this.vignette,
    filter: filter ?? this.filter,
    filterStrength: filterStrength ?? this.filterStrength,
  );

  bool get hasGeometry => rotate != 0 || straighten != 0 || flipH || flipV || crop != null;

  @override
  bool operator ==(Object other) => other is EditValues && other.hashCode == hashCode && other.toJson().toString() == toJson().toString();

  @override
  int get hashCode => Object.hashAll([
    rotate,
    straighten,
    flipH,
    flipV,
    crop,
    exposure,
    brilliance,
    highlights,
    shadows,
    contrast,
    brightness,
    blackPoint,
    saturation,
    vibrance,
    warmth,
    tint,
    sharpness,
    definition,
    vignette,
    filter,
    filterStrength,
  ]);
}
