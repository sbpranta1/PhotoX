import 'dart:math' as math;
import 'dart:typed_data';

import 'edits_model.dart';

/// Dart port of server/src/media/editmath.ts, step for step, so the phone preview
/// equals what the server saves. test/editor_test.dart checks both against the same
/// shared/edit-vectors.json the server unit tests use.
///
/// Everything works on 8-bit sRGB: one 256-entry tone LUT and one 3x3 colour matrix
/// per edit, a single pass over the pixels, then the effects that need neighbours.

class FilterPreset {
  const FilterPreset(this.id, this.label, this.group, {this.values = const {}, this.matrix});
  final String id;
  final String label;
  final String group;
  final Map<String, double> values;
  final List<double>? matrix;
}

const _lumaR = 0.2126, _lumaG = 0.7152, _lumaB = 0.0722;

const _mono = <double>[_lumaR, _lumaG, _lumaB, _lumaR, _lumaG, _lumaB, _lumaR, _lumaG, _lumaB];
const _sepia = <double>[0.393, 0.769, 0.189, 0.349, 0.686, 0.168, 0.272, 0.534, 0.131];
const _oldWarm = <double>[1.08, 0.02, 0, 0, 1.0, 0, 0, 0, 0.88];
const _oldCool = <double>[0.9, 0, 0, 0, 1.0, 0.02, 0, 0.02, 1.1];
const _silver = <double>[_lumaR * 0.96, _lumaG * 0.96, _lumaB * 0.96, _lumaR * 0.99, _lumaG * 0.99, _lumaB * 0.99, _lumaR * 1.09, _lumaG * 1.09, _lumaB * 1.09];

/// Must stay in the same order and carry the same numbers as FILTER_PRESETS in editmath.ts.
const filterPresets = <FilterPreset>[
  FilterPreset('none', 'Original', 'basic'),
  FilterPreset('vivid', 'Vivid', 'vivid', values: {'saturation': 35, 'contrast': 12}),
  FilterPreset('warm', 'Warm', 'basic', matrix: _oldWarm),
  FilterPreset('cool', 'Cool', 'basic', matrix: _oldCool),
  FilterPreset('mono', 'Mono', 'mono', matrix: _mono),
  FilterPreset('sepia', 'Sepia', 'mono', matrix: _sepia),
  FilterPreset('fade', 'Fade', 'basic', values: {'saturation': -20, 'contrast': -19, 'brightness': 10, 'blackPoint': 14}),
  FilterPreset('vivid-warm', 'Vivid warm', 'vivid', values: {'saturation': 35, 'contrast': 12, 'warmth': 26}),
  FilterPreset('vivid-cool', 'Vivid cool', 'vivid', values: {'saturation': 35, 'contrast': 12, 'warmth': -26}),
  FilterPreset('dramatic', 'Dramatic', 'dramatic', values: {'contrast': 30, 'blackPoint': 18, 'highlights': -14, 'saturation': -8}),
  FilterPreset('dramatic-warm', 'Dramatic warm', 'dramatic', values: {'contrast': 30, 'blackPoint': 18, 'highlights': -14, 'saturation': -8, 'warmth': 24}),
  FilterPreset('dramatic-cool', 'Dramatic cool', 'dramatic', values: {'contrast': 30, 'blackPoint': 18, 'highlights': -14, 'saturation': -8, 'warmth': -24}),
  FilterPreset('silvertone', 'Silvertone', 'mono', values: {'contrast': 14, 'shadows': 10}, matrix: _silver),
  FilterPreset('noir', 'Noir', 'mono', values: {'contrast': 42, 'blackPoint': 26, 'highlights': 8}, matrix: _mono),
  FilterPreset('driftwood', 'Driftwood', 'look', values: {'saturation': -14, 'warmth': 16, 'shadows': 14, 'blackPoint': 10, 'contrast': 6}),
  FilterPreset('harbor', 'Harbor', 'look', values: {'warmth': -20, 'tint': -8, 'contrast': 16, 'shadows': 8}),
  FilterPreset('marigold', 'Marigold', 'look', values: {'warmth': 30, 'saturation': 16, 'brilliance': 14, 'highlights': 6}),
  FilterPreset('rosewater', 'Rosewater', 'look', values: {'tint': 18, 'warmth': 10, 'saturation': -8, 'shadows': 16, 'contrast': -6}),
  FilterPreset('cinder', 'Cinder', 'look', values: {'saturation': -34, 'contrast': 22, 'blackPoint': 14, 'warmth': -8}),
  FilterPreset('juniper', 'Juniper', 'look', values: {'tint': -18, 'saturation': 10, 'contrast': 10, 'shadows': 6}),
  FilterPreset('tide', 'Tide', 'look', values: {'warmth': -14, 'brilliance': 18, 'saturation': 8, 'blackPoint': -8}),
  FilterPreset('copper', 'Copper', 'look', values: {'warmth': 22, 'tint': 8, 'saturation': -18, 'contrast': 18, 'blackPoint': 12}),
];

FilterPreset presetFor(String id) => filterPresets.firstWhere((p) => p.id == id, orElse: () => filterPresets.first);

double _clamp(double v, double lo, double hi) => v < lo ? lo : (v > hi ? hi : v);
double _clamp01(double v) => v < 0 ? 0 : (v > 1 ? 1 : v);

/// Clamp first, then round, so Dart and JS agree on negatives and .5 cases.
int _byte(double v) => _clamp(v, 0, 255).round();

/// The user's sliders plus the chosen look, scaled by its strength.
class _Effective {
  _Effective(EditValues e) {
    final p = presetFor(e.filter);
    final k = _clamp(e.filterStrength.toDouble(), 0, 100) / 100;
    double v(String key, int own) => own + (k > 0 ? (p.values[key] ?? 0) * k : 0);
    exposure = v('exposure', e.exposure);
    brilliance = v('brilliance', e.brilliance);
    highlights = v('highlights', e.highlights);
    shadows = v('shadows', e.shadows);
    contrast = v('contrast', e.contrast);
    brightness = v('brightness', e.brightness);
    blackPoint = v('blackPoint', e.blackPoint);
    saturation = v('saturation', e.saturation);
    vibrance = v('vibrance', e.vibrance);
    warmth = v('warmth', e.warmth);
    tint = v('tint', e.tint);
    sharpness = v('sharpness', e.sharpness);
    definition = v('definition', e.definition);
    vignette = v('vignette', e.vignette);
  }

  late final double exposure, brilliance, highlights, shadows, contrast, brightness, blackPoint;
  late final double saturation, vibrance, warmth, tint, sharpness, definition, vignette;
}

double _srgbToLinear(double x) => x <= 0.04045 ? x / 12.92 : math.pow((x + 0.055) / 1.055, 2.4).toDouble();
double _linearToSrgb(double x) => x <= 0.0031308 ? x * 12.92 : 1.055 * math.pow(x, 1 / 2.4).toDouble() - 0.055;

/// Mid grey, the pivot the contrast slider turns around (128/255, as v0.6 used).
const _pivot = 128 / 255;

Uint8List _buildToneLut(_Effective v) {
  final stops = v.exposure / 100;
  final bright = 1 + v.brightness / 250;
  final k = 1 + v.contrast / 125;
  final bp = (v.blackPoint / 100) * 0.25;
  final sh = v.shadows / 100;
  final hi = v.highlights / 100;
  final bl = v.brilliance / 100;
  final expGain = stops == 0 ? 1.0 : math.pow(2, stops).toDouble();
  final lut = Uint8List(256);
  for (var i = 0; i < 256; i++) {
    var x = i / 255;
    if (expGain != 1) x = _linearToSrgb(_clamp01(_srgbToLinear(x) * expGain));
    if (bright != 1) x = x * bright;
    x = _clamp01(x);
    if (bl != 0) {
      final d = 1 - x;
      x = _clamp01(x + bl * (0.35 * d * d - 0.25 * x * x));
    }
    if (sh != 0) {
      final d = 1 - x;
      x = _clamp01(x + sh * 0.35 * d * d);
    }
    if (hi != 0) x = _clamp01(x + hi * 0.35 * x * x);
    if (bp != 0) x = _clamp01(bp >= 1 ? 0 : (x - bp) / (1 - bp));
    if (k != 1) x = _clamp01(k * (x - _pivot) + _pivot);
    lut[i] = _byte(x * 255);
  }
  return lut;
}

const identityMatrix = <double>[1, 0, 0, 0, 1, 0, 0, 0, 1];

List<double> multiplyMatrix(List<double> a, List<double> b) {
  final o = List<double>.filled(9, 0);
  for (var r = 0; r < 3; r++) {
    for (var c = 0; c < 3; c++) {
      o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
    }
  }
  return o;
}

List<double> _mixMatrix(List<double> m, double k) => [for (var i = 0; i < 9; i++) identityMatrix[i] * (1 - k) + m[i] * k];

/// Luma-preserving saturation.
List<double> saturationMatrix(double s) {
  final r = _lumaR * (1 - s), g = _lumaG * (1 - s), b = _lumaB * (1 - s);
  return [r + s, g, b, r, g + s, b, r, g, b + s];
}

/// Temperature: red up / blue down for positive, with a touch of green to hold luma.
List<double> warmthMatrix(double w) => [1 + 0.18 * w, 0, 0, 0, 1 + 0.02 * w, 0, 0, 0, 1 - 0.18 * w];

/// Green (negative) to magenta (positive).
List<double> tintMatrix(double t) => [1 + 0.06 * t, 0, 0, 0, 1 - 0.12 * t, 0, 0, 0, 1 + 0.06 * t];

List<double> _buildColorMatrix(_Effective v, String filter, int filterStrength) {
  final p = presetFor(filter);
  final k = _clamp(filterStrength.toDouble(), 0, 100) / 100;
  var m = p.matrix != null && k > 0 ? _mixMatrix(p.matrix!, k) : identityMatrix;
  final w = v.warmth / 100, t = v.tint / 100, s = 1 + v.saturation / 100;
  if (w != 0) m = multiplyMatrix(warmthMatrix(w), m);
  if (t != 0) m = multiplyMatrix(tintMatrix(t), m);
  if (s != 1) m = multiplyMatrix(saturationMatrix(s), m);
  return m;
}

bool _isIdentityMatrix(List<double> m) {
  for (var i = 0; i < 9; i++) {
    if (m[i] != identityMatrix[i]) return false;
  }
  return true;
}

bool _isIdentityLut(Uint8List l) {
  for (var i = 0; i < 256; i++) {
    if (l[i] != i) return false;
  }
  return true;
}

/// Everything precomputed once per edit.
class EditPipeline {
  EditPipeline(EditValues edits) {
    final v = _Effective(edits);
    lut = _buildToneLut(v);
    matrix = _buildColorMatrix(v, edits.filter, edits.filterStrength);
    vibrance = v.vibrance / 100;
    sharpness = v.sharpness / 100;
    definition = v.definition / 100;
    vignette = v.vignette / 100;
    perPixel = !_isIdentityLut(lut) || !_isIdentityMatrix(matrix) || vibrance != 0;
  }

  late final Uint8List lut;
  late final List<double> matrix;
  late final double vibrance, sharpness, definition, vignette;
  late final bool perPixel;

  bool get isNeutral => !perPixel && sharpness == 0 && definition == 0 && vignette == 0;
}

/// True when the colour maths would not change a single pixel.
bool isNeutralColor(EditValues e) => EditPipeline(e).isNeutral;

/// True when nothing at all would change, so saving means reverting to the original.
bool isIdentityEdits(EditValues e) => !e.hasGeometry && isNeutralColor(e);

/// Skin protection for vibrance: warm colours in roughly skin proportions only get
/// part of the boost, so faces do not go orange.
double _skinGuard(double r, double g, double b) {
  if (!(r > g && g > b)) return 1;
  final span = r - b;
  if (span < 8) return 1;
  final h = (g - b) / span;
  return h > 0.2 && h < 0.8 ? 0.45 : 1;
}

/// Tone LUT, colour matrix and vibrance, in place. One pass, no allocation.
void applyColorPass(Uint8List data, int channels, EditPipeline p) {
  if (!p.perPixel) return;
  final lut = p.lut, m = p.matrix, vib = p.vibrance;
  final flat = !_isIdentityMatrix(m);
  for (var i = 0; i < data.length; i += channels) {
    var r = lut[data[i]].toDouble(), g = lut[data[i + 1]].toDouble(), b = lut[data[i + 2]].toDouble();
    if (flat) {
      final nr = m[0] * r + m[1] * g + m[2] * b;
      final ng = m[3] * r + m[4] * g + m[5] * b;
      final nb = m[6] * r + m[7] * g + m[8] * b;
      r = _clamp(nr, 0, 255);
      g = _clamp(ng, 0, 255);
      b = _clamp(nb, 0, 255);
    }
    if (vib != 0) {
      final mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
      final mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
      final sat = mx <= 0 ? 0.0 : (mx - mn) / mx;
      final d = 1 - sat;
      final gain = vib * d * d * _skinGuard(r, g, b);
      if (gain != 0) {
        final l = _lumaR * r + _lumaG * g + _lumaB * b;
        r = l + (r - l) * (1 + gain);
        g = l + (g - l) * (1 + gain);
        b = l + (b - l) * (1 + gain);
      }
    }
    data[i] = _byte(r);
    data[i + 1] = _byte(g);
    data[i + 2] = _byte(b);
  }
}

/// Rec.709 luma plane, the input to the sharpness and definition masks.
Uint8List _lumaPlane(Uint8List data, int width, int height, int channels) {
  final out = Uint8List(width * height);
  var i = 0;
  for (var j = 0; j < out.length; j++, i += channels) {
    out[j] = _byte(_lumaR * data[i] + _lumaG * data[i + 1] + _lumaB * data[i + 2]);
  }
  return out;
}

int _clampInt(int v, int lo, int hi) => v < lo ? lo : (v > hi ? hi : v);

/// Separable box blur of a single plane; radius in pixels, edges clamped.
Uint8List _boxBlur(Uint8List src, int width, int height, int radius) {
  if (radius < 1) return Uint8List.fromList(src);
  final tmp = Uint8List(width * height), out = Uint8List(width * height);
  final n = radius * 2 + 1;
  for (var y = 0; y < height; y++) {
    final row = y * width;
    var sum = 0;
    for (var k = -radius; k <= radius; k++) {
      sum += src[row + _clampInt(k, 0, width - 1)];
    }
    for (var x = 0; x < width; x++) {
      tmp[row + x] = _byte(sum / n);
      sum += src[row + _clampInt(x + radius + 1, 0, width - 1)] - src[row + _clampInt(x - radius, 0, width - 1)];
    }
  }
  for (var x = 0; x < width; x++) {
    var sum = 0;
    for (var k = -radius; k <= radius; k++) {
      sum += tmp[_clampInt(k, 0, height - 1) * width + x];
    }
    for (var y = 0; y < height; y++) {
      out[y * width + x] = _byte(sum / n);
      sum += tmp[_clampInt(y + radius + 1, 0, height - 1) * width + x] - tmp[_clampInt(y - radius, 0, height - 1) * width + x];
    }
  }
  return out;
}

/// Unsharp mask on luma: the high-frequency part is added back to every channel, so
/// sharpening never shifts hue.
void applySharpness(Uint8List data, int width, int height, int channels, double amount) {
  if (amount == 0 || width < 3 || height < 3) return;
  final luma = _lumaPlane(data, width, height, channels);
  final blur = _boxBlur(luma, width, height, 1);
  final a = amount * 1.5;
  var i = 0;
  for (var j = 0; j < luma.length; j++, i += channels) {
    final edge = (luma[j] - blur[j]) * a;
    if (edge == 0) continue;
    data[i] = _byte(data[i] + edge);
    data[i + 1] = _byte(data[i + 1] + edge);
    data[i + 2] = _byte(data[i + 2] + edge);
  }
}

/// Definition (clarity): the same idea at a coarse radius, weighted towards the
/// midtones so skies and blacks stay clean.
void applyDefinition(Uint8List data, int width, int height, int channels, double amount, [Frame? frame]) {
  if (amount == 0 || width < 3 || height < 3) return;
  final f = frame ?? Frame(0, 0, width.toDouble(), height.toDouble());
  // The radius follows the picture the viewer ends up with, so a preview of a cropped
  // photo gets the same clarity as the saved render rather than a coarser one.
  final radius = math.max(2, (math.min(f.w, f.h) / 150).round());
  final luma = _lumaPlane(data, width, height, channels);
  final blur = _boxBlur(luma, width, height, radius);
  final a = amount * 0.6;
  var i = 0;
  for (var j = 0; j < luma.length; j++, i += channels) {
    final t = luma[j] / 255;
    final mask = 4 * t * (1 - t);
    final edge = (luma[j] - blur[j]) * a * mask;
    if (edge == 0) continue;
    data[i] = _byte(data[i] + edge);
    data[i + 1] = _byte(data[i + 1] + edge);
    data[i + 2] = _byte(data[i + 2] + edge);
  }
}

/// Radial darkening (positive) or lightening (negative) from 55% of the way out, centred
/// on [frame] (the part of the buffer that will actually be seen) rather than on the
/// buffer, so a preview that crops with a transform still puts the vignette where the
/// saved render will put it.
void applyVignette(Uint8List data, int width, int height, int channels, double amount, [Frame? frame]) {
  if (amount == 0 || width < 2 || height < 2) return;
  final f = frame ?? Frame(0, 0, width.toDouble(), height.toDouble());
  final cx = f.x + (f.w - 1) / 2, cy = f.y + (f.h - 1) / 2;
  final hx = math.max(1.0, (f.w - 1) / 2), hy = math.max(1.0, (f.h - 1) / 2);
  final norm = 1 / (hx * hx + hy * hy);
  const start = 0.55;
  for (var y = 0; y < height; y++) {
    final dy = y - cy;
    for (var x = 0; x < width; x++) {
      final dx = x - cx;
      final r = math.sqrt((dx * dx + dy * dy) * norm);
      if (r <= start) continue;
      final t = (r - start) / (1 - start);
      final f = t * t * (3 - 2 * t);
      final gain = 1 - amount * 0.9 * f;
      final i = (y * width + x) * channels;
      data[i] = _byte(data[i] * gain);
      data[i + 1] = _byte(data[i + 1] * gain);
      data[i + 2] = _byte(data[i + 2] * gain);
    }
  }
}

/// The whole colour pipeline over an interleaved 8-bit buffer, in place.
void processPixels(Uint8List data, int width, int height, int channels, EditValues edits, [Frame? frame]) {
  final p = EditPipeline(edits);
  applyColorPass(data, channels, p);
  // Sharpness works at a one-pixel radius, so it does not care where the crop is.
  applySharpness(data, width, height, channels, p.sharpness);
  applyDefinition(data, width, height, channels, p.definition, frame);
  applyVignette(data, width, height, channels, p.vignette, frame);
}

/// The part of a buffer that will actually be seen, in buffer pixels.
class Frame {
  const Frame(this.x, this.y, this.w, this.h);
  final double x, y, w, h;

  @override
  bool operator ==(Object other) => other is Frame && other.x == x && other.y == y && other.w == w && other.h == h;

  @override
  int get hashCode => Object.hash(x, y, w, h);

  @override
  String toString() => 'Frame($x, $y, $w, $h)';
}

/// The same clamp the server renders with, so a crop that runs off the edge is measured
/// at the size it will actually come out at.
CropRect clampCrop(CropRect c) {
  final x = c.x.clamp(0.0, 0.99), y = c.y.clamp(0.0, 0.99);
  return CropRect(x: x, y: y, w: c.w.clamp(0.01, 1 - x), h: c.h.clamp(0.01, 1 - y));
}

CropRect _turnCrop(CropRect c) => CropRect(x: 1 - c.y - c.h, y: c.x, w: c.h, h: c.w);

/// Where the finished picture sits inside the untouched source bitmap.
///
/// The server crops before it runs the pixel maths, so the vignette is centred on the crop.
/// A preview that renders the colour maths over the whole bitmap and crops with a transform
/// has to say so: this maps the crop back through straighten, the mirrors and the quarter
/// turn into source pixels, and the result goes to [processPixels] as its frame.
Frame sourceFrame(EditValues e, int width, int height) {
  final turned = e.rotate == 90 || e.rotate == 270;
  final zoom = straightenScale(turned ? height : width, turned ? width : height, e.straighten);
  final c = e.crop == null ? const CropRect(x: 0, y: 0, w: 1, h: 1) : clampCrop(e.crop!);
  var r = CropRect(x: (1 - zoom) / 2 + c.x * zoom, y: (1 - zoom) / 2 + c.y * zoom, w: c.w * zoom, h: c.h * zoom);
  if (e.flipH) r = r.copyWith(x: 1 - r.x - r.w);
  if (e.flipV) r = r.copyWith(y: 1 - r.y - r.h);
  // Undo the quarter turn: three more turns put a clockwise one back where it started.
  for (var n = (4 - e.rotate ~/ 90) % 4; n > 0; n--) {
    r = _turnCrop(r);
  }
  return Frame(r.x * width, r.y * height, r.w * width, r.h * height);
}

/// How much a width x height picture must shrink so that, rotated by [deg], the
/// largest centred rectangle of the same shape has no empty corners.
double straightenScale(num width, num height, double deg) {
  final a = deg.abs() * math.pi / 180;
  if (a == 0) return 1;
  final cos = math.cos(a), sin = math.sin(a);
  return math.min(width / (width * cos + height * sin), height / (width * sin + height * cos));
}
