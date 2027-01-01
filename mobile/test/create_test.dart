import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:photox/api/client.g.dart';
import 'package:photox/api/models.g.dart';
import 'package:photox/core/session.dart';
import 'package:photox/features/collections/create_screen.dart';
import 'package:photox/features/create/animation_screen.dart';
import 'package:photox/features/create/collage_screen.dart';
import 'package:photox/features/create/create_api.dart';
import 'package:photox/features/create/create_flows.dart';
import 'package:photox/features/create/create_progress_screen.dart';
import 'package:photox/features/create/movie_screen.dart';
import 'package:photox/features/create/remix_screen.dart';
import 'package:photox/features/timeline/timeline_view.dart';

CreateOptions options({bool enabled = true, bool aiReady = false, bool downloading = false}) => CreateOptions.fromJson({
  'enabled': enabled,
  'ai': {'enabled': aiReady || downloading, 'ready': aiReady, 'downloading': downloading},
  'templates': [
    {
      'id': '2a',
      'count': 2,
      'cells': [
        {'x': 0, 'y': 0, 'w': 0.5, 'h': 1},
        {'x': 0.5, 'y': 0, 'w': 0.5, 'h': 1},
      ],
    },
    {
      'id': '2b',
      'count': 2,
      'cells': [
        {'x': 0, 'y': 0, 'w': 1, 'h': 0.5},
        {'x': 0, 'y': 0.5, 'w': 1, 'h': 0.5},
      ],
    },
    {
      'id': '3a',
      'count': 3,
      'cells': [
        {'x': 0, 'y': 0, 'w': 1, 'h': 0.5},
        {'x': 0, 'y': 0.5, 'w': 0.5, 'h': 0.5},
        {'x': 0.5, 'y': 0.5, 'w': 0.5, 'h': 0.5},
      ],
    },
  ],
  'styles': [
    {'key': 'pencil', 'label': 'Pencil', 'description': 'A soft graphite sketch', 'ai': false, 'available': enabled},
    {'key': 'watercolor', 'label': 'Watercolor', 'description': 'Washes of colour', 'ai': false, 'available': enabled},
    {'key': 'anime', 'label': 'Anime', 'description': 'Drawn like a film still', 'ai': true, 'available': enabled && aiReady},
  ],
  'moods': [
    {'key': 'calm', 'label': 'Calm'},
    {'key': 'bright', 'label': 'Upbeat'},
    {'key': 'none', 'label': 'No music'},
  ],
  'limits': {
    'collage': {'min': 2, 'max': 9},
    'movie': {'min': 3, 'max': 50},
    'animation': {'min': 3, 'max': 20},
  },
});

MovieTopic topic(String kind, String label) => MovieTopic(kind: kind, key: label, label: label, count: 12, coverId: 'c-$label');

CreateJob job(String status, {double fraction = 0, String? phase, String? result, String? error}) =>
    CreateJob(id: 7, kind: 'collage', status: status, phase: phase, fraction: fraction, resultAssetId: result, error: error);

class FakeApi extends PhotoxApi {
  FakeApi({this.jobs = const [], this.suggestions}) : super(Dio(BaseOptions(baseUrl: 'http://test')));
  final List<CreateJob> jobs;
  final CreateSuggestions? suggestions;
  int starts = 0, polls = 0;

  @override
  Future<CreateJob> getCreateJobsById(String id, {CancelToken? cancelToken}) async {
    final j = jobs[polls.clamp(0, jobs.length - 1)];
    polls++;
    return j;
  }

  @override
  Future<CreateSuggestions> getCreateSuggestions({CancelToken? cancelToken}) async => suggestions ?? const CreateSuggestions(topics: [], bursts: []);
}

Widget app(Widget child, {FakeApi? api, CreateOptions? opts}) => ProviderScope(
  overrides: [
    apiProvider.overrideWithValue(api ?? FakeApi()),
    authHeadersProvider.overrideWithValue(const {}),
    createOptionsProvider.overrideWith((ref) async => opts ?? options()),
  ],
  child: MaterialApp(home: child),
);

/// Unmounts and lets snackbars and retries time out, so no timer outlives the test.
Future<void> settleOut(WidgetTester tester) async {
  await tester.pumpWidget(const SizedBox());
  await tester.pump(const Duration(seconds: 10));
}

void main() {
  group('pick limits', () {
    test('no rules passes the change through', () {
      final (s, note) = limitPick({'a'}, {'a', 'b', 'c'});
      expect(s, {'a', 'b', 'c'});
      expect(note, isNull);
    });
    test('a cap keeps what was picked and fills up to it', () {
      final (s, note) = limitPick({'a', 'b'}, {'a', 'b', 'c', 'd'}, max: 3);
      expect(s, {'a', 'b', 'c'});
      expect(note, 'You can pick up to 3 photos');
    });
    test('with a max of one the new photo replaces the old', () {
      final (s, note) = limitPick({'a'}, {'a', 'b'}, max: 1);
      expect(s, {'b'});
      expect(note, isNull);
    });
    test('videos are left out with a note', () {
      final (s, note) = limitPick({}, {'p', 'v'}, isVideo: (id) => id == 'v');
      expect(s, {'p'});
      expect(note, contains('only photos'));
    });
    test('a video and a cap both get a note', () {
      final (s, note) = limitPick({}, {'p', 'q', 'v'}, max: 1, isVideo: (id) => id == 'v');
      expect(s.length, 1);
      expect(note, contains('only photos'));
    });
    test('both notes are joined when a cap also bites', () {
      final (_, note) = limitPick({}, {'p', 'q', 'r', 'v'}, max: 2, isVideo: (id) => id == 'v');
      expect(note, allOf(contains('only photos'), contains('up to 2')));
    });
    test('removing is always allowed', () => expect(limitPick({'a', 'b'}, {'a'}, max: 1).$1, {'a'}));
    test('titles hint the range, then count', () {
      expect(pickTitle(0), 'Select photos');
      expect(pickTitle(2), '2 selected');
      expect(pickTitle(0, min: 2, max: 9), 'Select 2 to 9 photos');
      expect(pickTitle(4, min: 2, max: 9), '4 of 9 selected');
      expect(pickTitle(0, max: 1), 'Select a photo');
      expect(pickTitle(1, max: 1), '1 selected');
    });
  });

  group('collage layout', () {
    test('templates are filtered by count', () {
      expect(templatesFor(options(), 2).map((t) => t.id), ['2a', '2b']);
      expect(templatesFor(options(), 3).map((t) => t.id), ['3a']);
      expect(templatesFor(options(), 5), isEmpty);
    });
    test('cells get the same gutters as the server', () {
      final r = collageRects(templatesFor(options(), 2).first, 1000);
      expect(r.first.left, closeTo(12, 1e-9));
      expect(r.first.top, closeTo(12, 1e-9));
      expect(r.last.right, closeTo(1000 - 12, 1e-9));
      // One gutter between the two halves.
      expect(r.last.left - r.first.right, closeTo(12, 1e-9));
    });
    test('the thumbnail painter repaints only on change', () {
      final t = templatesFor(options(), 2);
      final p = TemplateThumbPainter(t.first, color: Colors.black);
      expect(p.shouldRepaint(TemplateThumbPainter(t.first, color: Colors.black)), isFalse);
      expect(p.shouldRepaint(TemplateThumbPainter(t.last, color: Colors.black)), isTrue);
    });
  });

  group('suggestions', () {
    test('topics group by kind in a fixed order', () {
      final g = groupTopics([topic('thing', 'Beach'), topic('person', 'Ana'), topic('recent', 'Last month'), topic('person', 'Bo')]);
      expect(g.map((e) => e.$1), ['Recent', 'People', 'Things']);
      expect(g[1].$2.map((t) => t.label), ['Ana', 'Bo']);
    });
    test('the default title is the topic, dates for last month', () {
      expect(defaultMovieTitle(topic('place', 'Porto')), 'Porto');
      expect(defaultMovieTitle(topic('recent', 'Last month')), '');
      expect(defaultMovieTitle(null), '');
    });
    test('bursts read as a local date and time', () => expect(burstWhen('2024-06-20T15:41:00'), 'Jun 20, 2024, 3:41 PM'));
  });

  group('what can be made', () {
    test('everything is allowed while options load', () => expect(createBlocker('cinematic', null), isNull));
    test('cinematic needs the AI models', () {
      expect(createBlocker('cinematic', options()), contains('AI creations'));
      expect(createBlocker('cinematic', options(downloading: true)), contains('downloading'));
      expect(createBlocker('cinematic', options(aiReady: true)), isNull);
    });
    test('remix works without AI through the classic styles', () {
      expect(createBlocker('remix', options()), isNull);
      expect(firstAvailable(options().styles)?.key, 'pencil');
    });
    test('an admin switch turns it all off but albums', () {
      final off = options(enabled: false);
      expect(createBlocker('collage', off), isNotNull);
      expect(createBlocker('album', off), isNull);
      expect(tileBadge('collage', off), 'Off');
    });
    test('the badge says when models are on the way', () => expect(tileBadge('cinematic', options(downloading: true)), 'Getting ready'));
  });

  group('Create tab', () {
    testWidgets('shows every kind and flags cinematic until AI is ready', (tester) async {
      await tester.pumpWidget(app(const Scaffold(body: CreateScreen())));
      await tester.pumpAndSettle();
      for (final k in createKinds) {
        await tester.scrollUntilVisible(find.text(k.title), 100, scrollable: find.byType(Scrollable).first);
        expect(find.text(k.title), findsOneWidget);
      }
      expect(find.text('Off'), findsOneWidget);
      await tester.tap(find.text('Cinematic photo'));
      await tester.pumpAndSettle();
      expect(find.textContaining('need AI creations'), findsOneWidget);
      await settleOut(tester);
    });

    testWidgets('no badges once AI is ready', (tester) async {
      await tester.pumpWidget(app(const Scaffold(body: CreateScreen()), opts: options(aiReady: true)));
      await tester.pumpAndSettle();
      expect(find.text('Off'), findsNothing);
      await settleOut(tester);
    });
  });

  group('progress', () {
    testWidgets('follows the job to done', (tester) async {
      final api = FakeApi(
        jobs: [
          job('running', fraction: 0.4, phase: 'Making your collage'),
          job('done', fraction: 1, result: 'new-id'),
        ],
      );
      var starts = 0;
      await tester.pumpWidget(
        app(
          CreateProgressScreen(
            noun: 'collage',
            icon: Icons.dashboard_rounded,
            colors: const [Colors.purple, Colors.indigo],
            openResult: false,
            pollEvery: const Duration(milliseconds: 100),
            start: (_) async {
              starts++;
              return 7;
            },
          ),
          api: api,
        ),
      );
      await tester.pump();
      expect(find.text('Making your collage'), findsOneWidget);
      expect(starts, 1);
      await tester.pump(const Duration(milliseconds: 120));
      await tester.pump();
      expect(tester.widget<Text>(find.byKey(const ValueKey('create-phase'))).data, 'Making your collage');
      expect(tester.widget<LinearProgressIndicator>(find.byType(LinearProgressIndicator)).value, closeTo(0.4, 1e-9));
      await tester.pump(const Duration(milliseconds: 120));
      await tester.pump();
      expect(find.text('Your collage is ready'), findsOneWidget);
      expect(find.text('Saved to your photos'), findsOneWidget);
      final polls = api.polls;
      await tester.pump(const Duration(milliseconds: 500));
      expect(api.polls, polls, reason: 'stops polling once done');
    });

    testWidgets('a failure shows the reason and can be retried', (tester) async {
      final api = FakeApi(jobs: [job('failed', error: 'The photo could not be read')]);
      var starts = 0;
      await tester.pumpWidget(
        app(
          CreateProgressScreen(
            noun: 'remix',
            icon: Icons.brush_rounded,
            colors: const [Colors.blue, Colors.indigo],
            openResult: false,
            pollEvery: const Duration(milliseconds: 100),
            start: (_) async {
              starts++;
              return 7;
            },
          ),
          api: api,
        ),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 120));
      await tester.pump();
      expect(find.text("Couldn't make your remix"), findsOneWidget);
      expect(find.text('The photo could not be read'), findsOneWidget);
      await tester.tap(find.text('Try again'));
      await tester.pump();
      expect(starts, 2);
      await tester.pump(const Duration(milliseconds: 120));
    });

    testWidgets('a start that is refused shows the server message', (tester) async {
      await tester.pumpWidget(
        app(
          CreateProgressScreen(
            noun: 'cinematic photo',
            icon: Icons.view_in_ar_rounded,
            colors: const [Colors.green, Colors.teal],
            openResult: false,
            start: (_) async => throw Exception('nope'),
          ),
        ),
      );
      await tester.pump();
      await tester.pump();
      expect(find.text("Couldn't make your cinematic photo"), findsOneWidget);
      expect(find.text('Try again'), findsOneWidget);
    });
  });

  group('editors', () {
    testWidgets('collage switches layouts and swaps photos', (tester) async {
      await tester.pumpWidget(app(CollageScreen(assetIds: const ['a', 'b'], options: options())));
      await tester.pump();
      CollagePreview preview() => tester.widget<CollagePreview>(find.byType(CollagePreview));
      expect(preview().template.id, '2a');
      await tester.tap(find.bySemanticsLabel('Layout 2'));
      await tester.pump();
      expect(preview().template.id, '2b');
      expect(preview().assetIds, ['a', 'b']);
      final cells = find.descendant(of: find.byType(CollagePreview), matching: find.byType(GestureDetector));
      await tester.tap(cells.at(0));
      await tester.pump();
      expect(find.text('Now tap where it should go'), findsOneWidget);
      await tester.tap(cells.at(1));
      await tester.pump();
      expect(preview().assetIds, ['b', 'a']);
      await tester.tap(find.text('Black'));
      await tester.pump();
      expect(preview().background, Colors.black);
    });

    testWidgets('remix starts on the first style and locks AI ones', (tester) async {
      await tester.pumpWidget(app(RemixScreen(assetId: 'a', options: options())));
      await tester.pump();
      Text desc() => tester.widget<Text>(find.byKey(const ValueKey('remix-description')));
      expect(desc().data, 'A soft graphite sketch');
      await tester.tap(find.text('Watercolor'));
      await tester.pump();
      expect(desc().data, 'Washes of colour');
      await tester.tap(find.text('Anime'));
      await tester.pump();
      expect(desc().data, 'Washes of colour');
      expect(find.textContaining('Anime needs AI creations'), findsOneWidget);
      await settleOut(tester);
    });

    testWidgets('movie topics are grouped and open the details sheet', (tester) async {
      final api = FakeApi(
        suggestions: CreateSuggestions(topics: [topic('person', 'Ana'), topic('place', 'Porto')], bursts: const []),
      );
      await tester.pumpWidget(app(MovieScreen(options: options()), api: api));
      await tester.pumpAndSettle();
      expect(find.text('People'), findsOneWidget);
      expect(find.text('Places'), findsOneWidget);
      await tester.ensureVisible(find.text('Porto'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Porto'));
      await tester.pumpAndSettle();
      expect(find.text('Your highlight video'), findsOneWidget);
      expect(tester.widget<TextField>(find.byType(TextField)).controller?.text, 'Porto');
      expect(find.text('No music'), findsOneWidget);
    });

    testWidgets('animation says when there are no bursts', (tester) async {
      await tester.pumpWidget(app(AnimationScreen(options: options())));
      await tester.pumpAndSettle();
      expect(find.textContaining('No bursts yet'), findsOneWidget);
    });

    testWidgets('the movie sheet returns the title and mood', (tester) async {
      MovieDetails? got;
      await tester.pumpWidget(
        app(
          Scaffold(
            body: Builder(
              builder: (c) => TextButton(
                onPressed: () async => got = await showMovieDetails(c, options: options(), title: 'Trip'),
                child: const Text('open'),
              ),
            ),
          ),
        ),
      );
      await tester.tap(find.text('open'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Upbeat'));
      await tester.pump();
      await tester.tap(find.text('Create'));
      await tester.pumpAndSettle();
      expect(got, (title: 'Trip', mood: 'bright'));
    });
  });
}
