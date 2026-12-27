import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../api/api_error.dart';
import '../../api/models.g.dart';
import '../../core/theme.dart';
import '../../widgets/asset_grid.dart';
import '../home/home_shell.dart';
import '../map/map_screen.dart';
import '../people/people_screen.dart';
import '../timeline/timeline_parts.dart' show EmptyState;
import '../viewer/viewer_screen.dart';
import 'search_controller.dart';
import 'search_filter.dart';

/// The Search tab: suggestions until something is typed or picked, then a
/// paged grid of results.
class SearchScreen extends ConsumerStatefulWidget {
  const SearchScreen({super.key});

  @override
  ConsumerState<SearchScreen> createState() => _SearchScreenState();
}

class _SearchScreenState extends ConsumerState<SearchScreen> {
  final _text = TextEditingController();
  final _focus = FocusNode();

  @override
  void dispose() {
    _text.dispose();
    _focus.dispose();
    super.dispose();
  }

  SearchResultsController get _ctrl => ref.read(searchProvider.notifier);

  bool _onScroll(ScrollNotification n) {
    if (n.metrics.axis != Axis.vertical) return false;
    final m = n.metrics;
    if (m.hasContentDimensions && m.pixels > m.maxScrollExtent - 1200) {
      _ctrl.loadMore();
    }
    return false;
  }

  void _open(SearchFilter filter) {
    _focus.unfocus();
    _ctrl.apply(filter);
  }

  void _openViewer(TimelineAsset a) {
    final key = ref.read(searchProvider).filter.key;
    openViewerFor(context, source: searchViewerSource(key), assetId: a.id);
  }

  @override
  Widget build(BuildContext context) {
    // A suggestion or a cleared facet can change the text behind our back.
    ref.listen(searchProvider.select((s) => s.filter.q), (prev, next) {
      if (_text.text != next) {
        _text.value = TextEditingValue(
          text: next,
          selection: TextSelection.collapsed(offset: next.length),
        );
      }
    });
    final s = ref.watch(searchProvider);
    return NotificationListener<ScrollNotification>(
      onNotification: _onScroll,
      child: CustomScrollView(
        keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
        slivers: [
          SliverAppBar.large(
            title: const Text('Search'),
            actions: const [
              Padding(
                padding: EdgeInsets.only(right: Px.s4),
                child: AccountButton(),
              ),
            ],
          ),
          SliverToBoxAdapter(child: _field(s)),
          if (s.filter.hasFacet) SliverToBoxAdapter(child: _facetChip(s.filter)),
          if (!s.active) ..._suggestions() else ..._results(s),
          const SliverToBoxAdapter(child: SizedBox(height: Px.s10)),
        ],
      ),
    );
  }

  Widget _field(SearchState s) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(Px.s4, 0, Px.s4, Px.s3),
      child: TextField(
        controller: _text,
        focusNode: _focus,
        textInputAction: TextInputAction.search,
        onChanged: _ctrl.setText,
        onSubmitted: (_) => _ctrl.submit(),
        decoration: InputDecoration(
          hintText: 'Photos, places, cameras, years',
          prefixIcon: const Icon(Icons.search_rounded),
          suffixIcon: s.filter.text.isEmpty
              ? null
              : IconButton(
                  tooltip: 'Clear',
                  icon: const Icon(Icons.close_rounded),
                  onPressed: () {
                    _text.clear();
                    _ctrl.setText('');
                  },
                ),
          border: OutlineInputBorder(borderRadius: BorderRadius.circular(Px.rXl), borderSide: BorderSide.none),
          enabledBorder: OutlineInputBorder(
            borderRadius: BorderRadius.circular(Px.rXl),
            borderSide: BorderSide(color: Theme.of(context).colorScheme.outlineVariant.withValues(alpha: 0.4)),
          ),
          focusedBorder: OutlineInputBorder(
            borderRadius: BorderRadius.circular(Px.rXl),
            borderSide: BorderSide(color: Theme.of(context).colorScheme.primary, width: 1.6),
          ),
        ),
      ),
    );
  }

  Widget _facetChip(SearchFilter f) => Padding(
    padding: const EdgeInsets.fromLTRB(Px.s4, 0, Px.s4, Px.s3),
    child: Align(
      alignment: Alignment.centerLeft,
      child: InputChip(avatar: const Icon(Icons.filter_alt_rounded, size: 18), label: Text(f.facetLabel ?? 'Filter'), onDeleted: _ctrl.clearFacet),
    ),
  );

  // ---------- Suggestions ----------

  List<Widget> _suggestions() {
    final async = ref.watch(searchSuggestionsProvider);
    return [
      const SliverToBoxAdapter(child: PeopleStrip()),
      SliverToBoxAdapter(child: _quickFilters()),
      ...switch (async) {
        AsyncError(:final error) => [
          SliverToBoxAdapter(
            child: Padding(
              padding: const EdgeInsets.all(Px.s4),
              child: _ErrorBox(message: ApiError.from(error).message, onRetry: () => ref.invalidate(searchSuggestionsProvider)),
            ),
          ),
        ],
        AsyncData(:final value) => _sections(value),
        _ => const [
          SliverToBoxAdapter(
            child: Padding(
              padding: EdgeInsets.all(Px.s8),
              child: Center(child: CircularProgressIndicator()),
            ),
          ),
        ],
      },
    ];
  }

  Widget _quickFilters() => Padding(
    padding: const EdgeInsets.fromLTRB(Px.s4, 0, Px.s4, Px.s2),
    child: Wrap(
      spacing: Px.s2,
      runSpacing: Px.s2,
      children: [
        ActionChip(
          avatar: const Icon(Icons.favorite_rounded, size: 18, color: Px.favorite),
          label: const Text('Favorites'),
          onPressed: () => _open(const SearchFilter(favorite: true, facetLabel: 'Favorites')),
        ),
        ActionChip(
          avatar: const Icon(Icons.videocam_rounded, size: 18),
          label: const Text('Videos'),
          onPressed: () => _open(const SearchFilter(type: 'video', facetLabel: 'Videos')),
        ),
        ActionChip(
          avatar: const Icon(Icons.place_rounded, size: 18),
          label: const Text('With location'),
          onPressed: () => _open(const SearchFilter(hasLocation: true, facetLabel: 'Photos with location')),
        ),
      ],
    ),
  );

  List<Widget> _sections(SearchSuggestions s) => [
    _header('Places'),
    SliverToBoxAdapter(child: _places(s)),
    if (s.years.isNotEmpty) ...[
      _header('Years'),
      SliverToBoxAdapter(
        child: _wrap([for (final y in s.years) ActionChip(label: Text(y.label), onPressed: () => _open(SearchFilter.year(y.value)))]),
      ),
    ],
    if (s.cameras.isNotEmpty) ...[
      _header('Cameras'),
      SliverToBoxAdapter(
        child: _wrap([
          for (final c in s.cameras)
            ActionChip(
              avatar: const Icon(Icons.photo_camera_rounded, size: 18),
              label: Text(c.label),
              onPressed: () => _open(SearchFilter(camera: c.value, facetLabel: c.label)),
            ),
        ]),
      ),
    ],
  ];

  Widget _wrap(List<Widget> children) => Padding(
    padding: const EdgeInsets.fromLTRB(Px.s4, 0, Px.s4, Px.s2),
    child: Wrap(spacing: Px.s2, runSpacing: Px.s2, children: children),
  );

  Widget _places(SearchSuggestions s) => SizedBox(
    height: 136,
    child: ListView(
      scrollDirection: Axis.horizontal,
      padding: const EdgeInsets.symmetric(horizontal: Px.s4),
      children: [
        _PlaceCard(
          icon: Icons.map_rounded,
          title: 'Map',
          subtitle: 'Your photos by place',
          onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => const MapScreen())),
        ),
        for (final c in s.cities)
          _PlaceCard(
            icon: Icons.location_city_rounded,
            title: c.label,
            subtitle: '${c.count.toInt()}',
            onTap: () => _open(SearchFilter(city: c.value, facetLabel: c.label)),
          ),
        for (final c in s.countries)
          _PlaceCard(
            icon: Icons.public_rounded,
            title: c.label,
            subtitle: '${c.count.toInt()}',
            onTap: () => _open(SearchFilter(country: c.value, facetLabel: c.label)),
          ),
      ],
    ),
  );

  Widget _header(String title) => SliverToBoxAdapter(
    child: Padding(
      padding: const EdgeInsets.fromLTRB(Px.s4, Px.s4, Px.s4, Px.s2),
      child: Text(title, style: Theme.of(context).textTheme.titleMedium),
    ),
  );

  // ---------- Results ----------

  List<Widget> _results(SearchState s) {
    if (s.loading && s.items.isEmpty) {
      return const [SliverFillRemaining(hasScrollBody: false, child: Center(child: CircularProgressIndicator()))];
    }
    if (s.error != null && s.items.isEmpty) {
      return [
        SliverFillRemaining(
          hasScrollBody: false,
          child: EmptyState(
            icon: Icons.cloud_off_rounded,
            title: 'Search failed',
            message: s.error!,
            action: FilledButton.icon(onPressed: _ctrl.refresh, icon: const Icon(Icons.refresh_rounded), label: const Text('Retry')),
          ),
        ),
      ];
    }
    if (s.items.isEmpty) {
      return const [
        SliverFillRemaining(
          hasScrollBody: false,
          child: EmptyState(icon: Icons.search_off_rounded, title: 'No results', message: 'Try another word, a year, a place or a camera.'),
        ),
      ];
    }
    return [
      SliverToBoxAdapter(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(Px.s4, 0, Px.s4, Px.s2),
          child: Text(
            s.total == 1 ? '1 result' : '${s.total} results',
            style: Theme.of(context).textTheme.bodyMedium?.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant),
          ),
        ),
      ),
      SliverPadding(
        padding: const EdgeInsets.symmetric(horizontal: Px.gridGap),
        sliver: AssetGrid(items: s.items, sourceId: 'search:${s.filter.key}', onTap: _openViewer),
      ),
      if (s.loadingMore)
        const SliverToBoxAdapter(
          child: Padding(
            padding: EdgeInsets.all(Px.s4),
            child: Center(child: CircularProgressIndicator()),
          ),
        ),
      if (s.error != null && s.items.isNotEmpty)
        SliverToBoxAdapter(
          child: Padding(
            padding: const EdgeInsets.all(Px.s4),
            child: _ErrorBox(message: s.error!, onRetry: _ctrl.loadMore),
          ),
        ),
    ];
  }
}

class _PlaceCard extends StatelessWidget {
  const _PlaceCard({required this.icon, required this.title, required this.subtitle, required this.onTap});
  final IconData icon;
  final String title;
  final String subtitle;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final t = Theme.of(context).textTheme;
    return Padding(
      padding: const EdgeInsets.only(right: Px.s3),
      child: SizedBox(
        width: 150,
        child: Card(
          child: InkWell(
            onTap: onTap,
            child: Padding(
              padding: const EdgeInsets.all(Px.s3),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Icon(icon, color: scheme.primary),
                  Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(title, maxLines: 2, overflow: TextOverflow.ellipsis, style: t.titleSmall),
                      Text(
                        subtitle,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: t.bodySmall?.copyWith(color: scheme.onSurfaceVariant),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _ErrorBox extends StatelessWidget {
  const _ErrorBox({required this.message, required this.onRetry});
  final String message;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Row(
      children: [
        Icon(Icons.error_outline_rounded, color: scheme.error),
        const SizedBox(width: Px.s3),
        Expanded(
          child: Text(message, style: TextStyle(color: scheme.onSurfaceVariant)),
        ),
        TextButton.icon(onPressed: onRetry, icon: const Icon(Icons.refresh_rounded, size: 18), label: const Text('Retry')),
      ],
    );
  }
}
