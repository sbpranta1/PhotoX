import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../api/models.g.dart';
import '../../core/session.dart';
import '../search/search_controller.dart' show refreshMainTimeline;
import '../timeline/timeline_controller.dart';
import '../timeline/timeline_view.dart';
import '../viewer/viewer_screen.dart';
import '../../widgets/px_image.dart';

/// What the server can make right now: templates, styles, moods, limits and
/// whether the AI models are ready.
final createOptionsProvider = FutureProvider.autoDispose<CreateOptions>((ref) => ref.watch(apiProvider).getCreateOptions());

/// Movie topics (people, places, things, last month) and bursts for animations.
final createSuggestionsProvider = FutureProvider.autoDispose<CreateSuggestions>((ref) => ref.watch(apiProvider).getCreateSuggestions());

/// A photo's server image by id (covers and previews in the Create flows).
ImageProvider createImage(WidgetRef ref, String id, {String size = 'thumb'}) =>
    NetworkImage(assetImageUrl(ref, id, size: size), headers: ref.read(authHeadersProvider));

/// Your UTC offset, which the server uses for the file name and date.
int tzOffsetNow() => DateTime.now().timeZoneOffset.inMinutes;

/// The collage layouts for [count] photos.
List<CollageTemplate> templatesFor(CreateOptions o, int count) => [
  for (final t in o.templates)
    if (t.count == count) t,
];

/// Opens the photo grid in pick mode and returns the ids picked, oldest
/// first (the order they were taken in), or null when cancelled.
Future<List<String>?> pickPhotos(BuildContext context, {required String title, int min = 1, int? max, String label = 'Next'}) {
  return Navigator.of(context, rootNavigator: true).push<List<String>>(
    MaterialPageRoute(
      fullscreenDialog: true,
      builder: (c) => Consumer(
        builder: (c, ref, _) => Scaffold(
          body: TimelineView(
            title: title,
            pickMin: min,
            pickMax: max,
            pickPhotosOnly: true,
            pick: (
              label: label,
              onDone: (ids) async {
                final order = ref.read(timelineProvider(timelineMain)).value?.indexOf ?? const <String, int>{};
                // The grid is newest first; stories read better oldest first.
                final list = ids.toList()..sort((a, b) => (order[b] ?? -1).compareTo(order[a] ?? -1));
                Navigator.pop(c, list);
              },
            ),
          ),
        ),
      ),
    ),
  );
}

/// A new creation, for the viewer that opens on it when it is done.
class CreationResult extends Notifier<List<TimelineAsset>> {
  CreationResult(this.id);
  final String id;

  @override
  List<TimelineAsset> build() => const [];

  void show(TimelineAsset a) => state = [a];
  void clear() => state = const [];
}

final creationResultProvider = NotifierProvider.family<CreationResult, List<TimelineAsset>, String>(CreationResult.new);

/// The grid row for a freshly made item.
TimelineAsset timelineAssetOf(AssetDetail d) => TimelineAsset(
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
  editedAt: d.editedAt,
);

/// The viewer over one new creation. Actions apply through the main
/// timeline; moving it away (trash, archive, locked) closes the viewer.
ViewerSource creationViewerSource(String id) => ViewerSource(
  id: 'create:$id',
  items: creationResultProvider(id),
  bulk: (c, ids, action) async {
    await c.read(timelineProvider(timelineMain).notifier).bulk(ids, action);
    if (const {'trash', 'archive', 'lock', 'delete'}.contains(action)) {
      c.read(creationResultProvider(id).notifier).clear();
    } else if (action == 'favorite' || action == 'unfavorite') {
      final d = await c.read(apiProvider).getAssetsById(id);
      c.read(creationResultProvider(id).notifier).show(timelineAssetOf(d));
    }
    await refreshMainTimeline(c);
  },
);
