import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../api/models.g.dart';
import '../core/format.dart';
import '../core/theme.dart';
import '../features/viewer/viewer_screen.dart' show heroTagFor;
import 'px_image.dart';

/// Columns for a square-tile grid: phones show 3 like Google Photos, wider
/// windows show more rather than huge tiles.
int assetGridColumns(double width) => width >= 1400
    ? 7
    : width >= 1100
    ? 6
    : width >= 840
    ? 5
    : width >= 600
    ? 4
    : 3;

/// A sliver of square asset tiles (search results, a map cluster, ...).
/// Hero tags match [sourceId] so the full-screen viewer can fly from a tile.
class AssetGrid extends StatelessWidget {
  const AssetGrid({super.key, required this.items, required this.sourceId, required this.onTap});

  final List<TimelineAsset> items;
  final String sourceId;
  final void Function(TimelineAsset asset) onTap;

  @override
  Widget build(BuildContext context) {
    return SliverLayoutBuilder(
      builder: (context, constraints) {
        final width = constraints.crossAxisExtent;
        final columns = assetGridColumns(width);
        final tile = (width - Px.gridGap * (columns - 1)) / columns;
        final decodeHeight = thumbDecodeHeightFor(tile, MediaQuery.devicePixelRatioOf(context));
        return SliverGrid.builder(
          gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(crossAxisCount: columns, mainAxisSpacing: Px.gridGap, crossAxisSpacing: Px.gridGap),
          itemCount: items.length,
          itemBuilder: (context, i) {
            final a = items[i];
            return AssetTile(
              key: ValueKey(a.id),
              asset: a,
              heroTag: heroTagFor(sourceId, a.id),
              decodeHeight: decodeHeight,
              small: tile < 96,
              onTap: () => onTap(a),
            );
          },
        );
      },
    );
  }
}

/// One square tile: thumbhash underlay, fading thumbnail and the same badges
/// the timeline grid uses.
class AssetTile extends ConsumerWidget {
  const AssetTile({super.key, required this.asset, required this.heroTag, required this.onTap, this.decodeHeight, this.small = false});

  final TimelineAsset asset;
  final Object heroTag;
  final VoidCallback onTap;
  final int? decodeHeight;
  final bool small;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final a = asset;
    const shadow = [Shadow(color: Colors.black54, blurRadius: 6)];
    final badge = Theme.of(context).textTheme.labelSmall?.copyWith(color: Colors.white, fontWeight: FontWeight.w600, shadows: shadow);
    return Semantics(
      button: true,
      label: a.type == 'video'
          ? 'Video'
          : a.livePhotoVideoId != null
          ? 'Live photo'
          : 'Photo',
      child: GestureDetector(
        onTap: onTap,
        child: Stack(
          fit: StackFit.expand,
          children: [
            Hero(
              tag: heroTag,
              child: PxImage(
                image: assetImage(ref, a, decodeHeight: decodeHeight),
                hash: a.thumbhash,
              ),
            ),
            if (a.type == 'video')
              Positioned(
                top: small ? 4 : 6,
                right: small ? 4 : 6,
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    if (a.durationMs != null && !small) ...[Text(duration(a.durationMs!), style: badge), const SizedBox(width: 3)],
                    Icon(Icons.play_circle_fill_rounded, size: small ? 13 : 16, color: Colors.white, shadows: shadow),
                  ],
                ),
              ),
            if (a.type != 'video' && a.livePhotoVideoId != null)
              Positioned(
                top: small ? 4 : 6,
                right: small ? 4 : 6,
                child: Icon(Icons.motion_photos_on_rounded, size: small ? 13 : 16, color: Colors.white, shadows: shadow),
              ),
            if (a.isFavorite)
              Positioned(
                left: 6,
                bottom: 6,
                child: Icon(Icons.favorite_rounded, size: small ? 12 : 16, color: Colors.white, shadows: shadow),
              ),
          ],
        ),
      ),
    );
  }
}
