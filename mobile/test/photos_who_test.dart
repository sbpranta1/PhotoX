import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:photox/api/models.g.dart';
import 'package:photox/features/timeline/photos_who.dart';
import 'package:photox/features/timeline/timeline_view.dart';

void main() {
  test('tab label is the first name only', () {
    expect(firstName('Priya Sharma'), 'Priya');
    expect(firstName('  Sam  '), 'Sam');
    expect(firstName('Anne-Marie Lee'), 'Anne-Marie');
    expect(firstName(''), '');
  });

  test('Photos opens on Me and only knows two tabs', () {
    final c = ProviderContainer();
    addTearDown(c.dispose);
    expect(c.read(photosWhoProvider), 'mine');
    c.read(photosWhoProvider.notifier).set('partner');
    expect(c.read(photosWhoProvider), 'partner');
    c.read(photosWhoProvider.notifier).set('all');
    expect(c.read(photosWhoProvider), 'mine');
  });

  test("a partner's photos can only be saved to my library", () {
    expect(partnerSelectionActions.map((a) => a.action), ['duo-save']);
    expect(shortActionLabel(partnerSelectionActions.single), 'Save');
  });

  testWidgets('Me and the partner tab switch the Photos view', (tester) async {
    final c = ProviderContainer();
    addTearDown(c.dispose);
    const partner = DuoStatusDuoPartner(id: 'p1', name: 'Priya Sharma', email: 'priya@example.com');
    await tester.pumpWidget(
      UncontrolledProviderScope(
        container: c,
        child: const MaterialApp(
          home: Scaffold(body: PhotosWhoTabs(partner: partner)),
        ),
      ),
    );
    expect(find.text('Me'), findsOneWidget);
    expect(find.text('Priya'), findsOneWidget);
    expect(find.text('Priya Sharma'), findsNothing);
    await tester.tap(find.text('Priya'));
    await tester.pump();
    expect(c.read(photosWhoProvider), 'partner');
    await tester.tap(find.text('Me'));
    await tester.pump();
    expect(c.read(photosWhoProvider), 'mine');
  });
}
