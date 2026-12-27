import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/theme.dart';
import '../home/home_shell.dart';
import 'import_card.dart';
import 'locked.dart';

/// Library tab: the special collections and link management.
class LibraryScreen extends ConsumerWidget {
  const LibraryScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final wide = MediaQuery.sizeOf(context).width >= 840;
    final bottom = MediaQuery.paddingOf(context).bottom;
    final t = Theme.of(context).textTheme;
    final scheme = Theme.of(context).colorScheme;
    final tiles = <(IconData, String, VoidCallback)>[
      (Icons.favorite_border_rounded, 'Favorites', () => context.push('/library/favorites')),
      (Icons.archive_outlined, 'Archive', () => context.push('/library/archive')),
      (Icons.lock_outline_rounded, 'Locked', () => openLocked(context)),
      (Icons.delete_outline_rounded, 'Trash', () => context.push('/library/trash')),
    ];
    return CustomScrollView(
      slivers: [
        SliverAppBar.large(
          title: const Text('Library'),
          actions: [
            if (!wide)
              const Padding(
                padding: EdgeInsets.only(right: Px.s4),
                child: AccountButton(),
              ),
          ],
        ),
        SliverPadding(
          padding: const EdgeInsets.symmetric(horizontal: Px.s4),
          sliver: SliverGrid(
            gridDelegate: SliverGridDelegateWithMaxCrossAxisExtent(
              maxCrossAxisExtent: 280,
              mainAxisExtent: 64,
              crossAxisSpacing: Px.s3,
              mainAxisSpacing: Px.s3,
            ),
            delegate: SliverChildListDelegate([for (final (icon, label, onTap) in tiles) _CollectionButton(icon: icon, label: label, onTap: onTap)]),
          ),
        ),
        const SliverToBoxAdapter(child: ImportCard()),
        SliverToBoxAdapter(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(Px.s5, Px.s6, Px.s5, Px.s1),
            child: Text(
              'Sharing',
              style: t.titleSmall?.copyWith(color: scheme.primary, fontWeight: FontWeight.w700),
            ),
          ),
        ),
        SliverToBoxAdapter(
          child: ListTile(
            contentPadding: const EdgeInsets.symmetric(horizontal: Px.s5),
            leading: const Icon(Icons.link_rounded),
            title: const Text('Shared links'),
            subtitle: const Text('Public links you have made, and who has viewed them'),
            trailing: const Icon(Icons.chevron_right_rounded),
            onTap: () => context.push('/library/links'),
          ),
        ),
        SliverToBoxAdapter(
          child: ListTile(
            contentPadding: const EdgeInsets.symmetric(horizontal: Px.s5),
            leading: const Icon(Icons.people_alt_outlined),
            title: const Text('Shared albums'),
            subtitle: const Text('Albums you share and ones shared with you'),
            trailing: const Icon(Icons.chevron_right_rounded),
            onTap: () => context.go('/albums'),
          ),
        ),
        SliverPadding(padding: EdgeInsets.only(bottom: bottom + Px.s4)),
      ],
    );
  }
}

class _CollectionButton extends StatelessWidget {
  const _CollectionButton({required this.icon, required this.label, required this.onTap});
  final IconData icon;
  final String label;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Material(
      color: scheme.surfaceContainerHigh,
      borderRadius: BorderRadius.circular(Px.rMd),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: () {
          HapticFeedback.selectionClick();
          onTap();
        },
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: Px.s4),
          child: Row(
            children: [
              Icon(icon, color: scheme.primary),
              const SizedBox(width: Px.s3),
              Expanded(
                child: Text(label, style: Theme.of(context).textTheme.titleSmall?.copyWith(fontWeight: FontWeight.w600)),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
