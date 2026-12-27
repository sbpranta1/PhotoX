import 'dart:async';
import 'dart:math' as math;
import 'dart:ui' as ui;

import 'package:flutter/foundation.dart' show compute;
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../api/api_error.dart';
import '../../api/models.g.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/px_image.dart';
import 'editmath.dart';
import 'edits_model.dart';

/// Opens the editor over the viewer. Resolves with the updated asset when the user
/// saved, so the caller can refresh its list, or null when nothing changed.
Future<Asset?> openEditor(BuildContext context, String assetId) {
  HapticFeedback.lightImpact();
  return Navigator.of(context, rootNavigator: true).push<Asset>(MaterialPageRoute(builder: (_) => EditorScreen(assetId: assetId), fullscreenDialog: true));
}

/// Longest side of the working copy the preview is processed at. Small enough that a
/// slider drag stays responsive on a phone, large enough to judge the result.
const _workingSide = 1080;

class RenderJob {
  const RenderJob(this.bytes, this.width, this.height, this.edits);
  final Uint8List bytes;
  final int width, height;
  final Map<String, dynamic> edits;
}

/// Runs in a background isolate (compute), so a slider drag never blocks the UI.
///
/// The crop is a transform in the preview but a real crop on the server, so the pixel maths
/// is told where the finished picture sits: that keeps the vignette centred and the
/// definition radius sized as they will be in the saved render.
Uint8List renderPreviewPixels(RenderJob j) {
  final out = Uint8List.fromList(j.bytes);
  final e = EditValues.fromJson(j.edits);
  processPixels(out, j.width, j.height, 4, e, sourceFrame(e, j.width, j.height));
  return out;
}

/// Longest side of the bitmap the look chips are painted from.
const _thumbSide = 96;

/// The small picture every look chip is drawn from: nearest-neighbour, which reads only
/// as many pixels as it writes, so the whole strip costs one pass over ~9k pixels.
class ThumbSource {
  const ThumbSource(this.bytes, this.width, this.height);
  final Uint8List bytes;
  final int width, height;

  static ThumbSource? from(Uint8List? rgba, int width, int height) {
    if (rgba == null || width <= 0 || height <= 0) return null;
    final scale = math.min(1.0, _thumbSide / math.max(width, height));
    final w = math.max(1, (width * scale).round()), h = math.max(1, (height * scale).round());
    final out = Uint8List(w * h * 4);
    for (var y = 0; y < h; y++) {
      final sy = (y * height ~/ h).clamp(0, height - 1);
      for (var x = 0; x < w; x++) {
        final sx = (x * width ~/ w).clamp(0, width - 1);
        final si = (sy * width + sx) * 4, di = (y * w + x) * 4;
        out[di] = rgba[si];
        out[di + 1] = rgba[si + 1];
        out[di + 2] = rgba[si + 2];
        out[di + 3] = rgba[si + 3];
      }
    }
    return ThumbSource(out, w, h);
  }
}

const _aspects = <({String id, String label, double? ratio})>[
  (id: 'free', label: 'Free', ratio: null),
  (id: 'orig', label: 'Original', ratio: null),
  (id: '1', label: 'Square', ratio: 1),
  (id: '43', label: '4:3', ratio: 4 / 3),
  (id: '34', label: '3:4', ratio: 3 / 4),
  (id: '169', label: '16:9', ratio: 16 / 9),
  (id: '916', label: '9:16', ratio: 9 / 16),
];

/// Looks offered as one-tap chips on the Suggestions tab.
const _quickLooks = ['vivid', 'dramatic', 'driftwood', 'harbor', 'marigold', 'mono'];

enum _Tab { suggest, crop, adjust, filters }

class EditorScreen extends ConsumerStatefulWidget {
  const EditorScreen({super.key, required this.assetId});
  final String assetId;

  @override
  ConsumerState<EditorScreen> createState() => _EditorScreenState();
}

class _EditorScreenState extends ConsumerState<EditorScreen> {
  AssetDetail? _asset;
  String? _error;

  /// The preview failing to load does not stop anyone editing: the sliders still
  /// work and still save, there is just nothing to look at.
  String? _previewError;

  // Undo/redo stack. A run of changes to the same control collapses into one step.
  List<EditValues> _history = const [EditValues.neutral];
  int _at = 0;
  String? _lastKey;
  EditValues get _edits => _history[_at];
  EditValues _start = EditValues.neutral;

  _Tab _tab = _Tab.suggest;
  String _tool = 'exposure';
  String _aspect = 'free';
  bool _compare = false;
  bool _saving = false;
  bool _enhancing = false;

  /// Unprocessed working copy (RGBA) and the processed bitmap on screen.
  Uint8List? _source;
  int _srcW = 0, _srcH = 0;
  ThumbSource? _thumb;
  ui.Image? _shown;
  ui.Image? _original;
  bool _rendering = false;
  EditValues? _queued;
  Timer? _debounce;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _shown?.dispose();
    _original?.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final asset = await ref.read(apiProvider).getAssetsById(widget.assetId);
      final start = EditValues.fromJson(asset.edits?.toJson());
      if (!mounted) return;
      setState(() {
        _asset = asset;
        _start = start;
        _history = [start];
        _at = 0;
      });
      await _loadPixels();
    } catch (e) {
      if (mounted) setState(() => _error = ApiError.from(e).message);
    }
  }

  /// Decode the server's unedited preview at working size and keep its raw pixels.
  Future<void> _loadPixels() async {
    final url = assetImageUrl(ref, widget.assetId, size: 'preview');
    final provider = ResizeImage(
      NetworkImage('$url&original=1', headers: ref.read(authHeadersProvider)),
      width: _workingSide,
      height: _workingSide,
      policy: ResizeImagePolicy.fit,
    );
    try {
      final image = await _resolve(provider);
      final bytes = await image.toByteData(format: ui.ImageByteFormat.rawRgba);
      if (!mounted || bytes == null) return;
      final rgba = bytes.buffer.asUint8List();
      setState(() {
        _source = rgba;
        _srcW = image.width;
        _srcH = image.height;
        _original = image;
        _thumb = ThumbSource.from(rgba, image.width, image.height);
      });
      _render(_edits, immediate: true);
    } catch (e) {
      if (mounted) setState(() => _previewError = ApiError.from(e).message);
    }
  }

  Future<ui.Image> _resolve(ImageProvider provider) {
    final done = Completer<ui.Image>();
    final stream = provider.resolve(ImageConfiguration.empty);
    late ImageStreamListener listener;
    listener = ImageStreamListener(
      (info, _) {
        stream.removeListener(listener);
        if (!done.isCompleted) done.complete(info.image);
      },
      onError: (e, s) {
        stream.removeListener(listener);
        if (!done.isCompleted) done.completeError(e);
      },
    );
    stream.addListener(listener);
    return done.future;
  }

  /// Process in the isolate, always catching up to the latest value and never
  /// running two at once.
  void _render(EditValues e, {bool immediate = false}) {
    final src = _source;
    if (src == null) return;
    if (_rendering) {
      _queued = e;
      return;
    }
    _debounce?.cancel();
    Future<void> start() async {
      _rendering = true;
      try {
        final out = await compute(renderPreviewPixels, RenderJob(src, _srcW, _srcH, e.toJson()));
        final image = await _decode(out, _srcW, _srcH);
        if (!mounted) {
          image.dispose();
          return;
        }
        setState(() {
          _shown?.dispose();
          _shown = image;
        });
      } finally {
        _rendering = false;
        final next = _queued;
        _queued = null;
        if (next != null && mounted) _render(next, immediate: true);
      }
    }

    if (immediate) {
      unawaited(start());
    } else {
      _debounce = Timer(const Duration(milliseconds: 90), () => unawaited(start()));
    }
  }

  Future<ui.Image> _decode(Uint8List rgba, int width, int height) {
    final done = Completer<ui.Image>();
    ui.decodeImageFromPixels(rgba, width, height, ui.PixelFormat.rgba8888, done.complete);
    return done.future;
  }

  // --- edit stack

  void _set(EditValues next, {String? key}) {
    setState(() {
      final base = _history.sublist(0, _at + 1);
      if (key != null && key == _lastKey && base.length > 1) {
        _history = [...base.sublist(0, base.length - 1), next];
      } else {
        _history = [...base, next];
        _at = base.length;
      }
      _lastKey = key;
    });
    _render(next);
  }

  void _undo() {
    if (_at == 0) return;
    HapticFeedback.selectionClick();
    setState(() {
      _at -= 1;
      _lastKey = null;
    });
    _render(_edits);
  }

  void _redo() {
    if (_at >= _history.length - 1) return;
    HapticFeedback.selectionClick();
    setState(() {
      _at += 1;
      _lastKey = null;
    });
    _render(_edits);
  }

  bool get _dirty => _edits != _start;

  Future<void> _enhance() async {
    setState(() => _enhancing = true);
    final messenger = ScaffoldMessenger.of(context);
    try {
      final s = await ref.read(apiProvider).getAssetsByIdEnhance(widget.assetId);
      final json = s.toJson();
      var v = _edits.withoutAdjustments;
      var moved = false;
      for (final k in adjustKeys) {
        final n = json[k];
        if (n is num) {
          v = v.withSlider(k, n.round());
          moved = true;
        }
      }
      if (!mounted) return;
      _set(v, key: 'enhance');
      messenger.showSnackBar(
        SnackBar(content: Text(moved ? 'Enhanced. Every slider it moved is yours to tweak.' : 'This photo already looks balanced.'), persist: false),
      );
    } catch (e) {
      messenger.showSnackBar(SnackBar(content: Text(ApiError.from(e).message), persist: false));
    } finally {
      if (mounted) setState(() => _enhancing = false);
    }
  }

  Future<void> _save() async {
    setState(() => _saving = true);
    final messenger = ScaffoldMessenger.of(context);
    final navigator = Navigator.of(context);
    final api = ref.read(apiProvider);
    final e = _edits;
    final revert = isIdentityEdits(e);
    try {
      final updated = revert ? await api.deleteAssetsByIdEdits(widget.assetId) : await api.putAssetsByIdEdits(widget.assetId, body: e.toApi());
      _evictCached(_asset?.editedAt);
      messenger.showSnackBar(SnackBar(content: Text(revert ? 'Back to the original' : 'Saved. The original file is kept unchanged.'), persist: false));
      navigator.pop(updated);
    } catch (err) {
      messenger.showSnackBar(SnackBar(content: Text(ApiError.from(err).message), persist: false));
      if (mounted) setState(() => _saving = false);
    }
  }

  /// Thumbnails are cached per URL and the URL carries editedAt, so the grid picks up
  /// the new render on its own; the previous one is dropped here so memory does not grow.
  void _evictCached(String? editedAt) {
    final headers = ref.read(authHeadersProvider);
    for (final size in const ['thumb', 'preview']) {
      NetworkImage(
        assetImageUrl(ref, widget.assetId, size: size, editedAt: editedAt),
        headers: headers,
      ).evict();
    }
  }

  Future<void> _close() async {
    if (!_dirty) {
      Navigator.of(context).pop();
      return;
    }
    final discard = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Discard changes?'),
        content: const Text('Your edits to this photo will not be saved.'),
        actions: [
          TextButton(onPressed: () => Navigator.of(context).pop(false), child: const Text('Keep editing')),
          FilledButton(onPressed: () => Navigator.of(context).pop(true), child: const Text('Discard')),
        ],
      ),
    );
    if (discard == true && mounted) Navigator.of(context).pop();
  }

  // --- geometry helpers

  ({double w, double h}) get _natural {
    final a = _asset;
    final w = a?.originalWidth ?? a?.width ?? _srcW.toDouble();
    final h = a?.originalHeight ?? a?.height ?? _srcH.toDouble();
    return (w: w <= 0 ? 1 : w, h: h <= 0 ? 1 : h);
  }

  void _rotate(int dir) {
    HapticFeedback.selectionClick();
    final e = _edits;
    final step = ((e.flipH != e.flipV) ? -dir : dir) * 90;
    final r = ((e.rotate + step) % 360 + 360) % 360;
    final crop = dir == 1 ? _turnCrop(e.crop) : _turnCrop(_turnCrop(_turnCrop(e.crop)));
    _set(e.copyWith(rotate: r, crop: crop, clearCrop: crop == null));
  }

  static CropRect? _turnCrop(CropRect? c) => c == null ? null : CropRect(x: 1 - c.y - c.h, y: c.x, w: c.h, h: c.w);
  static CropRect? _mirrorCrop(CropRect? c) => c?.copyWith(x: 1 - c.x - c.w);
  static CropRect? _flipCrop(CropRect? c) => c?.copyWith(y: 1 - c.y - c.h);

  double? _aspectRatio(String id) {
    if (id == 'free') return null;
    if (id == 'orig') return _natural.w / _natural.h;
    return _aspects.firstWhere((a) => a.id == id).ratio;
  }

  void _pickAspect(String id) {
    final n = _natural;
    final turned = _edits.rotate == 90 || _edits.rotate == 270;
    final qw = turned ? n.h : n.w, qh = turned ? n.w : n.h;
    final zoom = straightenScale(qw, qh, _edits.straighten);
    final rw = qw * zoom, rh = qh * zoom;
    final ratio = _aspectRatio(id);
    setState(() => _aspect = id);
    if (ratio == null) return;
    var w = 1.0, h = (rw / ratio) / rh;
    if (h > 1) {
      h = 1;
      w = (rh * ratio) / rw;
    }
    _set(
      _edits.copyWith(
        crop: CropRect(x: (1 - w) / 2, y: (1 - h) / 2, w: w, h: h),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final asset = _asset;
    return Scaffold(
      backgroundColor: Colors.black,
      appBar: AppBar(
        backgroundColor: Colors.black,
        foregroundColor: Colors.white,
        leading: IconButton(icon: const Icon(Icons.close_rounded), tooltip: 'Close', onPressed: _close),
        title: const Text('Edit'),
        actions: [
          IconButton(icon: const Icon(Icons.undo_rounded), tooltip: 'Undo', onPressed: _at == 0 ? null : _undo),
          IconButton(icon: const Icon(Icons.redo_rounded), tooltip: 'Redo', onPressed: _at >= _history.length - 1 ? null : _redo),
          TextButton(
            onPressed: _saving || !_dirty ? null : _save,
            child: _saving ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)) : const Text('Save'),
          ),
          const SizedBox(width: Px.s1),
        ],
      ),
      body: _error != null
          ? Center(
              child: Padding(
                padding: const EdgeInsets.all(Px.s6),
                child: Text(
                  _error!,
                  textAlign: TextAlign.center,
                  style: const TextStyle(color: Colors.white70),
                ),
              ),
            )
          : asset == null
          ? const Center(child: CircularProgressIndicator())
          : Column(
              children: [
                Expanded(child: _preview()),
                _panel(),
                _rail(),
              ],
            ),
    );
  }

  /// Long-press anywhere on the picture to see the original.
  Widget _preview() {
    final image = _compare ? _original : _shown;
    if (image == null) {
      return Center(
        child: _previewError == null
            ? const CircularProgressIndicator()
            : Padding(
                padding: const EdgeInsets.all(Px.s6),
                child: Text(
                  'Preview unavailable: $_previewError',
                  textAlign: TextAlign.center,
                  style: const TextStyle(color: Colors.white54, fontSize: 12),
                ),
              ),
      );
    }
    return GestureDetector(
      onLongPressStart: (_) {
        HapticFeedback.selectionClick();
        setState(() => _compare = true);
      },
      onLongPressEnd: (_) => setState(() => _compare = false),
      onLongPressCancel: () => setState(() => _compare = false),
      child: Padding(
        padding: const EdgeInsets.all(Px.s3),
        child: LayoutBuilder(
          builder: (context, box) {
            final cropping = _tab == _Tab.crop && !_compare;
            final geometry = PictureGeometry(image: image, edits: _compare ? EditValues.neutral : _edits, showCrop: !cropping);
            final size = geometry.fit(box.maxWidth, box.maxHeight);
            return Stack(
              alignment: Alignment.center,
              children: [
                SizedBox(width: size.width, height: size.height, child: geometry.build(size)),
                if (cropping)
                  SizedBox(
                    width: size.width,
                    height: size.height,
                    child: CropOverlay(
                      rect: _edits.crop ?? const CropRect(x: 0, y: 0, w: 1, h: 1),
                      ratio: _aspectRatio(_aspect),
                      pictureW: geometry.visibleW,
                      pictureH: geometry.visibleH,
                      boxW: size.width,
                      boxH: size.height,
                      onChange: (c) => _set(_edits.copyWith(crop: c), key: 'crop'),
                    ),
                  ),
                if (_compare)
                  const Positioned(
                    left: Px.s2,
                    top: Px.s2,
                    child: _Pill(text: 'Original'),
                  ),
              ],
            );
          },
        ),
      ),
    );
  }

  Widget _panel() => SizedBox(
    // Tall enough for the tallest child of each tab, so nothing overflows.
    height: _tab == _Tab.suggest ? 200 : 150,
    child: switch (_tab) {
      _Tab.suggest => _suggestTab(),
      _Tab.crop => _cropTab(),
      _Tab.adjust => _adjustTab(),
      _Tab.filters => _filtersTab(),
    },
  );

  Widget _suggestTab() => Column(
    mainAxisAlignment: MainAxisAlignment.center,
    children: [
      FilledButton.icon(
        onPressed: _enhancing ? null : _enhance,
        icon: _enhancing ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)) : const Icon(Icons.auto_fix_high_rounded),
        label: const Text('Enhance'),
      ),
      const Padding(
        padding: EdgeInsets.symmetric(horizontal: Px.s6, vertical: Px.s2),
        child: Text(
          'Enhance reads this photo\u2019s histogram and sets ordinary sliders. No AI, nothing leaves your server.',
          textAlign: TextAlign.center,
          style: TextStyle(color: Colors.white54, fontSize: 11),
        ),
      ),
      _lookStrip(filterPresets.where((f) => _quickLooks.contains(f.id)).toList()),
    ],
  );

  Widget _cropTab() {
    final e = _edits;
    return Column(
      children: [
        Row(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            _IconTool(icon: Icons.rotate_90_degrees_ccw_rounded, label: 'Rotate left', onTap: () => _rotate(-1)),
            _IconTool(icon: Icons.rotate_90_degrees_cw_rounded, label: 'Rotate right', onTap: () => _rotate(1)),
            _IconTool(
              icon: Icons.flip_rounded,
              label: 'Mirror left-right',
              active: e.flipH,
              onTap: () => _set(e.copyWith(flipH: !e.flipH, crop: _mirrorCrop(e.crop), clearCrop: e.crop == null)),
            ),
            _IconTool(
              icon: Icons.flip_camera_android_rounded,
              label: 'Mirror top-bottom',
              active: e.flipV,
              onTap: () => _set(e.copyWith(flipV: !e.flipV, crop: _flipCrop(e.crop), clearCrop: e.crop == null)),
            ),
            _IconTool(
              icon: Icons.crop_free_rounded,
              label: 'Reset crop',
              onTap: () {
                setState(() => _aspect = 'free');
                _set(e.copyWith(straighten: 0, clearCrop: true));
              },
            ),
          ],
        ),
        EditSlider(
          label: 'Straighten',
          value: e.straighten,
          min: -45,
          max: 45,
          decimals: 1,
          suffix: '\u00B0',
          onChanged: (v) => _set(e.copyWith(straighten: v), key: 'straighten'),
          onReset: () => _set(e.copyWith(straighten: 0)),
        ),
        Expanded(
          child: ListView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.symmetric(horizontal: Px.s3),
            children: [
              for (final a in _aspects)
                Padding(
                  padding: const EdgeInsets.only(right: Px.s2),
                  child: ChoiceChip(label: Text(a.label), selected: _aspect == a.id, onSelected: (_) => _pickAspect(a.id)),
                ),
            ],
          ),
        ),
      ],
    );
  }

  Widget _adjustTab() {
    final e = _edits;
    return Column(
      children: [
        SizedBox(
          height: 44,
          child: ListView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.symmetric(horizontal: Px.s3),
            children: [
              for (final k in adjustKeys)
                Padding(
                  padding: const EdgeInsets.only(right: Px.s2),
                  child: ChoiceChip(
                    label: Text(adjustLabels[k]!),
                    selected: _tool == k,
                    avatar: e.slider(k) != 0 ? const Icon(Icons.circle, size: 8, color: Px.brand) : null,
                    onSelected: (_) => setState(() => _tool = k),
                  ),
                ),
            ],
          ),
        ),
        EditSlider(
          label: adjustLabels[_tool]!,
          value: e.slider(_tool).toDouble(),
          onChanged: (v) => _set(e.withSlider(_tool, v.round()), key: _tool),
          onReset: () => _set(e.withSlider(_tool, 0)),
        ),
        TextButton(
          onPressed: e.withoutAdjustments == e ? null : () => _set(e.withoutAdjustments),
          child: const Text('Reset all adjustments', style: TextStyle(fontSize: 12)),
        ),
      ],
    );
  }

  Widget _filtersTab() {
    final e = _edits;
    return Column(
      children: [
        _lookStrip(filterPresets),
        EditSlider(
          label: 'Strength',
          value: e.filterStrength.toDouble(),
          min: 0,
          max: 100,
          enabled: e.filter != 'none',
          onChanged: (v) => _set(e.copyWith(filterStrength: v.round()), key: 'filterStrength'),
          onReset: () => _set(e.copyWith(filterStrength: 100)),
        ),
      ],
    );
  }

  Widget _lookStrip(List<FilterPreset> presets) => SizedBox(
    height: 84,
    child: ListView(
      scrollDirection: Axis.horizontal,
      padding: const EdgeInsets.symmetric(horizontal: Px.s3),
      children: [
        for (final f in presets)
          Padding(
            padding: const EdgeInsets.only(right: Px.s3),
            child: _LookChip(
              preset: f,
              selected: _edits.filter == f.id,
              hash: _asset?.thumbhash,
              source: _thumb,
              strength: _edits.filter == f.id ? _edits.filterStrength : 100,
              onTap: () => _set(_edits.copyWith(filter: f.id, filterStrength: 100), key: 'filter:${f.id}'),
            ),
          ),
      ],
    ),
  );

  Widget _rail() => SafeArea(
    top: false,
    child: NavigationBarTheme(
      data: const NavigationBarThemeData(backgroundColor: Colors.black, height: 64, labelBehavior: NavigationDestinationLabelBehavior.alwaysShow),
      child: NavigationBar(
        selectedIndex: _Tab.values.indexOf(_tab),
        onDestinationSelected: (i) => setState(() => _tab = _Tab.values[i]),
        destinations: const [
          NavigationDestination(icon: Icon(Icons.auto_awesome_outlined), selectedIcon: Icon(Icons.auto_awesome), label: 'Suggest'),
          NavigationDestination(icon: Icon(Icons.crop_rotate_outlined), selectedIcon: Icon(Icons.crop_rotate), label: 'Crop'),
          NavigationDestination(icon: Icon(Icons.tune_outlined), selectedIcon: Icon(Icons.tune), label: 'Adjust'),
          NavigationDestination(icon: Icon(Icons.filter_vintage_outlined), selectedIcon: Icon(Icons.filter_vintage), label: 'Filters'),
        ],
      ),
    ),
  );
}

/// Lays the processed bitmap out under the geometry (quarter turn, mirrors, straighten
/// with its auto-zoom, crop). Sliders only change the bitmap, so geometry never re-runs.
class PictureGeometry {
  PictureGeometry({required this.image, required this.edits, required this.showCrop}) {
    final turned = edits.rotate == 90 || edits.rotate == 270;
    final qw = turned ? image.height.toDouble() : image.width.toDouble();
    final qh = turned ? image.width.toDouble() : image.height.toDouble();
    zoom = straightenScale(qw, qh, edits.straighten);
    visibleW = qw * zoom;
    visibleH = qh * zoom;
  }

  final ui.Image image;
  final EditValues edits;
  final bool showCrop;
  late final double zoom, visibleW, visibleH;

  CropRect? get _crop => showCrop ? edits.crop : null;

  Size fit(double maxW, double maxH) {
    final c = _crop;
    final w = visibleW * (c?.w ?? 1), h = visibleH * (c?.h ?? 1);
    final s = math.min(maxW / w, maxH / h);
    return s.isFinite && s > 0 ? Size(w * s, h * s) : Size.zero;
  }

  Widget build(Size box) {
    final c = _crop ?? const CropRect(x: 0, y: 0, w: 1, h: 1);
    final fw = box.width / c.w, fh = box.height / c.h;
    final turned = edits.rotate == 90 || edits.rotate == 270;
    // Same order as the server: quarter turn, then the mirrors, then straighten on top.
    final transform = Matrix4.identity()
      ..rotateZ(edits.straighten * math.pi / 180)
      ..scaleByDouble(edits.flipH ? -1.0 : 1.0, edits.flipV ? -1.0 : 1.0, 1, 1)
      ..rotateZ(edits.rotate * math.pi / 180);
    final iw = (turned ? fh : fw) / zoom, ih = (turned ? fw : fh) / zoom;
    return ClipRect(
      child: Stack(
        children: [
          Positioned(
            left: -c.x * fw,
            top: -c.y * fh,
            width: fw,
            height: fh,
            child: Center(
              child: Transform(
                alignment: Alignment.center,
                transform: transform,
                child: SizedBox(
                  width: iw,
                  height: ih,
                  child: RawImage(image: image, fit: BoxFit.fill, filterQuality: FilterQuality.medium),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// Drag inside to move, drag a corner to resize (keeps the chosen aspect).
class CropOverlay extends StatelessWidget {
  const CropOverlay({
    super.key,
    required this.rect,
    required this.ratio,
    required this.pictureW,
    required this.pictureH,
    required this.boxW,
    required this.boxH,
    required this.onChange,
  });

  final CropRect rect;
  final double? ratio;
  final double pictureW, pictureH, boxW, boxH;
  final ValueChanged<CropRect> onChange;

  static const _min = 0.08;
  static double _clamp(double v, double lo, double hi) => v < lo ? lo : (v > hi ? hi : v);

  void _drag(String mode, Offset delta) {
    final dx = delta.dx / boxW, dy = delta.dy / boxH;
    if (mode == 'move') {
      onChange(rect.copyWith(x: _clamp(rect.x + dx, 0, 1 - rect.w), y: _clamp(rect.y + dy, 0, 1 - rect.h)));
      return;
    }
    final west = mode == 'nw' || mode == 'sw', north = mode == 'nw' || mode == 'ne';
    final right = rect.x + rect.w, bottom = rect.y + rect.h;
    var w = _clamp(west ? rect.w - dx : rect.w + dx, _min, west ? right : 1 - rect.x);
    var h = _clamp(north ? rect.h - dy : rect.h + dy, _min, north ? bottom : 1 - rect.y);
    final r = ratio;
    if (r != null) {
      // Pixel aspect w*W / (h*H) = r; follow the width, then shrink both if the height runs out.
      h = (w * pictureW) / (pictureH * r);
      final maxH = north ? bottom : 1 - rect.y;
      if (h > maxH) {
        h = maxH;
        w = (h * pictureH * r) / pictureW;
      }
      if (h < _min) {
        h = _min;
        w = (h * pictureH * r) / pictureW;
      }
    }
    onChange(CropRect(x: west ? right - w : rect.x, y: north ? bottom - h : rect.y, w: w, h: h));
  }

  Widget _handle(String mode) => GestureDetector(
    behavior: HitTestBehavior.opaque,
    onPanUpdate: (d) => _drag(mode, d.delta),
    child: Container(
      width: 36,
      height: 36,
      alignment: Alignment.center,
      child: Container(
        width: 16,
        height: 16,
        decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(3)),
      ),
    ),
  );

  @override
  Widget build(BuildContext context) {
    final left = rect.x * boxW, top = rect.y * boxH, w = rect.w * boxW, h = rect.h * boxH;
    return Stack(
      children: [
        IgnorePointer(
          child: CustomPaint(size: Size(boxW, boxH), painter: _CropPainter(Rect.fromLTWH(left, top, w, h))),
        ),
        Positioned(
          left: left,
          top: top,
          width: w,
          height: h,
          child: GestureDetector(
            behavior: HitTestBehavior.opaque,
            onPanUpdate: (d) => _drag('move', d.delta),
            child: Stack(
              clipBehavior: Clip.none,
              children: [
                Positioned(left: -18, top: -18, child: _handle('nw')),
                Positioned(right: -18, top: -18, child: _handle('ne')),
                Positioned(left: -18, bottom: -18, child: _handle('sw')),
                Positioned(right: -18, bottom: -18, child: _handle('se')),
              ],
            ),
          ),
        ),
      ],
    );
  }
}

class _CropPainter extends CustomPainter {
  const _CropPainter(this.rect);
  final Rect rect;

  @override
  void paint(Canvas canvas, Size size) {
    canvas.drawPath(
      Path.combine(PathOperation.difference, Path()..addRect(Offset.zero & size), Path()..addRect(rect)),
      Paint()..color = Colors.black.withValues(alpha: 0.55),
    );
    canvas.drawRect(
      rect,
      Paint()
        ..color = Colors.white
        ..style = PaintingStyle.stroke
        ..strokeWidth = 1,
    );
    final thirds = Paint()
      ..color = Colors.white.withValues(alpha: 0.35)
      ..strokeWidth = 1;
    for (var i = 1; i < 3; i++) {
      final x = rect.left + rect.width * i / 3, y = rect.top + rect.height * i / 3;
      canvas.drawLine(Offset(x, rect.top), Offset(x, rect.bottom), thirds);
      canvas.drawLine(Offset(rect.left, y), Offset(rect.right, y), thirds);
    }
  }

  @override
  bool shouldRepaint(_CropPainter old) => old.rect != rect;
}

/// Horizontal slider with a tick at the neutral value, a haptic tap when it passes
/// zero and double-tap on the label to reset.
class EditSlider extends StatelessWidget {
  const EditSlider({
    super.key,
    required this.label,
    required this.value,
    required this.onChanged,
    required this.onReset,
    this.min = -100,
    this.max = 100,
    this.decimals = 0,
    this.suffix = '',
    this.enabled = true,
  });

  final String label;
  final double value;
  final ValueChanged<double> onChanged;
  final VoidCallback onReset;
  final double min, max;
  final int decimals;
  final String suffix;
  final bool enabled;

  @override
  Widget build(BuildContext context) {
    final shown = decimals > 0 ? value.toStringAsFixed(decimals) : value.round().toString();
    return Opacity(
      opacity: enabled ? 1 : 0.4,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: Px.s3),
        child: Row(
          children: [
            GestureDetector(
              onDoubleTap: enabled ? onReset : null,
              child: SizedBox(
                width: 92,
                child: Text(label, style: const TextStyle(color: Colors.white70, fontSize: 13)),
              ),
            ),
            Expanded(
              child: Stack(
                alignment: Alignment.center,
                children: [
                  // The tick marks the neutral value: the middle for the two-sided
                  // sliders, the right end for Strength.
                  Align(
                    alignment: Alignment(min < 0 ? 0 : 1, 0),
                    child: Container(width: 2, height: 12, color: Colors.white24),
                  ),
                  SliderTheme(
                    // Two-sided sliders fill out of the neutral tick, so 0 reads as
                    // untouched; a 0..100 slider still fills from the left.
                    data: SliderTheme.of(context).copyWith(
                      trackHeight: 4,
                      trackShape: _OriginTrackShape(min < 0 ? (0 - min) / (max - min) : 0),
                      activeTrackColor: Px.brand,
                      inactiveTrackColor: Colors.white24,
                      thumbColor: Colors.white,
                      thumbShape: const RoundSliderThumbShape(enabledThumbRadius: 7),
                      overlayShape: const RoundSliderOverlayShape(overlayRadius: 16),
                    ),
                    child: Slider(
                      value: value.clamp(min, max),
                      min: min,
                      max: max,
                      onChanged: enabled
                          ? (v) {
                              if ((value > 0 && v <= 0) || (value < 0 && v >= 0)) HapticFeedback.selectionClick();
                              onChanged(v);
                            }
                          : null,
                    ),
                  ),
                ],
              ),
            ),
            SizedBox(
              width: 44,
              child: Text(
                '${value > 0 ? '+' : ''}$shown$suffix',
                textAlign: TextAlign.right,
                style: const TextStyle(color: Colors.white70, fontSize: 13, fontFeatures: [FontFeature.tabularFigures()]),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// One look chip, painted with the same pipeline as the big preview so the strip cannot
/// lie. Falls back to the thumbhash blur until the working copy has been decoded.
class _LookChip extends StatefulWidget {
  const _LookChip({required this.preset, required this.selected, required this.onTap, this.hash, this.source, this.strength = 100});
  final FilterPreset preset;
  final bool selected;
  final VoidCallback onTap;
  final String? hash;
  final ThumbSource? source;
  final int strength;

  @override
  State<_LookChip> createState() => _LookChipState();
}

class _LookChipState extends State<_LookChip> {
  ui.Image? _image;

  @override
  void initState() {
    super.initState();
    _paint();
  }

  @override
  void didUpdateWidget(_LookChip old) {
    super.didUpdateWidget(old);
    if (old.source != widget.source || old.preset.id != widget.preset.id || old.strength != widget.strength) _paint();
  }

  @override
  void dispose() {
    _image?.dispose();
    super.dispose();
  }

  void _paint() {
    final src = widget.source;
    if (src == null) return;
    final out = Uint8List.fromList(src.bytes);
    processPixels(out, src.width, src.height, 4, EditValues(filter: widget.preset.id, filterStrength: widget.strength));
    ui.decodeImageFromPixels(out, src.width, src.height, ui.PixelFormat.rgba8888, (img) {
      if (!mounted) {
        img.dispose();
        return;
      }
      setState(() {
        _image?.dispose();
        _image = img;
      });
    });
  }

  @override
  Widget build(BuildContext context) {
    final preset = widget.preset;
    final selected = widget.selected;
    final onTap = widget.onTap;
    final placeholder = thumbhashImage(widget.hash);
    final shown = _image;
    return GestureDetector(
      onTap: onTap,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Container(
            width: 56,
            height: 56,
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(Px.rSm),
              border: Border.all(color: selected ? Px.brand : Colors.white24, width: selected ? 2 : 1),
              color: Colors.white10,
            ),
            clipBehavior: Clip.antiAlias,
            child: shown != null
                ? RawImage(image: shown, fit: BoxFit.cover, width: 56, height: 56)
                : (placeholder == null ? null : Image(image: placeholder, fit: BoxFit.cover)),
          ),
          const SizedBox(height: Px.s1),
          SizedBox(
            width: 64,
            child: Text(
              preset.label,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              textAlign: TextAlign.center,
              style: TextStyle(fontSize: 11, color: selected ? Colors.white : Colors.white60),
            ),
          ),
        ],
      ),
    );
  }
}

/// Paints the filled part of the track between the neutral value and the thumb, rather
/// than from the left edge (which makes a two-sided slider look half-applied at 0).
class _OriginTrackShape extends SliderTrackShape with BaseSliderTrackShape {
  const _OriginTrackShape(this.origin);

  /// Where the fill starts, as a fraction of the track.
  final double origin;

  @override
  bool get isRounded => true;

  @override
  void paint(
    PaintingContext context,
    Offset offset, {
    required RenderBox parentBox,
    required SliderThemeData sliderTheme,
    required Animation<double> enableAnimation,
    required Offset thumbCenter,
    Offset? secondaryOffset,
    bool isEnabled = false,
    bool isDiscrete = false,
    required TextDirection textDirection,
  }) {
    final rect = getPreferredRect(parentBox: parentBox, offset: offset, sliderTheme: sliderTheme, isEnabled: isEnabled, isDiscrete: isDiscrete);
    if (rect.isEmpty) return;
    final radius = Radius.circular(rect.height / 2);
    final canvas = context.canvas;
    canvas.drawRRect(RRect.fromRectAndRadius(rect, radius), Paint()..color = sliderTheme.inactiveTrackColor ?? Colors.white24);
    final from = rect.left + rect.width * (textDirection == TextDirection.rtl ? 1 - origin : origin);
    final left = math.min(from, thumbCenter.dx), right = math.max(from, thumbCenter.dx);
    if (right - left < 0.5) return;
    canvas.drawRRect(
      RRect.fromRectAndRadius(Rect.fromLTRB(left.clamp(rect.left, rect.right), rect.top, right.clamp(rect.left, rect.right), rect.bottom), radius),
      Paint()..color = sliderTheme.activeTrackColor ?? Px.brand,
    );
  }
}

class _IconTool extends StatelessWidget {
  const _IconTool({required this.icon, required this.label, required this.onTap, this.active = false});
  final IconData icon;
  final String label;
  final VoidCallback onTap;
  final bool active;

  @override
  Widget build(BuildContext context) => IconButton(icon: Icon(icon), tooltip: label, color: active ? Px.brand : Colors.white70, onPressed: onTap);
}

class _Pill extends StatelessWidget {
  const _Pill({required this.text});
  final String text;

  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.symmetric(horizontal: Px.s2, vertical: 2),
    decoration: BoxDecoration(color: Colors.black54, borderRadius: BorderRadius.circular(Px.rSm)),
    child: Text(text, style: const TextStyle(color: Colors.white, fontSize: 11)),
  );
}
