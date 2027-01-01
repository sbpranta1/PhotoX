import 'package:dynamic_color/dynamic_color.dart';
import 'package:flutter/gestures.dart' show PointerDeviceKind;
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../core/theme.dart';
import '../features/security/app_lock.dart';
import 'router.dart';

class PhotoxApp extends ConsumerWidget {
  const PhotoxApp({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final router = ref.watch(routerProvider);
    // Android 12+ wallpaper colours when available; PhotoX cyan otherwise.
    return DynamicColorBuilder(
      builder: (light, dark) => MaterialApp.router(
        title: 'PhotoX',
        debugShowCheckedModeBanner: false,
        themeMode: ThemeMode.system,
        theme: buildTheme(Brightness.light, dynamicScheme: light),
        darkTheme: buildTheme(Brightness.dark, dynamicScheme: dark),
        routerConfig: router,
        scrollBehavior: const _PxScrollBehavior(),
        // Above every route, so no screen can appear before the lock is cleared.
        // The overlay style covers screens without an app bar (Photos); app
        // bars inside still set their own.
        builder: (context, child) => AnnotatedRegion<SystemUiOverlayStyle>(
          value: overlayStyleFor(dark: Theme.of(context).brightness == Brightness.dark),
          child: AppLock(child: child ?? const SizedBox.shrink()),
        ),
      ),
    );
  }
}

/// Mouse and trackpad drag-scrolling on desktop, so the grid behaves the
/// same everywhere; iOS-style bounce on every platform for a softer feel.
class _PxScrollBehavior extends MaterialScrollBehavior {
  const _PxScrollBehavior();

  @override
  Set<PointerDeviceKind> get dragDevices => PointerDeviceKind.values.toSet();

  @override
  ScrollPhysics getScrollPhysics(BuildContext context) => const BouncingScrollPhysics(parent: AlwaysScrollableScrollPhysics());
}
