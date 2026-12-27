import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../api/models.g.dart';
import '../../core/session.dart';
import '../search/search_controller.dart' show refreshMainTimeline;
import '../timeline/timeline_controller.dart';
import '../viewer/viewer_screen.dart';

/// Today as the server wants it ('YYYY-MM-DD', local): it seeds the picks, so
/// the carousel stays the same all day and changes overnight.
String localDate([DateTime? now]) {
  final d = now ?? DateTime.now();
  return '${d.year.toString().padLeft(4, '0')}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';
}

/// The memories carousel above the Photos timeline. An error is not worth a
/// message here: the strip simply stays hidden.
class MemoriesController extends AsyncNotifier<List<MemoryCard>> {
  @override
  Future<List<MemoryCard>> build() => ref.watch(apiProvider).getMemoriesFeed(date: localDate());

  Future<void> refresh() async {
    final list = await ref.read(apiProvider).getMemoriesFeed(date: localDate());
    if (ref.mounted) state = AsyncData(list);
  }
}

final memoriesProvider = AsyncNotifierProvider<MemoriesController, List<MemoryCard>>(MemoriesController.new);

/// The photos of one memory, for the viewer a story hands off to.
List<TimelineAsset>? _itemsOf(List<MemoryCard>? cards, String cardId) {
  for (final c in cards ?? const <MemoryCard>[]) {
    if (c.id == cardId) return c.items;
  }
  return null;
}

/// Lets 'Open in viewer' page through the memory with the normal viewer and
/// its actions; edits land on the main timeline too.
ViewerSource storyViewerSource(String cardId) => ViewerSource(
  id: 'memory:$cardId',
  items: memoriesProvider.select<List<TimelineAsset>?>((s) => _itemsOf(s.value, cardId)),
  bulk: (c, ids, action) async {
    await c.read(timelineProvider(timelineMain).notifier).bulk(ids, action);
    await refreshMainTimeline(c);
    await c.read(memoriesProvider.notifier).refresh();
  },
  refresh: (c) => c.read(memoriesProvider.notifier).refresh(),
);
