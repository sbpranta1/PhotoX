import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../core/session.dart';
import '../core/theme.dart';
import '../features/albums/album_screen.dart';
import '../features/auth/connect_screen.dart';
import '../features/auth/gate_screens.dart';
import '../features/auth/login_screen.dart';
import '../features/auth/vault_screen.dart';
import '../features/backup/backup_screen.dart';
import '../features/collections/collections_screen.dart';
import '../features/collections/create_screen.dart';
import '../features/home/home_shell.dart';
import '../features/library/collections.dart';
import '../features/library/locked.dart';
import '../features/library/shared_links_screen.dart';
import '../features/memories/memories_strip.dart';
import '../features/people/people_screen.dart';
import '../features/people/person_screen.dart';
import '../features/search/search_screen.dart';
import 'splash.dart';

/// Fade-through (Material motion) for top-level flows: outgoing fades out
/// fast, incoming fades and scales up slightly. Feels calmer than a slide
/// when the whole context changes (connect -> sign in -> library).
CustomTransitionPage<void> _fade(GoRouterState s, Widget child) => CustomTransitionPage<void>(
  key: s.pageKey,
  child: child,
  transitionDuration: Px.medium,
  reverseTransitionDuration: Px.fast,
  transitionsBuilder: (context, a, b, child) {
    final inA = CurvedAnimation(
      parent: a,
      curve: const Interval(0.3, 1, curve: Px.emphasizedDecel),
    );
    return FadeTransition(
      opacity: inA,
      child: ScaleTransition(scale: Tween(begin: 0.96, end: 1.0).animate(inA), child: child),
    );
  },
);

/// Where the auth state says you must be, or null when any shell route is fine.
String? requiredLocation(AsyncValue<AuthState> auth) {
  final s = auth.value;
  if (s == null) return '/splash';
  if (!s.hasServer) return '/connect';
  if (s.vaultLocked) return '/vault';
  if (s.needsSetup) return '/setup';
  if (!s.signedIn) return '/login';
  if (s.mustChangePassword) return '/gate/password';
  if (s.mustSetUpMfa) return '/gate/mfa';
  return null;
}

final routerProvider = Provider<GoRouter>((ref) {
  final refresh = ValueNotifier(0);
  ref.listen(authProvider, (_, _) => refresh.value++);
  ref.onDispose(refresh.dispose);

  final router = GoRouter(
    initialLocation: '/photos',
    refreshListenable: refresh,
    redirect: (context, state) {
      final want = requiredLocation(ref.read(authProvider));
      final here = state.matchedLocation;
      if (want != null) return here == want ? null : want;
      // Signed in and unlocked: leave the auth flow.
      const flow = ['/splash', '/connect', '/vault', '/setup', '/login', '/gate/password', '/gate/mfa'];
      return flow.contains(here) ? '/photos' : null;
    },
    routes: [
      GoRoute(path: '/splash', pageBuilder: (c, s) => _fade(s, const SplashScreen())),
      GoRoute(path: '/connect', pageBuilder: (c, s) => _fade(s, const ConnectScreen())),
      GoRoute(path: '/vault', pageBuilder: (c, s) => _fade(s, const VaultScreen())),
      GoRoute(path: '/setup', pageBuilder: (c, s) => _fade(s, const LoginScreen(setup: true))),
      GoRoute(path: '/login', pageBuilder: (c, s) => _fade(s, const LoginScreen())),
      GoRoute(path: '/gate/password', pageBuilder: (c, s) => _fade(s, const ChangePasswordGate())),
      GoRoute(path: '/gate/mfa', pageBuilder: (c, s) => _fade(s, const MfaSetupGate())),
      GoRoute(path: '/backup', builder: (c, s) => const BackupScreen()),
      // Search covers the whole screen, like Google Photos: it is pushed over the tabs.
      GoRoute(
        path: '/search',
        builder: (c, s) => const SearchScreen(),
        routes: [
          GoRoute(
            path: 'people',
            builder: (c, s) => const PeopleScreen(),
            routes: [
              GoRoute(
                path: ':id',
                builder: (c, s) => PersonScreen(key: ValueKey(s.pathParameters['id']), id: s.pathParameters['id']!),
              ),
            ],
          ),
        ],
      ),
      StatefulShellRoute.indexedStack(
        pageBuilder: (c, s, shell) => _fade(s, HomeShell(shell: shell)),
        branches: [
          StatefulShellBranch(
            routes: [GoRoute(path: '/photos', builder: (c, s) => const PhotosTimeline())],
          ),
          StatefulShellBranch(
            routes: [
              GoRoute(
                path: '/collections',
                builder: (c, s) => const CollectionsScreen(),
                routes: [
                  GoRoute(path: 'favorites', builder: (c, s) => const FavoritesScreen()),
                  GoRoute(path: 'archive', builder: (c, s) => const ArchiveScreen()),
                  GoRoute(path: 'trash', builder: (c, s) => const TrashScreen()),
                  GoRoute(path: 'locked', builder: (c, s) => const LockedScreen()),
                  GoRoute(path: 'links', builder: (c, s) => const SharedLinksScreen()),
                ],
              ),
              // Albums live in Collections now; only an album of its own has a page.
              GoRoute(
                path: '/albums',
                redirect: (c, s) => s.uri.path == '/albums' || s.uri.path == '/albums/' ? '/collections' : null,
                builder: (c, s) => const CollectionsScreen(),
                routes: [
                  GoRoute(
                    path: ':id',
                    builder: (c, s) => AlbumScreen(key: ValueKey(s.pathParameters['id']), id: s.pathParameters['id']!),
                  ),
                ],
              ),
            ],
          ),
          StatefulShellBranch(
            routes: [GoRoute(path: '/create', builder: (c, s) => const CreateScreen())],
          ),
        ],
      ),
    ],
  );
  ref.onDispose(router.dispose);
  return router;
});
