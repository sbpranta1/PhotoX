import 'dart:async';
import 'dart:math' as math;

import 'package:flutter_map/flutter_map.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:latlong2/latlong.dart';
import 'package:material_ui/material_ui.dart';

import '../../api/api_error.dart';
import '../../api/models.g.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/asset_grid.dart';
import '../../widgets/px_image.dart';
import '../search/search_controller.dart' show refreshMainTimeline;
import '../timeline/timeline_parts.dart' show EmptyState;
import '../viewer/viewer_screen.dart';
import 'cluster.dart';

final mapConfigProvider = FutureProvider<MapConfig>((ref) => ref.watch(apiProvider).getMapConfig());
final mapMarkersProvider = FutureProvider<List<MapMarkersItem>>((ref) => ref.watch(apiProvider).getMapMarkers());

/// The photos of the cluster that is open, tagged with that cluster's key.
typedef ClusterAssetsState = ({String key, List<TimelineAsset> items});

/// The photos of the cluster that is open, so the viewer can page through
/// them and bulk actions can update the sheet behind it.
class ClusterAssets extends Notifier<ClusterAssetsState?> {
  @override
  ClusterAssetsState? build() => null;

  void show(String key, List<TimelineAsset> items) => state = (key: key, items: items);

  Future<void> bulk(Set<String> ids, String action) async {
    await ref
        .read(apiProvider)
        .postAssetsBulk(
          body: BulkAssetRequest(ids: ids.toList(), action: action),
        );
    final now = state;
    if (now == null) return;
    state = (
      key: now.key,
      items: switch (action) {
        'favorite' => [
          for (final a in now.items)
            if (ids.contains(a.id)) a.copyWith(isFavorite: true) else a,
        ],
        'unfavorite' => [
          for (final a in now.items)
            if (ids.contains(a.id)) a.copyWith(isFavorite: false) else a,
        ],
        _ => [
          for (final a in now.items)
            if (!ids.contains(a.id)) a,
        ],
      },
    );
  }
}

final clusterAssetsProvider = NotifierProvider<ClusterAssets, ClusterAssetsState?>(ClusterAssets.new);

/// The loaded photos of cluster [key]. Another cluster's list reads as null, so
/// a freshly opened sheet never shows the photos of the one before it.
List<TimelineAsset>? clusterItemsFor(ClusterAssetsState? state, String key) => state == null || state.key != key ? null : state.items;

ViewerSource _clusterViewerSource(String key) => ViewerSource(
  id: 'map:$key',
  items: clusterAssetsProvider.select((s) => clusterItemsFor(s, key)),
  bulk: (c, ids, action) async {
    await c.read(clusterAssetsProvider.notifier).bulk(ids, action);
    unawaited(refreshMainTimeline(c));
  },
);

/// At most this many photos are fetched for one cluster's grid: the server has
/// no batch endpoint, so each one is a request.
const clusterAssetLimit = 200;

const _minZoom = 2.0, _maxZoom = 18.0;

/// Your located photos on a map, clustered by screen position.
class MapScreen extends ConsumerStatefulWidget {
  const MapScreen({super.key});

  @override
  ConsumerState<MapScreen> createState() => _MapScreenState();
}

class _MapScreenState extends ConsumerState<MapScreen> {
  final _map = MapController();
  bool _fitted = false;

  void _fit(List<MapMarkersItem> markers) {
    if (_fitted || markers.isEmpty || !mounted) return;
    _fitted = true;
    final points = [for (final m in markers) LatLng(m.lat, m.lon)];
    if (points.length == 1) {
      _map.move(points.first, 13);
      return;
    }
    _map.fitCamera(CameraFit.bounds(bounds: LatLngBounds.fromPoints(points), padding: const EdgeInsets.all(Px.s8), maxZoom: 16));
  }

  void _onCluster(MarkerCluster c, {bool openSheet = false}) {
    final zoom = _map.camera.zoom;
    if (!openSheet && c.spread && zoom < _maxZoom) {
      _map.move(LatLng(c.lat, c.lon), math.min(zoom + 2, _maxZoom));
      return;
    }
    _openSheet(c);
  }

  void _openSheet(MarkerCluster c) {
    showModalBottomSheet<void>(
      context: context,
      useRootNavigator: true,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => _ClusterSheet(cluster: c),
    );
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final cfg = ref.watch(mapConfigProvider);
    return Scaffold(
      appBar: AppBar(title: const Text('Map')),
      body: switch (cfg) {
        AsyncError(:final error) => EmptyState(
          icon: Icons.cloud_off_rounded,
          title: 'Map unavailable',
          message: ApiError.from(error).message,
          action: FilledButton.icon(onPressed: () => ref.invalidate(mapConfigProvider), icon: const Icon(Icons.refresh_rounded), label: const Text('Retry')),
        ),
        AsyncData(:final value) when !value.enabled => const EmptyState(
          icon: Icons.map_outlined,
          title: 'Map is off',
          message: 'Your server has the map turned off. An admin can enable it in settings.',
        ),
        AsyncData(:final value) => _body(value, scheme),
        _ => const Center(child: CircularProgressIndicator()),
      },
    );
  }

  Widget _body(MapConfig cfg, ColorScheme scheme) {
    final markers = ref.watch(mapMarkersProvider);
    final list = markers.value ?? const <MapMarkersItem>[];
    if (list.isNotEmpty) WidgetsBinding.instance.addPostFrameCallback((_) => _fit(list));
    return Stack(
      children: [
        FlutterMap(
          mapController: _map,
          options: MapOptions(
            initialCenter: const LatLng(20, 0),
            initialZoom: 2,
            minZoom: _minZoom,
            maxZoom: _maxZoom,
            backgroundColor: scheme.surfaceContainerLow,
            interactionOptions: const InteractionOptions(flags: InteractiveFlag.all & ~InteractiveFlag.rotate),
          ),
          children: [
            TileLayer(urlTemplate: tileUrlFor(cfg), userAgentPackageName: 'com.chilloutx.photox', maxNativeZoom: 19),
            if (list.isNotEmpty) _ClusterLayer(markers: list, onTap: _onCluster),
          ],
        ),
        Positioned(left: 0, right: 0, bottom: 0, child: _Attribution(text: plainAttribution(cfg.attribution))),
        if (markers.isLoading)
          const Positioned(
            top: Px.s4,
            right: Px.s4,
            child: SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2.4)),
          ),
        if (markers.hasError)
          Positioned(
            top: Px.s4,
            left: Px.s4,
            right: Px.s4,
            child: _Banner(message: ApiError.from(markers.error!).message, onRetry: () => ref.invalidate(mapMarkersProvider)),
          ),
        if (markers.hasValue && list.isEmpty)
          Positioned(
            top: Px.s4,
            left: Px.s4,
            right: Px.s4,
            child: _Banner(message: 'No photos with a location yet.'),
          ),
      ],
    );
  }
}

/// Recomputes the clusters whenever the camera moves: it reads [MapCamera],
/// so flutter_map rebuilds it on every pan and zoom.
class _ClusterLayer extends StatelessWidget {
  const _ClusterLayer({required this.markers, required this.onTap});
  final List<MapMarkersItem> markers;
  final void Function(MarkerCluster cluster, {bool openSheet}) onTap;

  @override
  Widget build(BuildContext context) {
    final camera = MapCamera.of(context);
    final size = camera.nonRotatedSize;
    final clusters = clusterMarkers(
      markers,
      project: (m) => camera.latLngToScreenOffset(LatLng(m.lat, m.lon)),
      viewport: size.width > 0 && size.height > 0 ? Offset.zero & size : null,
    );
    return MarkerLayer(
      markers: [
        for (final c in clusters)
          Marker(
            key: ValueKey(c.newest.id),
            point: LatLng(c.lat, c.lon),
            width: 64,
            height: 64,
            child: _Pin(cluster: c, onTap: () => onTap(c), onLongPress: () => onTap(c, openSheet: true)),
          ),
      ],
    );
  }
}

/// A rounded thumbnail of the newest photo, with a count when it stands for
/// more than one.
class _Pin extends ConsumerWidget {
  const _Pin({required this.cluster, required this.onTap, required this.onLongPress});
  final MarkerCluster cluster;
  final VoidCallback onTap;
  final VoidCallback onLongPress;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final scheme = Theme.of(context).colorScheme;
    final image = NetworkImage(assetImageUrl(ref, cluster.newest.id), headers: ref.read(authHeadersProvider));
    return GestureDetector(
      onTap: onTap,
      onLongPress: onLongPress,
      child: Stack(
        clipBehavior: Clip.none,
        children: [
          Container(
            width: 52,
            height: 52,
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(Px.rSm),
              border: Border.all(color: Colors.white, width: 2),
              boxShadow: const [BoxShadow(color: Colors.black38, blurRadius: 6, offset: Offset(0, 2))],
            ),
            clipBehavior: Clip.antiAlias,
            child: Image(image: image, fit: BoxFit.cover, filterQuality: FilterQuality.medium, gaplessPlayback: true),
          ),
          if (!cluster.single)
            Positioned(
              top: -4,
              right: -6,
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                decoration: BoxDecoration(
                  color: scheme.primary,
                  borderRadius: BorderRadius.circular(Px.rSm),
                  border: Border.all(color: Colors.white, width: 1.5),
                ),
                child: Text(
                  cluster.count > 99 ? '99+' : '${cluster.count}',
                  style: TextStyle(color: scheme.onPrimary, fontSize: 11, fontWeight: FontWeight.w700),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

class _Attribution extends StatelessWidget {
  const _Attribution({required this.text});
  final String text;

  @override
  Widget build(BuildContext context) {
    if (text.isEmpty) return const SizedBox.shrink();
    final scheme = Theme.of(context).colorScheme;
    return IgnorePointer(
      child: Container(
        color: scheme.surface.withValues(alpha: 0.6),
        padding: const EdgeInsets.symmetric(horizontal: Px.s2, vertical: 2),
        child: Text(
          text,
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          textAlign: TextAlign.right,
          style: Theme.of(context).textTheme.labelSmall?.copyWith(color: scheme.onSurfaceVariant),
        ),
      ),
    );
  }
}

class _Banner extends StatelessWidget {
  const _Banner({required this.message, this.onRetry});
  final String message;
  final VoidCallback? onRetry;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Material(
      color: scheme.surfaceContainerHigh.withValues(alpha: 0.95),
      borderRadius: BorderRadius.circular(Px.rMd),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(Px.s4, Px.s2, Px.s2, Px.s2),
        child: Row(
          children: [
            Expanded(
              child: Text(message, style: TextStyle(color: scheme.onSurfaceVariant)),
            ),
            if (onRetry != null) TextButton(onPressed: onRetry, child: const Text('Retry')),
          ],
        ),
      ),
    );
  }
}

/// The photos behind one pin. The markers only carry ids, so each photo is
/// fetched (in small batches, capped at [clusterAssetLimit]).
class _ClusterSheet extends ConsumerStatefulWidget {
  const _ClusterSheet({required this.cluster});
  final MarkerCluster cluster;

  @override
  ConsumerState<_ClusterSheet> createState() => _ClusterSheetState();
}

class _ClusterSheetState extends ConsumerState<_ClusterSheet> {
  late final List<MapMarkersItem> _ids = widget.cluster.items.take(clusterAssetLimit).toList();
  String? _error;
  bool _loading = true;

  String get _key => '${widget.cluster.newest.id}:${widget.cluster.count}';

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    final api = ref.read(apiProvider);
    final out = <TimelineAsset>[];
    try {
      for (var i = 0; i < _ids.length; i += 8) {
        final chunk = _ids.sublist(i, math.min(i + 8, _ids.length));
        final details = await Future.wait(chunk.map((m) => api.getAssetsById(m.id)));
        out.addAll(details.map(_toTimeline));
        if (!mounted) return;
        ref.read(clusterAssetsProvider.notifier).show(_key, List.of(out));
        setState(() {});
      }
      if (!mounted) return;
      setState(() => _loading = false);
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _error = ApiError.from(e).message;
      });
    }
  }

  void _openViewer(TimelineAsset a) => openViewerFor(context, source: _clusterViewerSource(_key), assetId: a.id);

  @override
  Widget build(BuildContext context) {
    final items = clusterItemsFor(ref.watch(clusterAssetsProvider), _key) ?? const <TimelineAsset>[];
    final t = Theme.of(context).textTheme;
    final n = widget.cluster.count;
    return SizedBox(
      height: MediaQuery.sizeOf(context).height * 0.85,
      child: CustomScrollView(
        slivers: [
          SliverToBoxAdapter(
            child: Padding(
              padding: const EdgeInsets.fromLTRB(Px.s4, 0, Px.s4, Px.s3),
              child: Text(n == 1 ? '1 photo here' : '$n photos here', style: t.titleMedium),
            ),
          ),
          if (_error != null && items.isEmpty)
            SliverFillRemaining(
              hasScrollBody: false,
              child: EmptyState(
                icon: Icons.cloud_off_rounded,
                title: 'Could not load',
                message: _error!,
                action: FilledButton.icon(onPressed: _load, icon: const Icon(Icons.refresh_rounded), label: const Text('Retry')),
              ),
            )
          else ...[
            SliverPadding(
              padding: const EdgeInsets.symmetric(horizontal: Px.gridGap),
              sliver: AssetGrid(items: items, sourceId: 'map:$_key', onTap: _openViewer),
            ),
            if (_loading)
              const SliverToBoxAdapter(
                child: Padding(
                  padding: EdgeInsets.all(Px.s4),
                  child: Center(child: CircularProgressIndicator()),
                ),
              ),
            if (n > clusterAssetLimit)
              SliverToBoxAdapter(
                child: Padding(
                  padding: const EdgeInsets.all(Px.s4),
                  child: Text('Showing the newest $clusterAssetLimit of $n. Zoom in for the rest.', style: t.bodySmall),
                ),
              ),
          ],
          const SliverToBoxAdapter(child: SizedBox(height: Px.s6)),
        ],
      ),
    );
  }
}

TimelineAsset _toTimeline(AssetDetail d) => TimelineAsset(
  id: d.id,
  type: d.type,
  status: d.status,
  width: d.width,
  height: d.height,
  takenAt: d.takenAt,
  durationMs: d.durationMs,
  isFavorite: d.isFavorite,
  thumbhash: d.thumbhash,
  deletedAt: d.deletedAt,
  ownerId: d.ownerId,
  livePhotoVideoId: d.livePhotoVideoId,
  editedAt: d.editedAt,
);
