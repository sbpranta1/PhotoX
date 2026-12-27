import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../api/api_error.dart';
import '../../api/models.g.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/asset_grid.dart';
import '../albums/album_widgets.dart' show confirm, promptText;
import '../timeline/timeline_parts.dart' show EmptyState;
import '../viewer/viewer_screen.dart';
import 'people_controller.dart';
import 'people_screen.dart';

/// One person: their face, their name (tap to change it) and their photos.
class PersonScreen extends ConsumerStatefulWidget {
  const PersonScreen({super.key, required this.id});
  final String id;

  @override
  ConsumerState<PersonScreen> createState() => _PersonScreenState();
}

class _PersonScreenState extends ConsumerState<PersonScreen> {
  bool _onScroll(ScrollNotification n) {
    if (n.metrics.axis != Axis.vertical) return false;
    final m = n.metrics;
    if (m.hasContentDimensions && m.pixels > m.maxScrollExtent - 1200) {
      ref.read(personAssetsProvider(widget.id).notifier).loadMore();
    }
    return false;
  }

  Future<void> _save(Person p, {String? name, bool? isHidden}) async {
    try {
      await ref
          .read(apiProvider)
          .patchPeopleById(
            p.id,
            body: PersonPatch(name: name, isHidden: isHidden),
          );
      if (!mounted) return;
      invalidatePeople(ref);
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(ApiError.from(e).message)));
    }
  }

  Future<void> _rename(Person p) async {
    final value = await promptText(context, title: 'Who is this?', initial: p.name ?? '', label: 'Name');
    if (value == null) return;
    await _save(p, name: value);
  }

  Future<void> _hide(Person p) async {
    if (!p.isHidden) {
      final yes = await confirm(
        context,
        title: 'Hide this person?',
        message: 'They stop showing in People. Their photos stay exactly where they are.',
        action: 'Hide',
      );
      if (!yes || !mounted) return;
    }
    await _save(p, isHidden: !p.isHidden);
  }

  Future<void> _merge(Person from) async {
    final people = await ref.read(peopleProvider(true).future);
    if (!mounted) return;
    final others = people.people.where((p) => p.id != from.id).toList();
    if (others.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('There is nobody else to merge with yet.')));
      return;
    }
    final into = await showModalBottomSheet<Person>(
      context: context,
      showDragHandle: true,
      isScrollControlled: true,
      builder: (context) => SafeArea(
        child: ListView(
          shrinkWrap: true,
          children: [
            ListTile(
              title: Text('Merge ${from.name ?? 'this person'} with…', style: Theme.of(context).textTheme.titleMedium),
              subtitle: const Text('The faces move across and this person goes away.'),
            ),
            for (final p in others)
              ListTile(
                leading: PersonAvatar(person: p, size: 40),
                title: Text(p.name ?? 'Unnamed person'),
                subtitle: Text('${p.photoCount.toInt()} photos${p.isHidden ? ' · hidden' : ''}'),
                onTap: () => Navigator.pop(context, p),
              ),
          ],
        ),
      ),
    );
    if (into == null || !mounted) return;
    if (from.name != null && into.name != null) {
      final yes = await confirm(
        context,
        title: 'Merge ${from.name} into ${into.name}?',
        message: 'Both have a name, so check they really are the same person. This cannot be undone.',
        action: 'Merge',
      );
      if (!yes || !mounted) return;
    }
    try {
      await ref.read(apiProvider).postPeopleByIdMerge(from.id, body: PersonMerge(intoId: into.id));
      if (!mounted) return;
      invalidatePeople(ref);
      Navigator.of(context).pop();
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(ApiError.from(e).message)));
    }
  }

  void _openViewer(TimelineAsset a) => openViewerFor(context, source: personViewerSource(widget.id), assetId: a.id);

  @override
  Widget build(BuildContext context) {
    final person = ref.watch(personProvider(widget.id));
    final assets = ref.watch(personAssetsProvider(widget.id));
    final t = Theme.of(context).textTheme;
    final scheme = Theme.of(context).colorScheme;
    final p = person.value;
    return Scaffold(
      appBar: AppBar(
        title: Text(p == null ? 'Person' : (p.name ?? 'Add a name')),
        actions: [
          if (p != null) ...[
            IconButton(tooltip: 'Rename', icon: const Icon(Icons.edit_rounded), onPressed: () => _rename(p)),
            PopupMenuButton<String>(
              onSelected: (v) => switch (v) {
                'merge' => _merge(p),
                'hide' => _hide(p),
                _ => null,
              },
              itemBuilder: (context) => [
                const PopupMenuItem(
                  value: 'merge',
                  child: ListTile(leading: Icon(Icons.merge_rounded), title: Text('Merge with…')),
                ),
                PopupMenuItem(
                  value: 'hide',
                  child: ListTile(
                    leading: Icon(p.isHidden ? Icons.visibility_rounded : Icons.visibility_off_rounded),
                    title: Text(p.isHidden ? 'Show again' : 'Hide this person'),
                  ),
                ),
              ],
            ),
          ],
        ],
      ),
      body: person.hasError
          ? EmptyState(icon: Icons.person_off_rounded, title: 'Person not found', message: ApiError.from(person.error!).message)
          : NotificationListener<ScrollNotification>(
              onNotification: _onScroll,
              child: RefreshIndicator(
                onRefresh: () async {
                  ref.invalidate(personProvider(widget.id));
                  await ref.read(personAssetsProvider(widget.id).notifier).refresh();
                },
                child: CustomScrollView(
                  slivers: [
                    if (p != null)
                      SliverToBoxAdapter(
                        child: Padding(
                          padding: const EdgeInsets.fromLTRB(Px.s4, Px.s2, Px.s4, Px.s3),
                          child: Row(
                            children: [
                              PersonAvatar(person: p, size: 64),
                              const SizedBox(width: Px.s4),
                              Expanded(
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    InkWell(
                                      onTap: () => _rename(p),
                                      child: Text(p.name ?? 'Add a name', style: p.name == null ? t.titleLarge?.copyWith(color: scheme.primary) : t.titleLarge),
                                    ),
                                    Text(
                                      '${p.photoCount.toInt()} photos${p.isHidden ? ' · hidden' : ''}',
                                      style: t.bodyMedium?.copyWith(color: scheme.onSurfaceVariant),
                                    ),
                                  ],
                                ),
                              ),
                            ],
                          ),
                        ),
                      ),
                    ...switch (assets) {
                      AsyncError(:final error) => [
                        SliverFillRemaining(
                          hasScrollBody: false,
                          child: EmptyState(
                            icon: Icons.cloud_off_rounded,
                            title: 'Could not load photos',
                            message: ApiError.from(error).message,
                            action: FilledButton.icon(
                              onPressed: () => ref.invalidate(personAssetsProvider(widget.id)),
                              icon: const Icon(Icons.refresh_rounded),
                              label: const Text('Retry'),
                            ),
                          ),
                        ),
                      ],
                      AsyncData(:final value) when value.items.isEmpty => const [
                        SliverFillRemaining(
                          hasScrollBody: false,
                          child: EmptyState(icon: Icons.photo_outlined, title: 'No photos', message: 'Every photo of this person has been removed or trashed.'),
                        ),
                      ],
                      AsyncData(:final value) => [
                        SliverPadding(
                          padding: const EdgeInsets.symmetric(horizontal: Px.gridGap),
                          sliver: AssetGrid(items: value.items, sourceId: 'person:${widget.id}', onTap: _openViewer),
                        ),
                        if (value.loadingMore)
                          const SliverToBoxAdapter(
                            child: Padding(
                              padding: EdgeInsets.all(Px.s4),
                              child: Center(child: CircularProgressIndicator()),
                            ),
                          ),
                      ],
                      _ => const [SliverFillRemaining(hasScrollBody: false, child: Center(child: CircularProgressIndicator()))],
                    },
                    const SliverToBoxAdapter(child: SizedBox(height: Px.s10)),
                  ],
                ),
              ),
            ),
    );
  }
}
