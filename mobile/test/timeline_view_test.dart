import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:photox/api/models.g.dart';
import 'package:photox/features/home/shell_signals.dart';
import 'package:photox/features/timeline/autoplay.dart';
import 'package:photox/features/timeline/layout.dart';
import 'package:photox/features/timeline/timeline_controller.dart';
import 'package:photox/features/timeline/timeline_parts.dart';
import 'package:photox/features/timeline/timeline_view.dart';
import 'package:shared_preferences/shared_preferences.dart';

TimelineAsset _asset(String id, String takenAt, {bool fav = false}) => TimelineAsset(
  id: id,
  type: 'image',
  status: 'ready',
  width: 4000,
  height: 3000,
  takenAt: takenAt,
  durationMs: null,
  isFavorite: fav,
  thumbhash: null,
  deletedAt: null,
);

/// [n] photos of [ym], newest day first, three per day.
List<TimelineAsset> _month(String ym, int n) => [for (var i = 0; i < n; i++) _asset('$ym-$i', '$ym-${(20 - i ~/ 3).toString().padLeft(2, '0')}T12:00:00')];

class _FakeTimeline extends TimelineController {
  _FakeTimeline(super.query, this.data);
  final TimelineData data;

  @override
  Future<TimelineData> build() async => data;

  @override
  Future<void> loadMonth(String month) async {}
}

class _AutoplayOff extends AutoplayModeNotifier {
  @override
  AutoplayMode build() => AutoplayMode.off;
}

/// [shell] mimics HomeShell: a bottom bar slot, which strips the system
/// inset from the body's MediaQuery.
Widget _host({bool floating = true, String first = '2024-12', List<Widget> actions = const [], bool shell = false}) {
  final data = TimelineData(
    buckets: [
      TimelineBucket(month: first, count: 6),
      const TimelineBucket(month: '2024-08', count: 4),
    ],
    months: {first: _month(first, 6), '2024-08': _month('2024-08', 4)},
    version: 1,
  );
  return ProviderScope(
    overrides: [timelineProvider(timelineMain).overrideWith(() => _FakeTimeline(timelineMain, data)), autoplayModeProvider.overrideWith(_AutoplayOff.new)],
    child: MaterialApp(
      home: Scaffold(
        extendBody: shell,
        body: TimelineView(title: 'Photos', floatingTop: floating, actions: actions),
        bottomNavigationBar: shell ? const SizedBox(height: 111) : null,
      ),
    ),
  );
}

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues({});
    FlutterSecureStorage.setMockInitialValues({});
  });

  group('selection helpers', () {
    test('toggleAll adds a group, or takes it out when all of it is in', () {
      expect(toggleAll({'a'}, {'b', 'c'}), {'a', 'b', 'c'});
      expect(toggleAll({'a', 'b', 'c'}, {'b', 'c'}), {'a'});
      // Partly selected counts as "not all": the rest gets added.
      expect(toggleAll({'b'}, {'b', 'c'}), {'b', 'c'});
    });

    test('a month select-all covers every photo of the month', () {
      expect(monthSelectionIds(_month('2024-12', 5)), hasLength(5));
    });

    test('short bar labels', () {
      final acts = selectionActionsFor('timeline');
      expect(acts.map(shortActionLabel).take(4), ['Share', 'Add to', 'Delete', 'Favorite']);
    });
  });

  group('grid preferences', () {
    final assets = _month('2024-12', 9);

    test('dates off: no day headers, rows run across days', () {
      final z = zoomLevels[defaultZoom];
      final withDays = layoutMonth(month: '2024-12', monthIndex: 0, assets: assets, firstGlobal: 0, width: 400, zoom: z.withPrefs(days: true, features: true));
      final noDays = layoutMonth(month: '2024-12', monthIndex: 0, assets: assets, firstGlobal: 0, width: 400, zoom: z.withPrefs(days: false, features: true));
      expect(withDays.where((i) => i.kind == ItemKind.day), hasLength(3));
      expect(noDays.where((i) => i.kind == ItemKind.day), isEmpty);
      // 9 photos in 4 columns: 3 rows instead of one short row per day.
      expect(noDays.where((i) => i.kind == ItemKind.row), hasLength(3));
    });

    test('a level cannot be given days or features it does not have', () {
      final months = zoomLevels[0].withPrefs(days: true, features: true);
      expect(months.days, isFalse);
      expect(months.features, isFalse);
      expect(zoomLevels[defaultZoom].withPrefs(days: true, features: false).features, isFalse);
    });

    test('equal preference levels still hit the month cache', () {
      final cache = MonthLayoutCache();
      const buckets = [TimelineBucket(month: '2024-12', count: 9)];
      final a = TimelineLayout.build(
        buckets: buckets,
        months: {'2024-12': assets},
        width: 400,
        zoom: zoomLevels[defaultZoom].withPrefs(days: false, features: true),
        cache: cache,
      );
      final b = TimelineLayout.build(
        buckets: buckets,
        months: {'2024-12': assets},
        width: 400,
        zoom: zoomLevels[defaultZoom].withPrefs(days: false, features: true),
        cache: cache,
      );
      expect(identical(a.items[1], b.items[1]), isTrue);
    });
  });

  group('floating top', () {
    testWidgets('shows the month in view; tapping it selects the whole month', (tester) async {
      await tester.pumpWidget(_host());
      await tester.pumpAndSettle();
      final pill = find.byKey(const ValueKey('month-pill'));
      expect(pill, findsOneWidget);
      expect(find.descendant(of: pill, matching: find.text('December 2024')), findsOneWidget);
      expect(find.byTooltip('Grid options'), findsOneWidget);

      await tester.tap(pill);
      await tester.pumpAndSettle();
      expect(find.text('6 selected'), findsOneWidget);
      // The action bar replaces the nav.
      for (final l in ['Share', 'Add to', 'Delete', 'Favorite', 'More']) {
        expect(find.descendant(of: find.byKey(const ValueKey('action-bar')), matching: find.text(l)), findsOneWidget);
      }
      final container = ProviderScope.containerOf(tester.element(find.byType(TimelineView)));
      expect(container.read(navHiddenProvider), isNotEmpty);

      // Tapping again unselects the month and leaves selection mode.
      await tester.tap(find.byKey(const ValueKey('month-pill')));
      await tester.pumpAndSettle();
      expect(find.textContaining('selected'), findsNothing);
      expect(container.read(navHiddenProvider), isEmpty);
    });

    testWidgets('a month header in the grid selects its month too', (tester) async {
      await tester.pumpWidget(_host());
      await tester.pumpAndSettle();
      await tester.tap(find.byType(MonthHeader).first);
      await tester.pumpAndSettle();
      expect(find.text('6 selected'), findsOneWidget);
      // The count stays on one line in its pill.
      final text = tester.widget<Text>(find.text('6 selected'));
      expect(text.maxLines, 1);
    });

    testWidgets('the grid menu toggles day headers and saves the choice', (tester) async {
      await tester.pumpWidget(_host());
      await tester.pumpAndSettle();
      expect(find.byType(DayHeader), findsNothing);
      await tester.tap(find.byTooltip('Grid options'));
      await tester.pumpAndSettle();
      expect(find.text('Personalize your grid'), findsOneWidget);
      expect(find.text('Comfortable'), findsOneWidget);
      await tester.tap(find.text('Show dates'));
      await tester.pumpAndSettle();
      expect(find.byType(DayHeader), findsWidgets);
      expect((await SharedPreferences.getInstance()).getBool('px.grid.days'), isTrue);
    });

    testWidgets('fits a 412 dp phone at 1.3x text with a busy backup label', (tester) async {
      tester.view.physicalSize = const Size(412 * 3, 915 * 3);
      tester.view.devicePixelRatio = 3;
      tester.platformDispatcher.textScaleFactorTestValue = 1.3;
      addTearDown(tester.view.reset);
      addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
      // Stands in for "Backing up · 12,345" next to the avatar.
      await tester.pumpWidget(_host(first: '2024-09', actions: const [SizedBox(width: 180, height: 20)]));
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      expect(find.byKey(const ValueKey('month-pill')), findsOneWidget);
      await tester.tap(find.byKey(const ValueKey('month-pill')));
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      expect(find.text('6 selected'), findsOneWidget);
      expect(tester.getRect(find.byKey(const ValueKey('action-bar'))).right, lessThanOrEqualTo(412));
    });

    testWidgets('the account and backup rows live in the grid menu, not on the grid', (tester) async {
      await tester.pumpWidget(_host(actions: const [Text('Backed up')]));
      await tester.pumpAndSettle();
      expect(find.text('Backed up'), findsNothing);
      expect(find.text('Account and settings'), findsNothing);
      await tester.tap(find.byTooltip('Grid options'));
      await tester.pumpAndSettle();
      expect(find.text('Backed up'), findsOneWidget);
      expect(find.text('Account and settings'), findsOneWidget);
    });

    testWidgets('the month pill is centred and not bold', (tester) async {
      await tester.pumpWidget(_host());
      await tester.pumpAndSettle();
      final pill = tester.getRect(find.byKey(const ValueKey('month-pill')));
      expect(pill.center.dx, moreOrLessEquals(400, epsilon: 1));
      final style = tester.widget<Text>(find.descendant(of: find.byKey(const ValueKey('month-pill')), matching: find.byType(Text))).style!;
      expect(style.fontWeight, FontWeight.w400);
    });

    testWidgets('the selection bar clears a 3-button nav bar inside the shell', (tester) async {
      tester.view.physicalSize = const Size(412 * 3, 915 * 3);
      tester.view.devicePixelRatio = 3;
      tester.view.padding = const FakeViewPadding(top: 24 * 3, bottom: 48 * 3);
      tester.view.viewPadding = const FakeViewPadding(top: 24 * 3, bottom: 48 * 3);
      addTearDown(tester.view.reset);
      await tester.pumpWidget(_host(shell: true));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('month-pill')));
      await tester.pumpAndSettle();
      expect(find.text('6 selected'), findsOneWidget);
      final bar = tester.getRect(find.byKey(const ValueKey('action-bar')));
      expect(bar.bottom, lessThanOrEqualTo(915 - 48));
      expect(bar.bottom, greaterThanOrEqualTo(915 - 48 - 12));
    });

    testWidgets('the grid menu scrolls instead of overflowing in landscape', (tester) async {
      tester.view.physicalSize = const Size(915 * 3, 412 * 3);
      tester.view.devicePixelRatio = 3;
      addTearDown(tester.view.reset);
      await tester.pumpWidget(_host());
      await tester.pumpAndSettle();
      await tester.tap(find.byTooltip('Grid options'));
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      expect(find.text('Personalize your grid'), findsOneWidget);
    });

    testWidgets('other views keep their title bar', (tester) async {
      await tester.pumpWidget(_host(floating: false));
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('month-pill')), findsNothing);
      expect(find.text('Photos'), findsOneWidget);
    });
  });
}
