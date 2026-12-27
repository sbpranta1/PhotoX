import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../api/api_error.dart';
import '../../api/models.g.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../albums/album_widgets.dart' show confirm, promptText;
import 'people_controller.dart';
import 'people_screen.dart';

/// "People in this photo" for the info sheet: one chip per face, tapping a
/// named one opens that person. Nothing is shown while face grouping is off.
class AssetPeople extends ConsumerWidget {
  const AssetPeople({super.key, required this.assetId});
  final String assetId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final enabled = ref.watch(peopleProvider(true)).value?.enabled ?? false;
    final faces = ref.watch(assetFacesProvider(assetId)).value ?? const <AssetFace>[];
    if (!enabled || faces.isEmpty) return const SizedBox.shrink();
    final t = Theme.of(context).textTheme;
    return Padding(
      padding: const EdgeInsets.fromLTRB(Px.s4, Px.s4, Px.s4, 0),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text('People in this photo', style: t.titleSmall),
          const SizedBox(height: Px.s2),
          Wrap(
            spacing: Px.s2,
            runSpacing: Px.s2,
            children: [for (final f in faces) _FaceChip(assetId: assetId, face: f)],
          ),
        ],
      ),
    );
  }
}

class _FaceChip extends ConsumerWidget {
  const _FaceChip({required this.assetId, required this.face});
  final String assetId;
  final AssetFace face;

  Future<void> _remove(BuildContext context, WidgetRef ref) async {
    final yes = await confirm(
      context,
      title: 'Not them?',
      message: 'The face is taken out of this person and will not be put back automatically.',
      action: 'Remove',
    );
    if (!yes || !context.mounted) return;
    try {
      await ref.read(apiProvider).deleteFacesByIdPerson(face.id);
      ref.invalidate(assetFacesProvider(assetId));
      invalidatePeople(ref);
    } catch (e) {
      if (!context.mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(ApiError.from(e).message)));
    }
  }

  Future<void> _assign(BuildContext context, WidgetRef ref) async {
    final people = (await ref.read(peopleProvider(true).future)).people;
    if (!context.mounted) return;
    final choice = await showModalBottomSheet<Object>(
      context: context,
      showDragHandle: true,
      isScrollControlled: true,
      builder: (context) => SafeArea(
        child: ListView(
          shrinkWrap: true,
          children: [
            ListTile(title: Text('Who is this?', style: Theme.of(context).textTheme.titleMedium)),
            ListTile(leading: const Icon(Icons.person_add_rounded), title: const Text('Someone new'), onTap: () => Navigator.pop(context, true)),
            for (final p in people)
              ListTile(
                leading: PersonAvatar(person: p, size: 40),
                title: Text(p.name ?? 'Unnamed person'),
                subtitle: Text('${p.photoCount.toInt()} photos'),
                onTap: () => Navigator.pop(context, p),
              ),
          ],
        ),
      ),
    );
    if (choice == null || !context.mounted) return;
    FaceAssign? body;
    if (choice is Person) {
      body = FaceAssign(personId: choice.id, name: null);
    } else {
      final name = await promptText(context, title: 'New person', action: 'Add', label: 'Name');
      if (name == null || !context.mounted) return;
      body = FaceAssign(personId: null, name: name);
    }
    try {
      await ref.read(apiProvider).putFacesByIdPerson(face.id, body: body);
      ref.invalidate(assetFacesProvider(assetId));
      invalidatePeople(ref);
    } catch (e) {
      if (!context.mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(ApiError.from(e).message)));
    }
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final scheme = Theme.of(context).colorScheme;
    final personId = face.personId;
    final avatar = CircleAvatar(
      radius: 14,
      backgroundColor: scheme.surfaceContainerHighest,
      foregroundImage: NetworkImage(ref.read(apiProvider).getFacesByIdThumbnailUrl(face.id).toString(), headers: ref.read(authHeadersProvider)),
      child: Icon(Icons.person_rounded, size: 16, color: scheme.onSurfaceVariant),
    );
    if (personId == null) {
      return ActionChip(avatar: avatar, label: const Text('Who is this?'), onPressed: () => _assign(context, ref));
    }
    return InputChip(
      avatar: avatar,
      label: Text(face.personName ?? 'Unnamed'),
      onPressed: () => context.push('/search/people/$personId'),
      onDeleted: () => _remove(context, ref),
      deleteIcon: const Icon(Icons.person_remove_rounded, size: 18),
      deleteButtonTooltipMessage: 'Not them',
    );
  }
}
