import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../api/api_error.dart';
import '../../api/models.g.dart';
import '../../core/format.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../people/asset_people.dart';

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
        final taken = DateTime.tryParse(d.takenAt)?.toLocal();
        final (day, time) = taken == null ? ('Unknown date', '') : fullDate(taken);
        final dims = d.width != null && d.height != null ? '${d.width!.toInt()} x ${d.height!.toInt()}' : null;
        final mp = d.width != null && d.height != null ? megapixels(d.width!, d.height!) : null;
        final camera = [d.cameraMake, d.cameraModel].whereType<String>().where((s) => s.trim().isNotEmpty).join(' ');
        final exposure = [
          if (d.fNumber != null) 'f/${_num(d.fNumber!)}',
          if (d.exposureTime != null) '${d.exposureTime} s',
          if (d.focalLength != null) '${_num(d.focalLength!)} mm',
          if (d.iso != null) 'ISO ${d.iso!.toInt()}',
        ].join('  ·  ');
        final place = [d.city, d.state, d.country].whereType<String>().where((s) => s.isNotEmpty).join(', ');
        final hasGps = d.latitude != null && d.longitude != null;
        return ListView(
          controller: scroll,
          padding: const EdgeInsets.fromLTRB(Px.s2, 0, Px.s2, Px.s8),
          children: [
            if (d.description != null && d.description!.isNotEmpty)
              Padding(
                padding: const EdgeInsets.fromLTRB(Px.s4, 0, Px.s4, Px.s3),
                child: Text(d.description!, style: t.bodyLarge),
              ),
            _Row(icon: Icons.calendar_today_rounded, title: day, subtitle: time),
            _Row(
              icon: d.type == 'video' ? Icons.videocam_outlined : Icons.image_outlined,
              title: d.originalFilename,
              subtitle: [
                ?mp,
                if (dims != null && (mp?.contains('MP') ?? false)) dims,
                bytes(d.sizeBytes),
                if (d.durationMs != null) duration(d.durationMs!),
              ].join('  ·  '),
            ),
            if (camera.isNotEmpty || exposure.isNotEmpty)
              _Row(
                icon: Icons.camera_outlined,
                title: camera.isEmpty ? 'Camera' : camera,
                subtitle: [?lensLabel(d.lensModel, d.cameraModel), if (exposure.isNotEmpty) exposure].join('\n'),
              ),
            if (place.isNotEmpty || hasGps)
              _Row(
                icon: Icons.place_outlined,
                title: place.isEmpty ? 'Location' : place,
                subtitle: hasGps ? '${d.latitude!.toStringAsFixed(5)}, ${d.longitude!.toStringAsFixed(5)}' : '',
                onTap: hasGps
                    ? () => launchUrl(Uri.parse('https://www.openstreetmap.org/?mlat=${d.latitude}&mlon=${d.longitude}#map=15/${d.latitude}/${d.longitude}'))
                    : null,
              ),
            if (!d.owned)
              _Row(
                icon: Icons.person_outline_rounded,
                title: 'Shared by ${d.ownerName}',
                subtitle: d.fromPartner ? 'From your Duo partner' : 'From a shared album',
              ),
            if (d.owned) AssetPeople(assetId: d.id),
            if (d.albums.isNotEmpty)
              Padding(
                padding: const EdgeInsets.fromLTRB(Px.s4, Px.s4, Px.s4, 0),
                child: Wrap(
                  spacing: Px.s2,
                  runSpacing: Px.s2,
                  children: [for (final a in d.albums) Chip(avatar: const Icon(Icons.photo_album_outlined, size: 18), label: Text(a.title))],
                ),
              ),
          ],
        );
      },
    );
  }

  static String _num(double v) => v == v.roundToDouble() ? v.toInt().toString() : v.toStringAsFixed(1);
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
    title: Text(title, style: const TextStyle(fontWeight: FontWeight.w600)),
    subtitle: subtitle.isEmpty ? null : Text(subtitle),
    onTap: onTap,
    trailing: onTap == null ? null : const Icon(Icons.open_in_new_rounded, size: 18),
  );
}
