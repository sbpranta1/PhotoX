import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../api/api_error.dart';
import '../../api/models.g.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../timeline/timeline_parts.dart' show EmptyState;
import 'people_controller.dart';

/// The round face of one person, or a silhouette while nobody has a cover yet.
class PersonAvatar extends ConsumerWidget {
  const PersonAvatar({super.key, required this.person, this.size = 64});
  final Person person;
  final double size;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final scheme = Theme.of(context).colorScheme;
    final faceId = person.coverFaceId;
    return Container(
      width: size,
      height: size,
      clipBehavior: Clip.antiAlias,
      decoration: BoxDecoration(color: scheme.surfaceContainerHighest, shape: BoxShape.circle),
      child: faceId == null
          ? Icon(Icons.person_rounded, size: size * 0.6, color: scheme.onSurfaceVariant)
          : Image(
              image: NetworkImage(ref.read(apiProvider).getFacesByIdThumbnailUrl(faceId).toString(), headers: ref.read(authHeadersProvider)),
              fit: BoxFit.cover,
              gaplessPlayback: true,
              errorBuilder: (context, _, _) => Icon(Icons.person_rounded, size: size * 0.6, color: scheme.onSurfaceVariant),
            ),
    );
  }
}

/// Face, then name (or an invitation to add one) and how many photos.
class PersonTile extends StatelessWidget {
  const PersonTile({super.key, required this.person, required this.onTap, this.size = 72});
  final Person person;
  final VoidCallback onTap;
  final double size;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final t = Theme.of(context).textTheme;
    final named = person.name != null && person.name!.isNotEmpty;
    return SizedBox(
      width: size + 24,
      child: InkWell(
        borderRadius: BorderRadius.circular(Px.rXl),
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.symmetric(vertical: Px.s2, horizontal: Px.s1),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Stack(
                alignment: Alignment.bottomCenter,
                children: [
                  PersonAvatar(person: person, size: size),
                  if (person.isHidden)
                    Container(
                      width: size,
                      padding: const EdgeInsets.symmetric(vertical: 1),
                      color: Colors.black54,
                      child: const Icon(Icons.visibility_off_rounded, size: 12, color: Colors.white),
                    ),
                ],
              ),
              const SizedBox(height: Px.s2),
              Text(
                named ? person.name! : 'Add a name',
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                textAlign: TextAlign.center,
                style: named ? t.bodySmall?.copyWith(fontWeight: FontWeight.w600) : t.bodySmall?.copyWith(color: scheme.primary),
              ),
              Text('${person.photoCount.toInt()}', maxLines: 1, style: t.labelSmall?.copyWith(color: scheme.onSurfaceVariant)),
            ],
          ),
        ),
      ),
    );
  }
}

/// The "People" strip for the Search tab. Shows nothing at all while face
/// grouping is off, so the screen looks no different on a server without it.
class PeopleStrip extends ConsumerWidget {
  const PeopleStrip({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final people = ref.watch(peopleProvider(false)).value;
    if (people == null || !people.enabled || people.people.isEmpty) {
      return const SizedBox.shrink();
    }
    final t = Theme.of(context).textTheme;
    final shown = people.people.take(20).toList();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(Px.s4, Px.s4, Px.s2, Px.s1),
          child: Row(
            children: [
              Expanded(child: Text('People', style: t.titleMedium)),
              if (people.people.length > shown.length || people.people.length > 8)
                TextButton(onPressed: () => context.push('/search/people'), child: const Text('See all')),
            ],
          ),
        ),
        SizedBox(
          height: 132,
          child: ListView.builder(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.symmetric(horizontal: Px.s3),
            itemCount: shown.length,
            itemBuilder: (context, i) => PersonTile(key: ValueKey(shown[i].id), person: shown[i], onTap: () => context.push('/search/people/${shown[i].id}')),
          ),
        ),
      ],
    );
  }
}

/// Everybody found in your photos.
class PeopleScreen extends ConsumerStatefulWidget {
  const PeopleScreen({super.key});

  @override
  ConsumerState<PeopleScreen> createState() => _PeopleScreenState();
}

class _PeopleScreenState extends ConsumerState<PeopleScreen> {
  bool _showHidden = false;

  @override
  Widget build(BuildContext context) {
    final async = ref.watch(peopleProvider(_showHidden));
    final hidden = (ref.watch(peopleProvider(true)).value?.people ?? []).where((p) => p.isHidden).length;
    return Scaffold(
      appBar: AppBar(
        title: const Text('People'),
        actions: [
          if (hidden > 0 || _showHidden)
            IconButton(
              tooltip: _showHidden ? 'Hide hidden people' : 'Show hidden people',
              icon: Icon(_showHidden ? Icons.visibility_rounded : Icons.visibility_off_rounded),
              onPressed: () => setState(() => _showHidden = !_showHidden),
            ),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: () async => ref.invalidate(peopleProvider),
        child: switch (async) {
          AsyncError(:final error) => EmptyState(
            icon: Icons.cloud_off_rounded,
            title: 'Could not load people',
            message: ApiError.from(error).message,
            action: FilledButton.icon(onPressed: () => ref.invalidate(peopleProvider), icon: const Icon(Icons.refresh_rounded), label: const Text('Retry')),
          ),
          AsyncData(:final value) when !value.enabled => const EmptyState(
            icon: Icons.group_outlined,
            title: 'Face grouping is off',
            message: 'Photos can be grouped by who is in them, all on your own server. Ask whoever runs it to switch it on in the admin settings.',
          ),
          AsyncData(:final value) when value.people.isEmpty => const EmptyState(
            icon: Icons.group_outlined,
            title: 'No people yet',
            message: 'Faces are found as photos are looked through. Come back once a few more have been added.',
          ),
          AsyncData(:final value) => GridView.builder(
            padding: const EdgeInsets.fromLTRB(Px.s3, Px.s2, Px.s3, Px.s10),
            gridDelegate: const SliverGridDelegateWithMaxCrossAxisExtent(maxCrossAxisExtent: 120, childAspectRatio: 0.78, mainAxisSpacing: Px.s2),
            itemCount: value.people.length,
            itemBuilder: (context, i) => PersonTile(
              key: ValueKey(value.people[i].id),
              person: value.people[i],
              size: 84,
              onTap: () => context.push('/search/people/${value.people[i].id}'),
            ),
          ),
          _ => const Center(child: CircularProgressIndicator()),
        },
      ),
    );
  }
}
