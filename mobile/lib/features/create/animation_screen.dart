import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../api/api_error.dart';
import '../../api/models.g.dart';
import '../../core/format.dart';
import '../../core/theme.dart';
import 'create_api.dart';
import 'create_progress_screen.dart';
import 'movie_screen.dart' show ChooseTile, CoverCard;

const animationColors = [Color(0xFFFBBF24), Color(0xFFEA580C)];

/// "Jun 20, 2024, 3:41 PM" for a burst, in local time.
String burstWhen(String takenAt) {
  final d = DateTime.tryParse(takenAt)?.toLocal();
  return d == null ? '' : '${shortDate(d)}, ${clock(d)}';
}

/// Animation: a burst (shots taken seconds apart) becomes a looping clip.
class AnimationScreen extends ConsumerWidget {
  const AnimationScreen({super.key, required this.options});
  final CreateOptions options;

  Future<void> _make(BuildContext context, List<String> ids) => runCreation(
    context,
    noun: 'animation',
    icon: Icons.animation_rounded,
    colors: animationColors,
    replace: true,
    start: (api) async => (await api.postCreateAnimation(
      body: PostCreateAnimationBody(assetIds: ids, tzOffsetMin: tzOffsetNow()),
    )).jobId,
  );

  Future<void> _choose(BuildContext context) async {
    final l = options.limits.animation;
    final ids = await pickPhotos(context, title: 'Animation', min: l.min.toInt(), max: l.max.toInt(), label: 'Create');
    if (ids == null || !context.mounted) return;
    await _make(context, ids);
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = ref.watch(createSuggestionsProvider);
    final t = Theme.of(context).textTheme;
    final scheme = Theme.of(context).colorScheme;
    final l = options.limits.animation;
    return Scaffold(
      appBar: AppBar(
        leading: IconButton(tooltip: 'Close', onPressed: () => Navigator.maybePop(context), icon: const Icon(Icons.close_rounded)),
        title: const Text('Animation'),
      ),
      body: CustomScrollView(
        slivers: [
          SliverPadding(
            padding: const EdgeInsets.fromLTRB(Px.s4, Px.s2, Px.s4, Px.s4),
            sliver: SliverToBoxAdapter(
              child: Text('Shots taken seconds apart turn into a short loop.', style: t.bodyLarge?.copyWith(color: scheme.onSurfaceVariant)),
            ),
          ),
          SliverPadding(
            padding: const EdgeInsets.symmetric(horizontal: Px.s4),
            sliver: SliverToBoxAdapter(
              child: ChooseTile(
                title: 'Choose photos',
                subtitle: '${l.min.toInt()} to ${l.max.toInt()} photos, in the order taken',
                onTap: () => _choose(context),
              ),
            ),
          ),
          ...switch (s) {
            AsyncData(:final value) when value.bursts.isEmpty => [
              SliverPadding(
                padding: const EdgeInsets.all(Px.s6),
                sliver: SliverToBoxAdapter(
                  child: Text(
                    'No bursts yet. Photos taken a few seconds apart show up here.',
                    textAlign: TextAlign.center,
                    style: t.bodyMedium?.copyWith(color: scheme.onSurfaceVariant),
                  ),
                ),
              ),
            ],
            AsyncData(:final value) => [
              SliverPadding(
                padding: const EdgeInsets.fromLTRB(Px.s4, Px.s6, Px.s4, Px.s3),
                sliver: SliverToBoxAdapter(child: Text('Bursts', style: t.titleMedium)),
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
                    for (final b in value.bursts)
                      CoverCard(
                        coverId: b.coverId,
                        title: '${b.assetIds.length} shots',
                        subtitle: burstWhen(b.takenAt),
                        onTap: () => _make(context, b.assetIds),
                      ),
                  ]),
                ),
              ),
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
