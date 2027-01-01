import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:photox/api/models.g.dart';
import 'package:photox/features/memories/memories_controller.dart';
import 'package:photox/features/memories/memories_strip.dart';
import 'package:photox/features/memories/story_screen.dart';

TimelineAsset asset(String id, {String type = 'image', String takenAt = '2024-06-20T10:00:00'}) => TimelineAsset(
  id: id,
  type: type,
  status: 'ready',
  width: 1600,
  height: 1200,
  takenAt: takenAt,
  durationMs: type == 'video' ? 3000 : null,
  isFavorite: false,
  thumbhash: null,
  deletedAt: null,
);

MemoryCard card(String id, {String title = '2 years ago', String subtitle = 'Jun 20, 2024', int items = 4, String accent = '#06b6d4'}) => MemoryCard(
  id: id,
  kind: 'onthisday',
  title: title,
  subtitle: subtitle,
  coverId: '$id-0',
  accent: accent,
  items: [for (var i = 0; i < items; i++) asset('$id-$i')],
);

class _FakeMemories extends MemoriesController {
  _FakeMemories(this.list);
  final List<MemoryCard> list;
  @override
  Future<List<MemoryCard>> build() async => list;
}

Widget _app(Widget child, List<MemoryCard> cards) => ProviderScope(
  overrides: [memoriesProvider.overrideWith(() => _FakeMemories(cards))],
  child: MaterialApp(home: Scaffold(body: child)),
);

void main() {
  group('memories helpers', () {
    test('local date is the API format', () => expect(localDate(DateTime(2026, 7, 4)), '2026-07-04'));
    test('single digits are padded', () => expect(localDate(DateTime(2026, 12, 9)), '2026-12-09'));
    test('the cover comes from the items', () => expect(coverOf(card('a'))?.id, 'a-0'));
    test('a card without items has no cover', () => expect(coverOf(card('a', items: 0)), isNull));
    test('accent colours are parsed', () => expect(accentColor('#f43f5e'), const Color(0xFFF43F5E)));
    test('a broken accent falls back to the brand', () => expect(accentColor('nope'), const Color(0xFF06B6D4)));
    test('the window shape is stable per card id', () => expect(memoryShapeOf('trip:2024-06-10'), memoryShapeOf('trip:2024-06-10')));
    test('every card id lands on a known shape', () {
      for (final id in ['a', 'onthisday:2024', 'trip:2024-06-10_2024-06-14', 'year:2025', 'season:winter', 'place:Porto']) {
        expect(memoryShapeOf(id), inInclusiveRange(0, memoryShapes - 1));
      }
    });
    test('the shapes differ from each other', () {
      final shapes = {for (var i = 0; i < memoryShapes; i++) memoryWindowPath(i, const Size(100, 133)).getBounds()};
      expect(shapes.length, greaterThan(1));
    });
  });

  testWidgets('the strip renders a card per memory', (tester) async {
    FlutterSecureStorage.setMockInitialValues({});
    await tester.pumpWidget(_app(const MemoriesStrip(), [card('a'), card('b', title: 'Trip to Porto', subtitle: 'Jun 2024')]));
    await tester.pump();
    expect(find.byType(MemoryCardTile), findsNWidgets(2));
    expect(find.text('2 years ago'), findsOneWidget);
    expect(find.text('Trip to Porto'), findsOneWidget);
    expect(find.text('Jun 2024'), findsOneWidget);
    expect(find.byType(MemoryWindowClipper), findsNothing);
    expect(tester.widgetList<ClipPath>(find.byType(ClipPath)).where((c) => c.clipper is MemoryWindowClipper).length, 2);
    // Edge to edge: no empty gutter on the right for cards to vanish into.
    final screen = tester.view.physicalSize.width / tester.view.devicePixelRatio;
    expect(tester.getRect(find.byType(ListView)).right, screen);
  });

  testWidgets('an empty feed hides the strip', (tester) async {
    FlutterSecureStorage.setMockInitialValues({});
    await tester.pumpWidget(_app(const MemoriesStrip(), const []));
    await tester.pump();
    expect(find.byType(MemoryCardTile), findsNothing);
  });

  testWidgets('a story advances on tap and closes at the end', (tester) async {
    FlutterSecureStorage.setMockInitialValues({});
    final cards = [card('a', items: 3)];
    await tester.pumpWidget(
      ProviderScope(
        overrides: [memoriesProvider.overrideWith(() => _FakeMemories(cards))],
        child: MaterialApp(
          home: Scaffold(
            body: Builder(
              builder: (context) => Center(
                child: TextButton(
                  onPressed: () => openStory(context, cards: cards),
                  child: const Text('open'),
                ),
              ),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('open'));
    // Not pumpAndSettle: the story advances by itself, so settling would play
    // it to the end.
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
    // One progress bar per photo; a finished one sits at 1.
    List<double?> bars() => tester.widgetList<LinearProgressIndicator>(find.byType(LinearProgressIndicator)).map((w) => w.value).toList();
    expect(bars().length, 3);
    expect(bars()[0], lessThan(1));
    await tester.tapAt(tester.getCenter(find.byType(StoryScreen)) + const Offset(100, 0));
    await tester.pump();
    expect(bars()[0], 1);
    expect(bars()[2], 0);
    // Tapping the left third steps back.
    final box = tester.getRect(find.byType(StoryScreen));
    await tester.tapAt(Offset(box.left + 10, box.center.dy));
    await tester.pump();
    expect(bars()[0], lessThan(1));
    for (var i = 0; i < 3; i++) {
      await tester.tapAt(tester.getCenter(find.byType(StoryScreen)) + const Offset(100, 0));
      await tester.pump();
    }
    await tester.pump(const Duration(milliseconds: 400));
    expect(find.byType(StoryScreen), findsNothing);
  });

  testWidgets('a story offers the viewer hand-off', (tester) async {
    FlutterSecureStorage.setMockInitialValues({});
    final cards = [card('a', items: 3)];
    await tester.pumpWidget(
      ProviderScope(
        overrides: [memoriesProvider.overrideWith(() => _FakeMemories(cards))],
        child: MaterialApp(home: StoryScreen(cards: cards)),
      ),
    );
    await tester.pump();
    expect(find.text('Open in viewer'), findsOneWidget);
  });

  testWidgets('holding pauses the story', (tester) async {
    FlutterSecureStorage.setMockInitialValues({});
    final cards = [card('a', items: 3)];
    await tester.pumpWidget(
      ProviderScope(
        overrides: [memoriesProvider.overrideWith(() => _FakeMemories(cards))],
        child: MaterialApp(home: StoryScreen(cards: cards)),
      ),
    );
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));
    final gesture = await tester.startGesture(tester.getCenter(find.byType(StoryScreen)));
    await tester.pump(const Duration(milliseconds: 700));
    expect(find.byIcon(Icons.pause_rounded), findsOneWidget);
    await gesture.up();
    await tester.pump();
    expect(find.byIcon(Icons.pause_rounded), findsNothing);
  });
}
