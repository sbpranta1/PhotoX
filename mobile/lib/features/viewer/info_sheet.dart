import 'package:flutter_map/flutter_map.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:latlong2/latlong.dart';
import 'package:material_ui/material_ui.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../api/api_error.dart';
import '../../api/models.g.dart';
import '../../core/format.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/px_image.dart';
import '../map/cluster.dart' show plainAttribution, tileUrlFor;
import '../map/map_screen.dart' show mapConfigProvider;
import '../people/asset_people.dart';
import 'info_format.dart';

final assetDetailProvider = FutureProvider.autoDispose.family<AssetDetail, String>((ref, id) => ref.watch(apiProvider).getAssetsById(id));

Future<void> showInfoSheet(BuildContext context, String assetId) => showModalBottomSheet<void>(
  context: context,
  useRootNavigator: true,
  isScrollControlled: true,
  useSafeArea: true,
  showDragHandle: true,
  builder: (context) => DraggableScrollableSheet(
    expand: false,
    initialChildSize: 0.55,
    minChildSize: 0.3,
    maxChildSize: 0.92,
    builder: (context, scroll) => InfoSheet(assetId: assetId, scroll: scroll),
  ),
);

/// Laid out like Google Photos: description, the albums it is in, then the
/// details (date, camera, file, upload, storage, place) and a small map.
class InfoSheet extends ConsumerWidget {
  const InfoSheet({super.key, required this.assetId, this.scroll});
  final String assetId;
  final ScrollController? scroll;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final detail = ref.watch(assetDetailProvider(assetId));
    final t = Theme.of(context).textTheme;
    final scheme = Theme.of(context).colorScheme;
    return detail.when(
      loading: () => const Padding(
        padding: EdgeInsets.all(Px.s10),
        child: Center(child: CircularProgressIndicator()),
      ),
      error: (e, _) => Padding(
        padding: const EdgeInsets.all(Px.s6),
        child: Text(ApiError.from(e).message, style: t.bodyLarge?.copyWith(color: scheme.error)),
      ),
      data: (d) {
        final taken = DateTime.tryParse(d.takenAt);
        final (day, time) = taken == null ? ('Unknown date', '') : infoDate(taken, d.tzOffsetMin);
        final camera = cameraName(d.cameraMake, d.cameraModel);
        final exposure = exposureLine(fNumber: d.fNumber, exposureTime: d.exposureTime, focalLength: d.focalLength, iso: d.iso);
        final res = d.width != null && d.height != null ? '${d.width!.toInt()} × ${d.height!.toInt()}' : null;
        final file = d.type == 'video'
            ? [?res, if (d.fps != null) '${d.fps!.round()} fps', if (d.durationMs != null) duration(d.durationMs!)]
            : [if (d.width != null && d.height != null) megapixelsShort(d.width!, d.height!), ?res, if (d.livePhotoVideoId != null) 'Live Photo'];
        final place = [d.city, d.state, d.country].whereType<String>().where((s) => s.isNotEmpty).join(', ');
        final hasGps = d.latitude != null && d.longitude != null;
        final osm = hasGps ? Uri.parse('https://www.openstreetmap.org/?mlat=${d.latitude}&mlon=${d.longitude}#map=15/${d.latitude}/${d.longitude}') : null;
        final added = DateTime.tryParse(d.createdAt)?.toLocal();
        return ListView(
          controller: scroll,
          padding: const EdgeInsets.fromLTRB(Px.s2, 0, Px.s2, Px.s8),
          children: [
            if (d.description != null && d.description!.isNotEmpty)
              Padding(
                padding: const EdgeInsets.fromLTRB(Px.s4, 0, Px.s4, Px.s3),
                child: Text(d.description!, style: t.bodyLarge),
              ),
            if (d.albums.isNotEmpty) ...[
              _Heading('Albums'),
              for (final al in d.albums)
                ListTile(
                  leading: ClipRRect(
                    borderRadius: BorderRadius.circular(8),
                    child: SizedBox.square(
                      dimension: 48,
                      child: al.coverAssetId == null
                          ? ColoredBox(color: scheme.surfaceContainerHighest)
                          : Image(
                              image: NetworkImage(assetImageUrl(ref, al.coverAssetId!), headers: ref.read(authHeadersProvider)),
                              fit: BoxFit.cover,
                              errorBuilder: (_, _, _) => ColoredBox(color: scheme.surfaceContainerHighest),
                            ),
                    ),
                  ),
                  title: Text(al.title.isEmpty ? 'Untitled album' : al.title, maxLines: 1, overflow: TextOverflow.ellipsis),
                  subtitle: Text([itemCount(al.assetCount.toInt()), ?dateRange(al.startDate, al.endDate)].join(' · ')),
                  onTap: () {
                    final router = GoRouter.of(context);
                    Navigator.of(context).pop();
                    router.push('/albums/${al.id}');
                  },
                ),
            ],
            _Heading('Details'),
            _Row(icon: Icons.calendar_today_outlined, title: day, subtitle: time),
            if (!d.owned)
              _Row(
                icon: Icons.person_outline_rounded,
                title: 'Shared by ${d.ownerName}',
                subtitle: d.fromPartner ? 'From your Duo partner' : 'From a shared album',
              ),
            if (camera.isNotEmpty || exposure.isNotEmpty)
              _Row(icon: Icons.camera_outlined, title: camera.isEmpty ? 'Camera' : camera, subtitle: exposure),
            _Row(
              icon: d.type == 'video' ? Icons.videocam_outlined : Icons.image_outlined,
              title: d.originalFilename,
              subtitle: file.join('  '),
            ),
            if (added != null) _Row(icon: Icons.file_upload_outlined, title: 'Uploaded ${shortDate(added)}', subtitle: clock(added)),
            _Row(icon: Icons.storage_rounded, title: 'On your server (${bytes(d.sizeBytes)})', subtitle: 'Original quality'),
            if (place.isNotEmpty || hasGps)
              _Row(
                icon: Icons.place_outlined,
                title: place.isEmpty ? 'Location' : place,
                subtitle: hasGps ? '${d.latitude!.toStringAsFixed(5)}, ${d.longitude!.toStringAsFixed(5)}' : '',
                onTap: osm == null ? null : () => launchUrl(osm),
              ),
            if (hasGps && osm != null) _MiniMap(point: LatLng(d.latitude!, d.longitude!), onTap: () => launchUrl(osm)),
            if (d.owned) AssetPeople(assetId: d.id),
          ],
        );
      },
    );
  }
}

class _Heading extends StatelessWidget {
  const _Heading(this.text);
  final String text;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.fromLTRB(Px.s4, Px.s3, Px.s4, Px.s1),
    child: Text(text, style: Theme.of(context).textTheme.titleSmall),
  );
}

class _Row extends StatelessWidget {
  const _Row({required this.icon, required this.title, required this.subtitle, this.onTap});
  final IconData icon;
  final String title;
  final String subtitle;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) => ListTile(
    leading: Icon(icon),
    title: Text(title),
    subtitle: subtitle.isEmpty ? null : Text(subtitle),
    onTap: onTap,
  );
}

/// A still map with a pin, on the same tiles as the Map tab. Hidden when an
/// admin turned the map off or the config cannot load.
class _MiniMap extends ConsumerWidget {
  const _MiniMap({required this.point, required this.onTap});
  final LatLng point;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final cfg = ref.watch(mapConfigProvider).value;
    if (cfg == null || !cfg.enabled) return const SizedBox.shrink();
    final scheme = Theme.of(context).colorScheme;
    return Padding(
      padding: const EdgeInsets.fromLTRB(Px.s4, Px.s1, Px.s4, Px.s3),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(Px.s3),
        child: SizedBox(
          height: 180,
          child: Stack(
            children: [
              FlutterMap(
                options: MapOptions(
                  initialCenter: point,
                  initialZoom: 12,
                  backgroundColor: scheme.surfaceContainerLow,
                  interactionOptions: const InteractionOptions(flags: InteractiveFlag.none),
                  onTap: (_, _) => onTap(),
                ),
                children: [
                  TileLayer(urlTemplate: tileUrlFor(cfg), userAgentPackageName: 'com.chilloutx.photox', maxNativeZoom: 19),
                  MarkerLayer(
                    markers: [
                      Marker(
                        point: point,
                        width: 36,
                        height: 36,
                        alignment: Alignment.topCenter,
                        child: const Icon(Icons.location_on, color: Color(0xFFEA4335), size: 36),
                      ),
                    ],
                  ),
                ],
              ),
              Positioned(
                right: 0,
                bottom: 0,
                child: ColoredBox(
                  color: Colors.white.withValues(alpha: 0.75),
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 1),
                    child: Text(plainAttribution(cfg.attribution), style: const TextStyle(fontSize: 9, color: Colors.black87)),
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
