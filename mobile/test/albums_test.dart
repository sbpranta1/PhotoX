import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:photox/api/client.g.dart';
import 'package:photox/api/models.g.dart';
import 'package:photox/features/albums/albums_controller.dart';
import 'package:photox/features/albums/albums_screen.dart';
import 'package:photox/features/collections/collections_screen.dart';
import 'package:photox/features/collections/create_screen.dart';
import 'package:photox/features/create/create_api.dart';
import 'package:photox/features/library/import_card.dart';
import 'package:photox/features/people/people_controller.dart';
import 'package:photox/features/library/locked.dart';
import 'package:photox/features/library/shared_links_screen.dart';
import 'package:photox/features/sharing/share_link_sheet.dart';
import 'package:photox/features/timeline/timeline_view.dart';
import 'package:dio/dio.dart';

Album album(String id, {String title = 'Trip', String role = 'owner', double members = 0, double count = 3}) => Album(
  id: id,
  title: title,
  description: null,
  coverAssetId: null,
  assetCount: count,
  startDate: null,
  endDate: null,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ownerId: role == 'owner' ? 'me' : 'other',
  ownerName: role == 'owner' ? 'Me' : 'Sam',
  role: role,
  memberCount: members,
  sharedLinkCount: 0,
);

SharedLink link({
  String? albumTitle,
  String? title,
  double count = 2,
  bool pw = false,
  bool dl = true,
  String? expires,
  bool expired = false,
  double views = 1,
}) => SharedLink(
  id: 'l1',
  token: 'tok',
  path: '/s/tok',
  type: albumTitle == null ? 'assets' : 'album',
  albumId: albumTitle == null ? null : 'a1',
  albumTitle: albumTitle,
  title: title,
  description: null,
  hasPassword: pw,
  allowDownload: dl,
  showMetadata: true,
  expiresAt: expires,
  expired: expired,
  viewCount: views,
  lastViewedAt: null,
  createdAt: '2026-01-01T00:00:00Z',
  assetCount: count,
  coverAssetId: null,
);

class _FakeAlbums extends AlbumsController {
  _FakeAlbums(this.list);
  final List<Album> list;
  @override
  Future<List<Album>> build() async => list;
}

void main() {
  group('selection actions', () {
    List<String> ids(List<SelAction> l) => [for (final a in l) a.action];

    test('main timeline leads with share, add and trash', () {
      expect(ids(selectionActionsFor('timeline')).take(3), ['share', 'album-add', 'trash']);
      expect(ids(selectionActionsFor('timeline')), containsAll(['favorite', 'archive', 'lock']));
    });
    test('album viewers cannot remove photos', () {
      expect(ids(selectionActionsFor('album')), contains('album-remove'));
      expect(ids(selectionActionsFor('album', canEdit: false)), isNot(contains('album-remove')));
    });
    test('trash and locked keep their own actions', () {
      expect(ids(selectionActionsFor('trash')), ['restore', 'delete']);
      expect(ids(selectionActionsFor('locked')), ['unlock', 'delete']);
    });
  });

  group('albums', () {
    final mine = album('1');
    final sharedOut = album('2', members: 2);
    final sharedIn = album('3', role: 'viewer');
    final contrib = album('4', role: 'contributor');
    final all = [mine, sharedOut, sharedIn, contrib];

    test('filters', () {
      expect(filterAlbums(all, 'all'), all);
      expect(filterAlbums(all, 'mine'), [mine, sharedOut]);
      expect(filterAlbums(all, 'shared'), [sharedOut, sharedIn, contrib]);
    });
    test('only albums you can add to are offered', () => expect(writableAlbums(all), [mine, sharedOut, contrib]));
    test('counts', () {
      expect(itemCount(1), '1 item');
      expect(itemCount(0), '0 items');
      expect(itemCount(12.0), '12 items');
    });
    test('album query', () => expect(albumQuery('x'), (view: 'album', albumId: 'x', who: 'all')));
  });

  group('links and PIN', () {
    test('link titles fall back to the photo count', () {
      expect(linkTitle(link(albumTitle: 'Beach')), 'Beach');
      expect(linkTitle(link(title: 'Party')), 'Party');
      expect(linkTitle(link(count: 1)), '1 item');
    });
    test('PIN is 4 to 12 digits', () {
      expect(validPin('1234'), isTrue);
      expect(validPin('123456789012'), isTrue);
      expect(validPin('123'), isFalse);
      expect(validPin('1234567890123'), isFalse);
      expect(validPin('12a4'), isFalse);
    });
    test('expiry choices', () => expect([for (final e in linkExpiries) e.$2], [null, 1, 7, 30]));
  });

  testWidgets('collections shows the shortcuts, then album cards it can filter', (tester) async {
    FlutterSecureStorage.setMockInitialValues({});
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          albumsProvider.overrideWith(() => _FakeAlbums([album('1', title: 'Beach'), album('2', title: 'Family', role: 'viewer')])),
          runningImportProvider.overrideWith((ref) => Stream.value(null)),
          peopleProvider(false).overrideWith((ref) async => const PeopleList(enabled: false, people: [], unassignedFaces: 0)),
        ],
        child: const MaterialApp(home: Scaffold(body: CollectionsScreen())),
      ),
    );
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));
    for (final s in collectionShortcuts) {
      expect(find.text(s.label), findsOneWidget);
    }
    await tester.scrollUntilVisible(find.text('Beach'), 200);
    expect(find.text('Beach'), findsOneWidget);
    expect(find.text('Family'), findsOneWidget);
    expect(find.text('3 items  ·  from Sam'), findsOneWidget);
    await tester.tap(find.text('My albums'));
    await tester.pump();
    expect(find.text('Family'), findsNothing);
    await tester.tap(find.text('Shared'));
    await tester.pump();
    expect(find.text('Beach'), findsNothing);
    expect(find.text('Family'), findsOneWidget);
  });

  testWidgets('create offers albums and every creation kind', (tester) async {
    await tester.pumpWidget(
      ProviderScope(
        overrides: [createOptionsProvider.overrideWith((ref) => Completer<CreateOptions>().future)],
        child: const MaterialApp(home: Scaffold(body: CreateScreen())),
      ),
    );
    await tester.pump();
    expect(find.text('Album'), findsOneWidget);
    expect(find.text('Collage'), findsOneWidget);
    expect(find.text('Soon'), findsNothing);
    expect(createKinds.map((k) => k.key), ['album', 'collage', 'movie', 'animation', 'cinematic', 'remix']);
  });

  testWidgets('share sheet needs a 4+ character password when one is on', (tester) async {
    FlutterSecureStorage.setMockInitialValues({});
    await tester.pumpWidget(
      const ProviderScope(
        child: MaterialApp(
          home: Scaffold(body: ShareLinkSheet(assetIds: ['a', 'b'])),
        ),
      ),
    );
    await tester.pump();
    expect(find.text('Share 2 items'), findsOneWidget);
    FilledButton create() =>
        tester.widget<FilledButton>(find.ancestor(of: find.text('Create link'), matching: find.byWidgetPredicate((w) => w is FilledButton)));
    expect(create().onPressed, isNotNull);
    await tester.tap(find.text('Require a password'));
    await tester.pump();
    expect(create().onPressed, isNull);
    await tester.enterText(find.byType(TextField), 'abcd');
    await tester.pump();
    expect(create().onPressed, isNotNull);
  });

  testWidgets('PIN setup waits for matching valid PINs', (tester) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(body: PinDialog(api: PhotoxApi(Dio()), setup: true)),
      ),
    );
    FilledButton btn() => tester.widget<FilledButton>(find.ancestor(of: find.text('Set PIN'), matching: find.byWidgetPredicate((w) => w is FilledButton)));
    expect(btn().onPressed, isNull);
    await tester.enterText(find.widgetWithText(TextField, 'PIN'), '2468');
    await tester.enterText(find.widgetWithText(TextField, 'PIN again'), '2469');
    await tester.pump();
    expect(find.text("PINs don't match"), findsOneWidget);
    expect(btn().onPressed, isNull);
    await tester.enterText(find.widgetWithText(TextField, 'PIN again'), '2468');
    await tester.pump();
    expect(btn().onPressed, isNotNull);
  });
}
