import 'dart:ui' show ImageFilter;

import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/floating_nav.dart';
import '../../widgets/logo.dart';
import '../auth/server_chip.dart';
import '../backup/backup_controller.dart';
import '../backup/backup_widgets.dart';
import '../legal/legal_links.dart';
import '../security/app_lock.dart';
import '../security/delete_account.dart';
import '../timeline/autoplay.dart';
import 'shell_signals.dart';

const _dests = [
  FloatingNavItem(label: 'Photos', icon: Icons.photo_outlined, selectedIcon: Icons.photo_rounded),
  FloatingNavItem(label: 'Collections', icon: Icons.photo_library_outlined, selectedIcon: Icons.photo_library_rounded),
  FloatingNavItem(label: 'Create', icon: Icons.auto_awesome_outlined, selectedIcon: Icons.auto_awesome_rounded),
];

void _openSearch(BuildContext context) => context.push('/search');

/// Adaptive frame: a floating pill bar on phones, a rail on tablets and
/// desktop (like Google Photos on large screens). Each tab keeps its own
/// navigation stack and scroll position.
class HomeShell extends ConsumerWidget {
  const HomeShell({super.key, required this.shell});
  final StatefulNavigationShell shell;

  void _select(WidgetRef ref, int i) {
    if (i != shell.currentIndex) {
      HapticFeedback.selectionClick();
    } else {
      ref.read(tabReselectProvider.notifier).reselect(i);
    }
    shell.goBranch(i, initialLocation: i == shell.currentIndex);
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    // Keeps backup alive for as long as someone is signed in, whichever tab is showing.
    ref.listen(backupProvider, (_, _) {});
    final wide = MediaQuery.sizeOf(context).width >= 840;
    final scheme = Theme.of(context).colorScheme;
    if (wide) {
      return Scaffold(
        body: Row(
          children: [
            NavigationRail(
              selectedIndex: shell.currentIndex,
              onDestinationSelected: (i) => _select(ref, i),
              leading: Padding(
                padding: const EdgeInsets.symmetric(vertical: Px.s4),
                child: Column(
                  children: [
                    const PxLogo(size: 36),
                    const SizedBox(height: Px.s4),
                    IconButton.filledTonal(tooltip: 'Search', onPressed: () => _openSearch(context), icon: const Icon(Icons.search_rounded)),
                  ],
                ),
              ),
              trailing: const Expanded(
                child: Align(
                  alignment: Alignment.bottomCenter,
                  child: Padding(
                    padding: EdgeInsets.only(bottom: Px.s4),
                    child: AccountButton(),
                  ),
                ),
              ),
              destinations: [for (final d in _dests) NavigationRailDestination(icon: Icon(d.icon), selectedIcon: Icon(d.selectedIcon), label: Text(d.label))],
            ),
            VerticalDivider(width: 1, color: scheme.outlineVariant.withValues(alpha: 0.25)),
            Expanded(child: shell),
          ],
        ),
      );
    }
    final hidden = ref.watch(navHiddenProvider.select((s) => s.isNotEmpty));
    final reduceMotion = MediaQuery.disableAnimationsOf(context);
    return Scaffold(
      extendBody: true,
      body: shell,
      // Slides away (but keeps its slot, so the grid's bottom padding and
      // scroll position do not move) while a selection bar takes its place.
      bottomNavigationBar: IgnorePointer(
        ignoring: hidden,
        child: AnimatedSlide(
          offset: hidden ? const Offset(0, 1.4) : Offset.zero,
          duration: reduceMotion ? Duration.zero : Px.medium,
          curve: Px.emphasized,
          child: AnimatedOpacity(
            opacity: hidden ? 0 : 1,
            duration: reduceMotion ? Duration.zero : Px.fast,
            child: FloatingNavBar(items: _dests, selectedIndex: shell.currentIndex, onSelected: (i) => _select(ref, i), onSearch: () => _openSearch(context)),
          ),
        ),
      ),
    );
  }
}

/// Frosted translucent strip (Apple Photos style) so photos scroll under the bar.
class GlassBar extends StatelessWidget {
  const GlassBar({super.key, required this.child, this.top = true});
  final Widget child;
  final bool top;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return ClipRect(
      child: BackdropFilter(
        filter: ImageFilter.blur(sigmaX: 24, sigmaY: 24),
        child: DecoratedBox(
          decoration: BoxDecoration(
            color: scheme.surface.withValues(alpha: 0.72),
            border: top ? Border(top: BorderSide(color: scheme.outlineVariant.withValues(alpha: 0.2))) : null,
          ),
          child: child,
        ),
      ),
    );
  }
}

/// Avatar with initials; opens the account sheet.
class AccountButton extends ConsumerWidget {
  const AccountButton({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final user = ref.watch(authProvider.select((a) => a.value?.user));
    final scheme = Theme.of(context).colorScheme;
    final name = user?.name.trim() ?? '';
    final initials = name.isEmpty ? '?' : name.split(RegExp(r'\s+')).where((p) => p.isNotEmpty).take(2).map((p) => p.characters.first.toUpperCase()).join();
    return Tooltip(
      message: 'Account',
      child: InkResponse(
        radius: 24,
        onTap: () => showAccountSheet(context),
        child: CircleAvatar(
          radius: 18,
          backgroundColor: scheme.primaryContainer,
          child: Text(
            initials,
            style: TextStyle(color: scheme.onPrimaryContainer, fontWeight: FontWeight.w700, fontSize: 14),
          ),
        ),
      ),
    );
  }
}

Future<void> showAccountSheet(BuildContext context) =>
    showModalBottomSheet(context: context, useRootNavigator: true, useSafeArea: true, isScrollControlled: true, builder: (context) => const _AccountSheet());

class _AccountSheet extends ConsumerWidget {
  const _AccountSheet();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = ref.watch(authProvider).value;
    final t = Theme.of(context).textTheme;
    final scheme = Theme.of(context).colorScheme;
    final user = s?.user;
    return Padding(
      padding: const EdgeInsets.fromLTRB(Px.s4, 0, Px.s4, Px.s6),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          ListTile(
            leading: const AccountButton(),
            title: Text(user?.name ?? '', style: t.titleMedium),
            subtitle: Text(user?.email ?? ''),
          ),
          const SizedBox(height: Px.s2),
          ListTile(
            leading: Icon(Icons.dns_rounded, color: scheme.onSurfaceVariant),
            title: Text(s?.info?.name ?? 'PhotoX'),
            subtitle: Text('${s?.serverUrl == null ? '' : Uri.parse(s!.serverUrl!).host}  ·  v${s?.info?.version ?? '?'}'),
            onLongPress: () => showServerSheet(context),
          ),
          const _BackupTile(),
          const AutoplayTile(),
          const AppLockTile(),
          const LegalLinksTile(),
          const Divider(),
          ListTile(
            leading: const Icon(Icons.logout_rounded),
            title: const Text('Sign out'),
            onTap: () async {
              Navigator.pop(context);
              await ref.read(authProvider.notifier).signOut();
            },
          ),
          const DeleteAccountTile(),
        ],
      ),
    );
  }
}

class _BackupTile extends ConsumerWidget {
  const _BackupTile();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final d = describeBackup(ref.watch(backupProvider));
    return ListTile(
      leading: Icon(d.icon),
      title: Text(d.title),
      subtitle: Text(d.detail, maxLines: 1, overflow: TextOverflow.ellipsis),
      trailing: const Icon(Icons.chevron_right_rounded),
      onTap: () {
        Navigator.pop(context);
        context.push('/backup');
      },
    );
  }
}
