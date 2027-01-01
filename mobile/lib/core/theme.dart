import 'package:cupertino_ui/cupertino_ui.dart' show CupertinoPageTransitionsBuilder;
import 'package:material_ui/material_ui.dart';
import 'package:dynamic_color/dynamic_color.dart';
import 'package:flutter/foundation.dart' show defaultTargetPlatform;
import 'package:flutter/services.dart';

/// Status and navigation bar style for the whole app. Both bars are
/// transparent so photos run under them, Android's 3-button bar included
/// (the stock dark/light presets paint that bar solid black, which hid the
/// bottom of the floating nav). Android still lays its own faint scrim under
/// the 3 buttons so they stay readable over bright photos.
SystemUiOverlayStyle overlayStyleFor({required bool dark}) => SystemUiOverlayStyle(
  statusBarColor: Colors.transparent,
  statusBarIconBrightness: dark ? Brightness.light : Brightness.dark,
  statusBarBrightness: dark ? Brightness.dark : Brightness.light,
  systemNavigationBarColor: Colors.transparent,
  systemNavigationBarDividerColor: Colors.transparent,
  systemNavigationBarIconBrightness: dark ? Brightness.light : Brightness.dark,
  systemNavigationBarContrastEnforced: true,
);

/// PhotoX design system. Matches the web app (cyan brand, indigo accent, zinc
/// neutrals) and leans dark-first: photos look best on near-black.
abstract final class Px {
  static const brand = Color(0xFF06B6D4);
  static const brandDeep = Color(0xFF0891B2);
  static const accent = Color(0xFF6366F1);
  static const favorite = Color(0xFFF43F5E);

  // Spacing scale (4pt grid).
  static const s1 = 4.0, s2 = 8.0, s3 = 12.0, s4 = 16.0, s5 = 20.0, s6 = 24.0, s8 = 32.0, s10 = 40.0;

  // Corner radii.
  static const rSm = 10.0, rMd = 16.0, rLg = 24.0, rXl = 32.0;

  // Motion. Emphasized curves follow Material 3; durations are short so the
  // app feels immediate rather than "animated".
  static const fast = Duration(milliseconds: 150);
  static const medium = Duration(milliseconds: 280);
  static const slow = Duration(milliseconds: 420);
  static const emphasized = Cubic(0.2, 0, 0, 1);
  static const emphasizedDecel = Cubic(0.05, 0.7, 0.1, 1);
  static const emphasizedAccel = Cubic(0.3, 0, 0.8, 0.15);

  /// Grid gap between thumbnails, like Google Photos (hairline, not a border).
  static const gridGap = 2.0;
}

/// The bundled face for Android and desktop; iPhone and Mac use the system's
/// SF Pro, which Flutter picks when the family is left unset.
String? fontFamilyFor(TargetPlatform platform) => switch (platform) {
  TargetPlatform.iOS || TargetPlatform.macOS => null,
  _ => 'Inter',
};

/// A modern type scale on top of Material 3: big, bold, tightly tracked titles
/// and calmer body text. Material's default tracking (+0.5 on body text) reads
/// loose with both Inter and SF, so everything is pulled in; SF gets Apple's own
/// tracking values, since Flutter does not apply them for the system font.
TextTheme tuneTextTheme(TextTheme t, TargetPlatform platform) {
  final sf = fontFamilyFor(platform) == null;
  TextStyle? s(TextStyle? x, {double? size, FontWeight? w, required double inter, required double apple, double? height}) =>
      x?.copyWith(fontSize: size, fontWeight: w, letterSpacing: sf ? apple : inter, height: height);
  return t.copyWith(
    displayLarge: s(t.displayLarge, w: FontWeight.w400, inter: -1.6, apple: -1.2),
    displayMedium: s(t.displayMedium, w: FontWeight.w400, inter: -1.2, apple: -0.9),
    displaySmall: s(t.displaySmall, w: FontWeight.w700, inter: -1.0, apple: -0.8),
    // The expanded title of every large app bar ("Photos", "Collections").
    headlineLarge: s(t.headlineLarge, size: 34, w: FontWeight.w700, inter: -0.9, apple: -0.6, height: 1.15),
    headlineMedium: s(t.headlineMedium, size: 30, w: FontWeight.w700, inter: -0.8, apple: -0.5, height: 1.15),
    headlineSmall: s(t.headlineSmall, w: FontWeight.w700, inter: -0.5, apple: -0.4),
    titleLarge: s(t.titleLarge, w: FontWeight.w600, inter: -0.35, apple: -0.4),
    titleMedium: s(t.titleMedium, w: FontWeight.w600, inter: -0.15, apple: -0.3),
    titleSmall: s(t.titleSmall, w: FontWeight.w600, inter: -0.05, apple: -0.2),
    bodyLarge: s(t.bodyLarge, inter: -0.1, apple: -0.35),
    bodyMedium: s(t.bodyMedium, inter: 0, apple: -0.15),
    bodySmall: s(t.bodySmall, inter: 0.1, apple: 0),
    labelLarge: s(t.labelLarge, w: FontWeight.w600, inter: 0, apple: -0.2),
    labelMedium: s(t.labelMedium, inter: 0.1, apple: -0.05),
    labelSmall: s(t.labelSmall, inter: 0.2, apple: 0.05),
  );
}

ThemeData buildTheme(Brightness brightness, {ColorScheme? dynamicScheme, TargetPlatform? platform}) {
  final dark = brightness == Brightness.dark;
  final target = platform ?? defaultTargetPlatform;
  var scheme =
      dynamicScheme?.harmonized() ?? ColorScheme.fromSeed(seedColor: Px.brand, brightness: brightness, dynamicSchemeVariant: DynamicSchemeVariant.tonalSpot);
  if (dark) {
    // Near-black surfaces: OLED friendly and photos pop. Containers stay
    // slightly lifted so cards and sheets still read as layers.
    scheme = scheme.copyWith(
      surface: const Color(0xFF0B0B0D),
      surfaceContainerLowest: const Color(0xFF000000),
      surfaceContainerLow: const Color(0xFF121215),
      surfaceContainer: const Color(0xFF17171B),
      surfaceContainerHigh: const Color(0xFF1E1E23),
      surfaceContainerHighest: const Color(0xFF26262C),
    );
  }

  final base = ThemeData(
    useMaterial3: true,
    colorScheme: scheme,
    brightness: brightness,
    platform: target,
    fontFamily: fontFamilyFor(target),
    visualDensity: VisualDensity.standard,
    splashFactory: InkSparkle.splashFactory,
  );
  final text = tuneTextTheme(base.textTheme.apply(bodyColor: scheme.onSurface, displayColor: scheme.onSurface), target);

  return base.copyWith(
    scaffoldBackgroundColor: scheme.surface,
    textTheme: text,
    appBarTheme: AppBarTheme(
      backgroundColor: Colors.transparent,
      surfaceTintColor: Colors.transparent,
      elevation: 0,
      scrolledUnderElevation: 0,
      centerTitle: false,
      systemOverlayStyle: overlayStyleFor(dark: dark),
      titleTextStyle: text.titleLarge?.copyWith(fontWeight: FontWeight.w700),
    ),
    navigationBarTheme: NavigationBarThemeData(
      backgroundColor: Colors.transparent,
      surfaceTintColor: Colors.transparent,
      elevation: 0,
      height: 68,
      indicatorColor: scheme.primary.withValues(alpha: 0.18),
      labelBehavior: NavigationDestinationLabelBehavior.alwaysShow,
      labelTextStyle: WidgetStateProperty.resolveWith(
        (s) => text.labelMedium?.copyWith(
          fontWeight: s.contains(WidgetState.selected) ? FontWeight.w700 : FontWeight.w500,
          color: s.contains(WidgetState.selected) ? scheme.onSurface : scheme.onSurfaceVariant,
        ),
      ),
    ),
    navigationRailTheme: NavigationRailThemeData(
      backgroundColor: Colors.transparent,
      indicatorColor: scheme.primary.withValues(alpha: 0.18),
      labelType: NavigationRailLabelType.all,
    ),
    inputDecorationTheme: InputDecorationTheme(
      filled: true,
      fillColor: scheme.surfaceContainerHigh.withValues(alpha: dark ? 0.9 : 0.6),
      contentPadding: const EdgeInsets.symmetric(horizontal: Px.s4, vertical: Px.s4),
      border: OutlineInputBorder(borderRadius: BorderRadius.circular(Px.rMd), borderSide: BorderSide.none),
      enabledBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(Px.rMd),
        borderSide: BorderSide(color: scheme.outlineVariant.withValues(alpha: 0.4)),
      ),
      focusedBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(Px.rMd),
        borderSide: BorderSide(color: scheme.primary, width: 1.6),
      ),
      errorBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(Px.rMd),
        borderSide: BorderSide(color: scheme.error),
      ),
      hintStyle: TextStyle(color: scheme.onSurfaceVariant.withValues(alpha: 0.7)),
    ),
    filledButtonTheme: FilledButtonThemeData(
      style: FilledButton.styleFrom(
        minimumSize: const Size(64, 52),
        padding: const EdgeInsets.symmetric(horizontal: Px.s6),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(Px.rMd)),
        textStyle: text.labelLarge?.copyWith(fontWeight: FontWeight.w600, fontSize: 16),
      ),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: OutlinedButton.styleFrom(
        minimumSize: const Size(64, 52),
        padding: const EdgeInsets.symmetric(horizontal: Px.s6),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(Px.rMd)),
        side: BorderSide(color: scheme.outlineVariant),
        textStyle: text.labelLarge?.copyWith(fontWeight: FontWeight.w600, fontSize: 16),
      ),
    ),
    textButtonTheme: TextButtonThemeData(
      style: TextButton.styleFrom(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(Px.rSm)),
        textStyle: text.labelLarge?.copyWith(fontWeight: FontWeight.w600),
      ),
    ),
    cardTheme: CardThemeData(
      elevation: 0,
      color: scheme.surfaceContainer,
      surfaceTintColor: Colors.transparent,
      margin: EdgeInsets.zero,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(Px.rLg)),
      clipBehavior: Clip.antiAlias,
    ),
    bottomSheetTheme: BottomSheetThemeData(
      backgroundColor: scheme.surfaceContainerLow,
      surfaceTintColor: Colors.transparent,
      showDragHandle: true,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(Px.rXl))),
    ),
    dialogTheme: DialogThemeData(
      backgroundColor: scheme.surfaceContainerHigh,
      surfaceTintColor: Colors.transparent,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(Px.rLg)),
    ),
    snackBarTheme: SnackBarThemeData(
      behavior: SnackBarBehavior.floating,
      backgroundColor: scheme.inverseSurface,
      contentTextStyle: text.bodyMedium?.copyWith(color: scheme.onInverseSurface),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(Px.rMd)),
      insetPadding: const EdgeInsets.fromLTRB(Px.s4, 0, Px.s4, Px.s4),
    ),
    chipTheme: ChipThemeData(
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(Px.rSm)),
      side: BorderSide(color: scheme.outlineVariant.withValues(alpha: 0.5)),
    ),
    dividerTheme: DividerThemeData(color: scheme.outlineVariant.withValues(alpha: 0.35), thickness: 1, space: 1),
    listTileTheme: ListTileThemeData(
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(Px.rMd)),
      contentPadding: const EdgeInsets.symmetric(horizontal: Px.s4),
    ),
    pageTransitionsTheme: const PageTransitionsTheme(
      builders: {
        TargetPlatform.android: PredictiveBackPageTransitionsBuilder(),
        TargetPlatform.iOS: CupertinoPageTransitionsBuilder(),
        TargetPlatform.macOS: CupertinoPageTransitionsBuilder(),
        TargetPlatform.windows: FadeForwardsPageTransitionsBuilder(),
        TargetPlatform.linux: FadeForwardsPageTransitionsBuilder(),
      },
    ),
  );
}
