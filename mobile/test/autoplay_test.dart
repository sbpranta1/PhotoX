import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:photox/api/models.g.dart';
import 'package:photox/features/timeline/autoplay.dart';
import 'package:photox/features/timeline/timeline_parts.dart';
import 'package:shared_preferences/shared_preferences.dart';

TimelineAsset asset({String type = 'image', bool? hasClip, String? live}) => TimelineAsset(
  id: 'a1',
  type: type,
  status: 'ready',
  width: 100,
  height: 100,
  takenAt: '2026-12-31T10:00:00',
  durationMs: type == 'video' ? 5000 : null,
  isFavorite: false,
  thumbhash: null,
  deletedAt: null,
  livePhotoVideoId: live,
  hasClip: hasClip,
);

class FakeSlot implements AutoplaySlot {
  FakeSlot(this.clipId);
  @override
  final String clipId;
  bool active = false;
  @override
  void setActive(bool a) => active = a;
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  group('clip choice', () {
    test('a video plays its own clip once the server made one', () {
      expect(autoplayClipId(asset(type: 'video', hasClip: true)), 'a1');
      expect(autoplayClipId(asset(type: 'video', hasClip: false)), isNull);
      expect(autoplayClipId(asset(type: 'video')), isNull, reason: 'older server: no clip field');
    });
    test('a Live Photo plays its motion half, a plain photo nothing', () {
      expect(autoplayClipId(asset(live: 'm1', hasClip: true)), 'm1');
      expect(autoplayClipId(asset(live: 'm1')), isNull, reason: 'motion half has no clip yet');
      expect(autoplayClipId(asset()), isNull);
    });
  });

  group('coordinator', () {
    test('at most two play: the most visible ones', () {
      final c = AutoplayCoordinator();
      final a = FakeSlot('a'), b = FakeSlot('b'), d = FakeSlot('d');
      c.report(a, 0.7, 300);
      c.report(b, 1, 100);
      c.report(d, 0.9, 200);
      c.apply();
      expect([a.active, b.active, d.active], [false, true, true]);
      c.dispose();
    });
    test('a tile mostly off screen does not play', () {
      final c = AutoplayCoordinator();
      final a = FakeSlot('a');
      c.report(a, 0.4, 0);
      c.apply();
      expect(a.active, isFalse);
      c.report(a, 0.8, 0);
      c.apply();
      expect(a.active, isTrue);
      c.report(a, 0, 0);
      c.apply();
      expect(a.active, isFalse);
      c.dispose();
    });
    test('nothing new starts while flinging; what plays keeps playing', () {
      final c = AutoplayCoordinator();
      final a = FakeSlot('a'), b = FakeSlot('b');
      c.report(a, 1, 0);
      c.apply();
      c.setScrolling(true);
      c.report(b, 1, 50);
      c.apply();
      expect([a.active, b.active], [true, false]);
      c.setScrolling(false);
      c.apply();
      expect(b.active, isTrue);
      c.dispose();
    });
    test('a clip that failed to open is skipped, then tried again after a back-off', () {
      final c = AutoplayCoordinator();
      var t = DateTime(2026);
      c.now = () => t;
      final a = FakeSlot('a'), b = FakeSlot('b');
      c.report(a, 1, 0);
      c.report(b, 1, 10);
      c.apply();
      expect([a.active, b.active], [true, true]);
      c.failed(a);
      c.apply();
      expect(a.active, isFalse);
      expect(c.isBroken('a'), isTrue);
      t = t.add(const Duration(seconds: 31));
      expect(c.isBroken('a'), isFalse);
      c.apply();
      expect(a.active, isTrue);
      // A second failure waits longer.
      c.failed(a);
      t = t.add(const Duration(seconds: 31));
      expect(c.isBroken('a'), isTrue);
      t = t.add(const Duration(seconds: 30));
      expect(c.isBroken('a'), isFalse);
      c.dispose();
    });
    test('removing a playing tile stops it, dispose stops all', () {
      final c = AutoplayCoordinator();
      final a = FakeSlot('a'), b = FakeSlot('b');
      c.report(a, 1, 0);
      c.report(b, 1, 10);
      c.apply();
      c.remove(a);
      expect(a.active, isFalse);
      c.dispose();
      expect(b.active, isFalse);
    });
  });

  group('setting', () {
    setUp(() => SharedPreferences.setMockInitialValues({}));

    test('Wi-Fi only by default, and only on Wi-Fi', () async {
      final wifi = ProviderContainer(overrides: [onWifiProvider.overrideWith((ref) => Stream.value(true))]);
      final cell = ProviderContainer(overrides: [onWifiProvider.overrideWith((ref) => Stream.value(false))]);
      addTearDown(wifi.dispose);
      addTearDown(cell.dispose);
      expect(wifi.read(autoplayModeProvider), AutoplayMode.wifi);
      wifi.listen(onWifiProvider, (_, _) {});
      cell.listen(onWifiProvider, (_, _) {});
      await Future<void>.delayed(Duration.zero);
      expect(wifi.read(autoplayAllowedProvider), isTrue);
      expect(cell.read(autoplayAllowedProvider), isFalse);
      await cell.read(autoplayModeProvider.notifier).set(AutoplayMode.always);
      expect(cell.read(autoplayAllowedProvider), isTrue);
      await wifi.read(autoplayModeProvider.notifier).set(AutoplayMode.off);
      expect(wifi.read(autoplayAllowedProvider), isFalse);
    });

    test('the choice is remembered', () async {
      final a = ProviderContainer();
      addTearDown(a.dispose);
      a.read(autoplayModeProvider);
      await a.read(autoplayModeProvider.notifier).set(AutoplayMode.always);
      final b = ProviderContainer();
      addTearDown(b.dispose);
      b.read(autoplayModeProvider);
      await Future<void>.delayed(Duration.zero);
      await Future<void>.delayed(Duration.zero);
      expect(b.read(autoplayModeProvider), AutoplayMode.always);
    });

    testWidgets('account row opens the choices and saves one', (tester) async {
      await tester.pumpWidget(const ProviderScope(child: MaterialApp(home: Scaffold(body: AutoplayTile()))));
      await tester.pumpAndSettle();
      expect(find.text('Autoplay videos'), findsOneWidget);
      expect(find.text('On Wi-Fi only'), findsOneWidget);
      await tester.tap(find.text('Autoplay videos'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Always'));
      await tester.pumpAndSettle();
      expect((await SharedPreferences.getInstance()).getString(AutoplayModeNotifier.prefKey), 'always');
      expect(find.text('Also on mobile data'), findsOneWidget);
    });
  });

  group('grid tile', () {
    Widget tile(TimelineAsset a, {bool feature = true, bool selecting = false}) => ProviderScope(
      overrides: [autoplayModeProvider.overrideWith(() => _Off())],
      child: MaterialApp(
        home: Center(
          child: SizedBox.square(
            dimension: 200,
            child: TimelineTile(asset: a, heroTag: 'h', selecting: selecting, selected: false, small: false, feature: feature, onTap: () {}),
          ),
        ),
      ),
    );

    testWidgets('only big tiles with a clip get a player slot', (tester) async {
      await tester.pumpWidget(tile(asset(type: 'video', hasClip: true)));
      expect(find.byType(AutoplayClip), findsOneWidget);
      await tester.pumpWidget(tile(asset(type: 'video', hasClip: true), feature: false));
      expect(find.byType(AutoplayClip), findsNothing);
      await tester.pumpWidget(tile(asset(live: 'm1', hasClip: true), selecting: true));
      expect(find.byType(AutoplayClip), findsNothing);
      await tester.pumpWidget(tile(asset(live: 'm1')));
      expect(find.byType(AutoplayClip), findsNothing, reason: 'motion half has no clip yet');
      await tester.pumpWidget(tile(asset(live: 'm1', hasClip: true)));
      expect(find.byType(AutoplayClip), findsOneWidget);
      await tester.pumpWidget(const SizedBox());
      await tester.pump(const Duration(seconds: 5));
    });
  });
}

class _Off extends AutoplayModeNotifier {
  @override
  AutoplayMode build() => AutoplayMode.off;
}
