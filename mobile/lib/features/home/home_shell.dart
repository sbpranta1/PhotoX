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
import '../legal/legal_links.dart';
import '../security/app_lock.dart';
import '../security/delete_account.dart';

const _dests = [
  FloatingNavItem(label: 'Photos', icon: Icons.photo_outlined, selectedIcon: Icons.photo_rounded),
  FloatingNavItem(label: 'Search', icon: Icons.search_rounded, selectedIcon: Icons.manage_search_rounded),
  FloatingNavItem(label: 'Albums', icon: Icons.photo_album_outlined, selectedIcon: Icons.photo_album_rounded),
  FloatingNavItem(label: 'Library', icon: Icons.video_library_outlined, selectedIcon: Icons.video_library_rounded),
];

/// Adaptive frame: a floating pill bar on phones, a rail on tablets and
/// desktop (like Google Photos on large screens). Each tab keeps its own
/// navigation stack and scroll position.
class HomeShell extends StatelessWidget {
  const HomeShell({super.key, required this.shell});
  final StatefulNavigationShell shell;

  void _select(int i) {
    if (i != shell.currentIndex) HapticFeedback.selectionClick();
    shell.goBranch(i, initialLocation: i == shell.currentIndex);
  }

  @override
  Widget build(BuildContext context) {
    final wide = MediaQuery.sizeOf(context).width >= 840;
    final scheme = Theme.of(context).colorScheme;
    if (wide) {
      return Scaffold(
        body: Row(
          children: [
            NavigationRail(
              selectedIndex: shell.currentIndex,
              onDestinationSelected: _select,
              leading: const Padding(
                padding: EdgeInsets.symmetric(vertical: Px.s4),
                child: PxLogo(size: 36),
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
    return Scaffold(
      extendBody: true,
      body: shell,
      bottomNavigationBar: FloatingNavBar(items: _dests, selectedIndex: shell.currentIndex, onSelected: _select),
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
