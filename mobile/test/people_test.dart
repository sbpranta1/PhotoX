import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:photox/api/models.g.dart';
import 'package:photox/features/people/asset_people.dart';
import 'package:photox/features/people/people_controller.dart';
import 'package:photox/features/people/people_screen.dart';
import 'package:photox/features/people/person_screen.dart';

Person person(String id, {String? name, bool hidden = false, double photos = 4}) =>
    Person(id: id, name: name, isHidden: hidden, coverFaceId: null, faceCount: photos, photoCount: photos);

PeopleList list(List<Person> people, {bool enabled = true, double unassigned = 0}) => PeopleList(enabled: enabled, people: people, unassignedFaces: unassigned);

AssetFace face(String id, {String? personId, String? personName}) =>
    AssetFace(id: id, assetId: 'a1', personId: personId, personName: personName, x: 10, y: 10, w: 50, h: 50, score: 0.95);

/// Photos of a person, pre-loaded so nothing has to reach the network.
class _FakeAssets extends PersonAssetsController {
  _FakeAssets(super.personId, this.loaded);
  final PersonAssetsState loaded;
  @override
  Future<PersonAssetsState> build() async => loaded;
}

Widget scaffold(Widget child) => MaterialApp(home: Scaffold(body: child));

/// The People grid over a fixed set of people. [visible] is what the screen
/// asks for first; [all] is what the hidden-people toggle reveals.
Widget peopleHost(List<Person> visible, {List<Person>? all, bool enabled = true}) => ProviderScope(
  overrides: [
    peopleProvider(false).overrideWith((ref) => list(visible, enabled: enabled)),
    peopleProvider(true).overrideWith((ref) => list(all ?? visible, enabled: enabled)),
  ],
  child: scaffold(const PeopleScreen()),
);

Widget stripHost(List<Person> people, {bool enabled = true}) => ProviderScope(
  overrides: [peopleProvider(false).overrideWith((ref) => list(people, enabled: enabled))],
  child: scaffold(const PeopleStrip()),
);

/// One person with their photos already loaded, ready to pump.
Widget personHost(Person p, {PersonAssetsState assets = const PersonAssetsState(), List<Person> others = const []}) => ProviderScope(
  overrides: [
    personProvider(p.id).overrideWith((ref) => p),
    peopleProvider(true).overrideWith((ref) => list([p, ...others])),
    peopleProvider(false).overrideWith((ref) => list([p, ...others])),
    personAssetsProvider(p.id).overrideWith(() => _FakeAssets(p.id, assets)),
  ],
  child: scaffold(PersonScreen(id: p.id)),
);

Widget assetPeopleHost(List<AssetFace> faces, {bool enabled = true, List<Person> people = const []}) => ProviderScope(
  overrides: [
    peopleProvider(true).overrideWith((ref) => list(people, enabled: enabled)),
    assetFacesProvider('a1').overrideWith((ref) => faces),
  ],
  child: scaffold(const AssetPeople(assetId: 'a1')),
);

void main() {
  setUp(() => FlutterSecureStorage.setMockInitialValues({}));

  group('people grid', () {
    testWidgets('says face grouping is off instead of looking empty', (tester) async {
      await tester.pumpWidget(peopleHost([], enabled: false));
      await tester.pump();
      expect(find.text('Face grouping is off'), findsOneWidget);
      expect(find.byType(PersonTile), findsNothing);
    });

    testWidgets('explains the wait when it is on but nobody is found yet', (tester) async {
      await tester.pumpWidget(peopleHost([]));
      await tester.pump();
      expect(find.text('No people yet'), findsOneWidget);
    });

    testWidgets('shows names, invites one for the unnamed, and counts photos', (tester) async {
      await tester.pumpWidget(peopleHost([person('1', name: 'Grandma', photos: 12), person('2')]));
      await tester.pump();
      expect(find.text('Grandma'), findsOneWidget);
      expect(find.text('Add a name'), findsOneWidget);
      expect(find.text('12'), findsOneWidget);
      expect(find.byType(PersonTile), findsNWidgets(2));
    });

    testWidgets('hidden people are out of the way until the eye is tapped', (tester) async {
      final shown = person('1', name: 'Grandma');
      await tester.pumpWidget(
        peopleHost(
          [shown],
          all: [
            shown,
            person('2', name: 'Nobody', hidden: true),
          ],
        ),
      );
      await tester.pump();
      expect(find.text('Nobody'), findsNothing);
      await tester.tap(find.byTooltip('Show hidden people'));
      await tester.pump();
      expect(find.text('Nobody'), findsOneWidget);
      await tester.tap(find.byTooltip('Hide hidden people'));
      await tester.pump();
      expect(find.text('Nobody'), findsNothing);
    });
  });

  group('people strip', () {
    testWidgets('keeps the search tab unchanged while the feature is off', (tester) async {
      await tester.pumpWidget(stripHost([person('1', name: 'Grandma')], enabled: false));
      await tester.pump();
      expect(find.text('People'), findsNothing);
    });

    testWidgets('lists the first faces and offers See all once there are many', (tester) async {
      await tester.pumpWidget(stripHost([for (var i = 0; i < 9; i++) person('p$i', name: 'Person $i')]));
      await tester.pump();
      expect(find.text('People'), findsOneWidget);
      expect(find.text('See all'), findsOneWidget);
      expect(find.text('Person 0'), findsOneWidget);
    });

    testWidgets('no See all for a handful of people', (tester) async {
      await tester.pumpWidget(stripHost([person('1', name: 'Grandma'), person('2', name: 'Sam')]));
      await tester.pump();
      expect(find.text('See all'), findsNothing);
      expect(find.text('Grandma'), findsOneWidget);
    });
  });

  group('person screen', () {
    testWidgets('header carries the name and the photo count', (tester) async {
      await tester.pumpWidget(personHost(person('1', name: 'Grandma', photos: 7)));
      await tester.pump();
      expect(find.text('Grandma'), findsNWidgets(2));
      expect(find.text('7 photos'), findsOneWidget);
    });

    testWidgets('an unnamed person is asked about rather than left blank', (tester) async {
      await tester.pumpWidget(personHost(person('1')));
      await tester.pump();
      expect(find.text('Add a name'), findsNWidgets(2));
      await tester.tap(find.byTooltip('Rename'));
      await tester.pumpAndSettle();
      expect(find.text('Who is this?'), findsOneWidget);
      expect(find.widgetWithText(TextField, 'Name'), findsOneWidget);
      await tester.tap(find.text('Cancel'));
      await tester.pumpAndSettle();
    });

    testWidgets('a hidden person says so and is offered the way back', (tester) async {
      await tester.pumpWidget(personHost(person('1', name: 'Sam', hidden: true, photos: 3)));
      await tester.pump();
      expect(find.text('3 photos · hidden'), findsOneWidget);
      await tester.tap(find.byType(PopupMenuButton<String>));
      await tester.pumpAndSettle();
      expect(find.text('Show again'), findsOneWidget);
      expect(find.text('Merge with…'), findsOneWidget);
    });

    testWidgets('merging warns there is nobody else yet', (tester) async {
      await tester.pumpWidget(personHost(person('1', name: 'Sam')));
      await tester.pump();
      await tester.tap(find.byType(PopupMenuButton<String>));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Merge with…'));
      await tester.pumpAndSettle();
      expect(find.text('There is nobody else to merge with yet.'), findsOneWidget);
    });

    testWidgets('offers the other people to merge into', (tester) async {
      await tester.pumpWidget(
        personHost(
          person('1', name: 'Sam'),
          others: [person('2', name: 'Grandma', photos: 5)],
        ),
      );
      await tester.pump();
      await tester.tap(find.byType(PopupMenuButton<String>));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Merge with…'));
      await tester.pumpAndSettle();
      expect(find.text('Merge Sam with…'), findsOneWidget);
      expect(find.text('Grandma'), findsOneWidget);
      expect(find.text('5 photos'), findsOneWidget);
    });

    testWidgets('an empty person explains why', (tester) async {
      await tester.pumpWidget(personHost(person('1', name: 'Sam', photos: 0)));
      await tester.pump();
      expect(find.text('No photos'), findsOneWidget);
    });
  });

  group('people in a photo', () {
    testWidgets('shows nothing while face grouping is off', (tester) async {
      await tester.pumpWidget(assetPeopleHost([face('f1', personId: '1', personName: 'Sam')], enabled: false));
      await tester.pump();
      expect(find.text('People in this photo'), findsNothing);
    });

    testWidgets('shows nothing for a photo with no faces', (tester) async {
      await tester.pumpWidget(assetPeopleHost([], people: [person('1', name: 'Sam')]));
      await tester.pump();
      expect(find.text('People in this photo'), findsNothing);
    });
  });
}
