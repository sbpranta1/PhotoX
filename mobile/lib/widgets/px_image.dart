import 'dart:convert';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';
import 'package:thumbhash/thumbhash.dart' as th;

import '../api/models.g.dart';
import '../core/session.dart';
import '../core/theme.dart';

/// Decoded thumbhash placeholders, LRU-bounded. A thumbhash is ~25 bytes
/// that decode to a 32px blurry preview, so the grid never shows grey boxes.
final _hashes = <String, MemoryImage>{};
const _maxHashes = 2000;

ImageProvider? thumbhashImage(String? hash) {
  if (hash == null || hash.isEmpty) return null;
  final hit = _hashes.remove(hash);
  if (hit != null) return _hashes[hash] = hit;
  try {
    final img = th.thumbHashToRGBA(base64.decode(base64.normalize(hash)));
    final p = MemoryImage(th.rgbaToBmp(img));
    _hashes[hash] = p;
    if (_hashes.length > _maxHashes) _hashes.remove(_hashes.keys.first);
    return p;
  } catch (_) {
    return null;
  }
}

/// Server image URLs for an asset. `v` busts caches after edits.
String assetImageUrl(WidgetRef ref, String id, {String size = 'thumb', String? editedAt}) =>
    ref.read(apiProvider).getAssetsByIdThumbnailUrl(id, size: size, v: editedAt).toString();

/// Server thumbnails are at most this tall (server/src/media/process.ts THUMB).
const _thumbMaxH = 480;

/// Decode height (physical pixels) the grid currently uses for thumbnails,
/// or null for full size. The viewer reads it for its underlay so the
/// already-decoded grid bitmap is reused instead of decoding a second copy.
int? gridThumbDecodeHeight;

/// Bucketed decode height for tiles about [logicalH] tall: small tiles
/// (compact zooms) keep a fraction of the memory of a full 480px thumb.
int? thumbDecodeHeightFor(double logicalH, double dpr) {
  final px = (logicalH * dpr / 96).ceil() * 96;
  return px >= _thumbMaxH ? null : px;
}

ImageProvider assetImage(WidgetRef ref, TimelineAsset a, {String size = 'thumb', int? decodeHeight}) {
  final img = NetworkImage(
    assetImageUrl(ref, a.id, size: size, editedAt: a.editedAt),
    headers: ref.read(authHeadersProvider),
  );
  return decodeHeight == null ? img : ResizeImage(img, height: decodeHeight);
}

/// A thumbhash underlay with the real image fading in on top. Cached images
/// appear instantly (no fade), so scrolling back never flickers.
class PxImage extends StatelessWidget {
  const PxImage({super.key, required this.image, this.hash, this.fit = BoxFit.cover, this.underlay});
  final ImageProvider image;
  final String? hash;
  final BoxFit fit;

  /// Shown under the main image instead of the thumbhash (the viewer passes
  /// the already-cached grid thumbnail here).
  final ImageProvider? underlay;

  @override
  Widget build(BuildContext context) {
    final under = underlay ?? thumbhashImage(hash);
    return Stack(
      fit: StackFit.expand,
      children: [
        if (under != null)
          Image(image: under, fit: fit, gaplessPlayback: true, filterQuality: FilterQuality.medium, excludeFromSemantics: true)
        else
          ColoredBox(color: Theme.of(context).colorScheme.surfaceContainerHigh),
        Image(
          image: image,
          fit: fit,
          gaplessPlayback: true,
          filterQuality: FilterQuality.medium,
          frameBuilder: (context, child, frame, sync) {
            if (sync) return child;
            return AnimatedOpacity(opacity: frame == null ? 0 : 1, duration: Px.medium, curve: Curves.easeOut, child: child);
          },
          errorBuilder: (context, error, stack) =>
              under != null ? const SizedBox.shrink() : Center(child: Icon(Icons.broken_image_outlined, color: Theme.of(context).colorScheme.outline)),
        ),
      ],
    );
  }
}
