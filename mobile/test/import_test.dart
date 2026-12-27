import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:photox/api/models.g.dart';
import 'package:photox/features/library/import_card.dart';

ImportStatus status({
  String status = 'importing',
  String? phase = 'Importing photos',
  String? currentFile = 'IMG_1234.jpg',
  int total = 120,
  int imported = 40,
  int duplicates = 3,
  int bytesDone = 512,
  int bytesTotal = 1024,
  bool finished = false,
}) => ImportStatus(
  id: 'i1',
  source: 'google',
  status: status,
  phase: phase,
  currentFile: currentFile,
  archives: const [],
  total: total,
  imported: imported,
  duplicates: duplicates,
  skipped: 0,
  failed: 0,
  bytesDone: bytesDone,
  bytesTotal: bytesTotal,
  issues: 0,
  issuesTruncated: 0,
  error: null,
  finished: finished,
  startedAt: null,
  finishedAt: null,
  createdAt: '2026-12-27T10:00:00.000Z',
);

Widget app(ImportStatus? running) => ProviderScope(
  overrides: [runningImportProvider.overrideWith((ref) => Stream.value(running))],
  child: const MaterialApp(home: Scaffold(body: ImportCard())),
);

void main() {
  group('ImportCard', () {
    testWidgets('shows the percentage, phase and file in hand', (tester) async {
      await tester.pumpWidget(app(status()));
      await tester.pump();
      expect(find.text('Import running  ·  50%'), findsOneWidget);
      expect(find.text('Importing photos'), findsOneWidget);
      expect(find.text('IMG_1234.jpg'), findsOneWidget);
      expect(find.textContaining('40 imported'), findsOneWidget);
      expect(find.textContaining('3 already here'), findsOneWidget);
      expect(tester.widget<LinearProgressIndicator>(find.byType(LinearProgressIndicator)).value, 0.5);
    });

    testWidgets('renders nothing when no import is running', (tester) async {
      await tester.pumpWidget(app(null));
      await tester.pump();
      expect(find.byType(LinearProgressIndicator), findsNothing);
      expect(find.textContaining('Import running'), findsNothing);
    });

    testWidgets('a session with no bytes yet does not divide by zero', (tester) async {
      await tester.pumpWidget(app(status(bytesDone: 0, bytesTotal: 0, currentFile: null)));
      await tester.pump();
      expect(find.text('Import running  ·  0%'), findsOneWidget);
      expect(tester.widget<LinearProgressIndicator>(find.byType(LinearProgressIndicator)).value, 0.0);
    });
  });
}
