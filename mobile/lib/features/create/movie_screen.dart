import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../api/api_error.dart';
import '../../api/models.g.dart';
import '../../core/theme.dart';
import '../../widgets/px_image.dart';
import 'create_api.dart';
import 'create_progress_screen.dart';

const movieColors = [Color(0xFFFB7185), Color(0xFFE11D48)];

/// Section headings for the movie topics, in the order they are shown.
const topicSections = {'recent': 'Recent', 'person': 'People', 'place': 'Places', 'thing': 'Things'};

/// [topics] grouped by kind, in [topicSections] order, server order within.
List<(String, List<MovieTopic>)> groupTopics(List<MovieTopic> topics) => [
  for (final e in topicSections.entries)
    if (topics.any((t) => t.kind == e.key))
      (
        e.value,
        [
          for (final t in topics)
            if (t.kind == e.key) t,
        ],
      ),
];

/// The title a movie gets unless you type one ("Last month" reads as a date
/// range, which the server writes itself).
String defaultMovieTitle(MovieTopic? t) => t == null || t.kind == 'recent' ? '' : t.label;

/// Highlight video: pick a topic (the server picks the best shots) or the
/// photos yourself, then a title and a mood.
class MovieScreen extends ConsumerWidget {
  const MovieScreen({super.key, required this.options});
  final CreateOptions options;

  Future<void> _make(BuildContext context, {MovieTopic? topic, List<String>? ids}) async {
    final d = await showMovieDetails(context, options: options, title: defaultMovieTitle(topic));
    if (d == null || !context.mounted) return;
    await runCreation(
      context,
      noun: 'highlight video',
      icon: Icons.movie_filter_rounded,
      colors: movieColors,
      replace: true,
      start: (api) async => (await api.postCreateMovie(
        body: PostCreateMovieBody(
          assetIds: ids,
          topic: topic == null ? null : PostCreateMovieBodyTopic(kind: topic.kind, key: topic.key),
          title: d.title.isEmpty ? null : d.title,
          mood: d.mood,
          tzOffsetMin: tzOffsetNow(),
        ),
      )).jobId,
    );
  }

  Future<void> _choose(BuildContext context) async {
    final l = options.limits.movie;
    final ids = await pickPhotos(context, title: 'Highlight video', min: l.min.toInt(), max: l.max.toInt());
    if (ids == null || !context.mounted) return;
    await _make(context, ids: ids);
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = ref.watch(createSuggestionsProvider);
    final t = Theme.of(context).textTheme;
    final scheme = Theme.of(context).colorScheme;
    final l = options.limits.movie;
    return Scaffold(
      appBar: AppBar(
        leading: IconButton(tooltip: 'Close', onPressed: () => Navigator.maybePop(context), icon: const Icon(Icons.close_rounded)),
        title: const Text('Highlight video'),
      ),
      body: CustomScrollView(
        slivers: [
          SliverPadding(
            padding: const EdgeInsets.fromLTRB(Px.s4, Px.s2, Px.s4, Px.s4),
            sliver: SliverToBoxAdapter(
              child: Text(
                'Pick a topic and PhotoX chooses the best shots, or choose the photos yourself.',
                style: t.bodyLarge?.copyWith(color: scheme.onSurfaceVariant),
              ),
            ),
          ),
          SliverPadding(
            padding: const EdgeInsets.symmetric(horizontal: Px.s4),
            sliver: SliverToBoxAdapter(
              child: ChooseTile(title: 'Choose photos', subtitle: '${l.min.toInt()} to ${l.max.toInt()} photos', onTap: () => _choose(context)),
            ),
          ),
          ...switch (s) {
            AsyncData(:final value) => [
              for (final (heading, list) in groupTopics(value.topics)) ...[
                SliverPadding(
                  padding: const EdgeInsets.fromLTRB(Px.s4, Px.s6, Px.s4, Px.s3),
                  sliver: SliverToBoxAdapter(child: Text(heading, style: t.titleMedium)),
                ),
                SliverPadding(
                  padding: const EdgeInsets.symmetric(horizontal: Px.s4),
                  sliver: SliverGrid(
                    gridDelegate: const SliverGridDelegateWithMaxCrossAxisExtent(
                      maxCrossAxisExtent: 200,
                      childAspectRatio: 0.8,
                      crossAxisSpacing: Px.s3,
                      mainAxisSpacing: Px.s3,
                    ),
                    delegate: SliverChildListDelegate([
                      for (final topic in list)
                        CoverCard(
                          coverId: topic.coverId,
                          title: topic.label,
                          subtitle: topic.count == 1 ? '1 photo' : '${topic.count} photos',
                          round: topic.kind == 'person',
                          onTap: () => _make(context, topic: topic),
                        ),
                    ]),
                  ),
                ),
              ],
            ],
            AsyncError(:final error) => [
              SliverPadding(
                padding: const EdgeInsets.all(Px.s6),
                sliver: SliverToBoxAdapter(
                  child: Column(
                    children: [
                      Text(ApiError.from(error).message, textAlign: TextAlign.center),
                      const SizedBox(height: Px.s3),
                      OutlinedButton(onPressed: () => ref.invalidate(createSuggestionsProvider), child: const Text('Try again')),
                    ],
                  ),
                ),
              ),
            ],
            _ => [
              const SliverPadding(
                padding: EdgeInsets.all(Px.s8),
                sliver: SliverToBoxAdapter(child: Center(child: CircularProgressIndicator())),
              ),
            ],
          },
          SliverPadding(padding: EdgeInsets.only(bottom: MediaQuery.paddingOf(context).bottom + Px.s6)),
        ],
      ),
    );
  }
}

typedef MovieDetails = ({String title, String mood});

/// Title and music for a movie. Null when dismissed.
Future<MovieDetails?> showMovieDetails(BuildContext context, {required CreateOptions options, String title = ''}) => showModalBottomSheet<MovieDetails>(
  context: context,
  isScrollControlled: true,
  showDragHandle: true,
  useSafeArea: true,
  builder: (c) => MovieDetailsSheet(options: options, title: title),
);

class MovieDetailsSheet extends StatefulWidget {
  const MovieDetailsSheet({super.key, required this.options, this.title = ''});
  final CreateOptions options;
  final String title;

  @override
  State<MovieDetailsSheet> createState() => _MovieDetailsSheetState();
}

class _MovieDetailsSheetState extends State<MovieDetailsSheet> {
  late final _title = TextEditingController(text: widget.title);
  late var _mood = widget.options.moods.isEmpty ? 'calm' : widget.options.moods.first.key;

  @override
  void dispose() {
    _title.dispose();
    super.dispose();
  }

  void _done() => Navigator.pop(context, (title: _title.text.trim(), mood: _mood));

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final scheme = Theme.of(context).colorScheme;
    return Padding(
      padding: EdgeInsets.fromLTRB(Px.s6, 0, Px.s6, MediaQuery.viewInsetsOf(context).bottom + Px.s6),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text('Your highlight video', style: t.titleLarge),
          const SizedBox(height: Px.s4),
          TextField(
            controller: _title,
            maxLength: 60,
            textCapitalization: TextCapitalization.sentences,
            textInputAction: TextInputAction.done,
            onSubmitted: (_) => _done(),
            decoration: const InputDecoration(labelText: 'Title', hintText: 'Leave empty for the dates', border: OutlineInputBorder()),
          ),
          const SizedBox(height: Px.s2),
          Text('Music', style: t.titleSmall?.copyWith(color: scheme.onSurfaceVariant)),
          const SizedBox(height: Px.s2),
          Wrap(
            spacing: Px.s2,
            runSpacing: Px.s2,
            children: [
              for (final m in widget.options.moods)
                ChoiceChip(
                  label: Text(m.label),
                  selected: _mood == m.key,
                  onSelected: (_) {
                    HapticFeedback.selectionClick();
                    setState(() => _mood = m.key);
                  },
                ),
            ],
          ),
          const SizedBox(height: Px.s6),
          FilledButton(onPressed: _done, child: const Text('Create')),
        ],
      ),
    );
  }
}

/// "Choose photos": the way out of the suggestions into the photo grid.
class ChooseTile extends StatelessWidget {
  const ChooseTile({super.key, required this.title, required this.subtitle, required this.onTap, this.icon = Icons.add_photo_alternate_outlined});
  final String title;
  final String subtitle;
  final IconData icon;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Material(
      color: scheme.surfaceContainerHigh,
      borderRadius: BorderRadius.circular(Px.rMd),
      clipBehavior: Clip.antiAlias,
      child: ListTile(
        contentPadding: const EdgeInsets.symmetric(horizontal: Px.s4, vertical: Px.s1),
        leading: CircleAvatar(
          backgroundColor: scheme.primaryContainer,
          child: Icon(icon, color: scheme.onPrimaryContainer),
        ),
        title: Text(title),
        subtitle: Text(subtitle),
        trailing: const Icon(Icons.chevron_right_rounded),
        onTap: onTap,
      ),
    );
  }
}

/// A suggestion: cover photo with its name under it.
class CoverCard extends ConsumerWidget {
  const CoverCard({super.key, required this.coverId, required this.title, required this.subtitle, required this.onTap, this.round = false});
  final String coverId;
  final String title;
  final String subtitle;
  final bool round;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final t = Theme.of(context).textTheme;
    final scheme = Theme.of(context).colorScheme;
    final image = PxImage(image: createImage(ref, coverId));
    return Semantics(
      button: true,
      label: '$title, $subtitle',
      excludeSemantics: true,
      child: InkWell(
        borderRadius: BorderRadius.circular(Px.rMd),
        onTap: onTap,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Expanded(
              child: round
                  ? Center(
                      child: AspectRatio(aspectRatio: 1, child: ClipOval(child: image)),
                    )
                  : ClipRRect(
                      borderRadius: BorderRadius.circular(Px.rMd),
                      child: SizedBox.expand(child: image),
                    ),
            ),
            const SizedBox(height: Px.s2),
            Text(title, maxLines: 1, overflow: TextOverflow.ellipsis, style: t.titleSmall),
            Text(
              subtitle,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: t.bodySmall?.copyWith(color: scheme.onSurfaceVariant),
            ),
          ],
        ),
      ),
    );
  }
}
