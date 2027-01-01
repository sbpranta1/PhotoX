import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../api/api_error.dart';
import '../../api/models.g.dart';
import 'animation_screen.dart';
import 'collage_screen.dart';
import 'create_api.dart';
import 'create_progress_screen.dart';
import 'movie_screen.dart';
import 'remix_screen.dart';

const cinematicColors = [Color(0xFF34D399), Color(0xFF059669)];

/// Why [kind] can't be made now, or null when it can. [o] is null while
/// the options are still loading (then everything is allowed to try).
String? createBlocker(String kind, CreateOptions? o) {
  if (o == null || kind == 'album') return null;
  if (!o.enabled) return 'Creations are switched off on this server';
  if (kind == 'cinematic' && !o.ai.ready) {
    if (o.ai.downloading) return 'Cinematic photos are getting ready: your server is downloading the AI models';
    return 'Cinematic photos need AI creations. An admin can switch them on in the server settings.';
  }
  if (kind == 'remix' && !o.styles.any((s) => s.available)) return 'No remix styles can be made right now';
  return null;
}

/// Runs the Create flow for [kind]: 'collage', 'movie', 'animation',
/// 'cinematic' or 'remix'.
Future<void> startCreate(BuildContext context, WidgetRef ref, String kind) async {
  final messenger = ScaffoldMessenger.of(context);
  void say(String m) => messenger
    ..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(content: Text(m)));
  CreateOptions o;
  try {
    o = await ref.read(createOptionsProvider.future);
  } catch (e) {
    say(ApiError.from(e).message);
    return;
  }
  if (!context.mounted) return;
  if (createBlocker(kind, o) != null) {
    // An admin may have changed something since the tab loaded: ask again.
    ref.invalidate(createOptionsProvider);
    try {
      o = await ref.read(createOptionsProvider.future);
    } catch (_) {}
    if (!context.mounted) return;
    final blocked = createBlocker(kind, o);
    if (blocked != null) return say(blocked);
  }
  final nav = Navigator.of(context, rootNavigator: true);
  Route<void> page(Widget w) => MaterialPageRoute(fullscreenDialog: true, builder: (_) => w);
  switch (kind) {
    case 'collage':
      final l = o.limits.collage;
      final ids = await pickPhotos(context, title: 'Collage', min: l.min.toInt(), max: l.max.toInt());
      if (ids == null || !context.mounted) return;
      await nav.push(page(CollageScreen(assetIds: ids, options: o)));
    case 'movie':
      await nav.push(page(MovieScreen(options: o)));
    case 'animation':
      await nav.push(page(AnimationScreen(options: o)));
    case 'cinematic':
      final ids = await pickPhotos(context, title: 'Cinematic photo', max: 1, label: 'Create');
      if (ids == null || ids.isEmpty || !context.mounted) return;
      final id = ids.first;
      await runCreation(
        context,
        noun: 'cinematic photo',
        icon: Icons.view_in_ar_rounded,
        colors: cinematicColors,
        start: (api) async => (await api.postCreateCinematic(
          body: PostCreateCinematicBody(assetId: id, tzOffsetMin: tzOffsetNow()),
        )).jobId,
      );
    case 'remix':
      final ids = await pickPhotos(context, title: 'Remix', max: 1);
      if (ids == null || ids.isEmpty || !context.mounted) return;
      await nav.push(page(RemixScreen(assetId: ids.first, options: o)));
  }
}
