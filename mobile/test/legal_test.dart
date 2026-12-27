import 'dart:convert';
import 'dart:io';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:photox/features/legal/legal.dart';
import 'package:photox/features/legal/legal_links.dart';
import 'package:photox/features/legal/legal_screen.dart';

/// The documents are read from the files rather than through rootBundle, so a
/// failure points at the copy that is wrong instead of at the test harness.
Map<String, dynamic> _read(String path) => jsonDecode(File(path).readAsStringSync()) as Map<String, dynamic>;

const _knownPlaceholders = {'operator', 'contact', 'publisher', 'publisherContact'};

void main() {
  final bundled = _read('assets/legal.json');
  final file = LegalFile.fromJson(bundled);

  group('the bundled copy', () {
    test('matches shared/legal.json', () {
      expect(bundled, _read('../shared/legal.json'), reason: 'mobile/assets/legal.json is out of date. Run: bun mobile/tool/sync_legal.ts');
    });

    test('is declared as an asset, so the app can read it offline', () {
      expect(File('pubspec.yaml').readAsStringSync(), contains('assets/legal.json'));
    });

    test('has both documents, with a summary and sections', () {
      for (final doc in [file.privacy, file.terms]) {
        expect(doc.title, isNotEmpty);
        expect(doc.summary, isNotEmpty);
        expect(doc.sections, isNotEmpty);
        for (final section in doc.sections) {
          expect(section.heading, isNotEmpty);
          expect(section.blocks, isNotEmpty);
        }
      }
      expect(file.privacy.title, 'Privacy Policy');
      expect(file.terms.title, 'Terms of Service');
      expect(RegExp(r'^\d{4}-\d{2}-\d{2}$').hasMatch(file.effective), isTrue);
    });

    test('uses only placeholders the app knows how to fill', () {
      final names = RegExp(r'\{\{(\w+)\}\}').allMatches(File('assets/legal.json').readAsStringSync()).map((m) => m[1]!).toSet();
      expect(names, isNotEmpty);
      expect(names.difference(_knownPlaceholders), isEmpty);
    });
  });

  group('placeholders', () {
    test('become what the server said about its operator', () {
      final v = LegalValues.of(file, operator: 'Dana', contact: 'dana@example.com');
      expect(v.fill('Write to {{operator}} at {{contact}}.'), 'Write to Dana at dana@example.com.');
    });

    test('fall back to generic wording with no server to ask', () {
      final v = LegalValues.of(file);
      expect(v.operator, 'the owner of your PhotoX server');
      expect(v.contact, 'ask the owner of your PhotoX server directly');
      expect(v.fill('Ask {{operator}}.'), 'Ask the owner of your PhotoX server.');
    });

    test('treat an empty answer as no answer', () {
      final v = LegalValues.of(file, operator: '   ', contact: '');
      expect(v.operator, LegalValues.genericOperator);
      expect(v.contact, LegalValues.genericContact);
    });

    test('name the app publisher from the file, with a fallback contact', () {
      final v = LegalValues.of(file);
      expect(v.publisher, file.publisherName.isEmpty ? LegalValues.genericPublisher : file.publisherName);
      if (file.publisherContact.isEmpty) expect(v.publisherContact, 'the contact listed on the app store page');
    });

    test('are all gone from the rendered documents', () {
      final v = LegalValues.of(file, operator: 'Dana', contact: 'dana@example.com');
      for (final doc in [file.privacy, file.terms]) {
        final text = [
          ...doc.summary,
          for (final s in doc.sections)
            for (final b in s.blocks)
              ...switch (b) {
                LegalParagraph(:final text) => [text],
                LegalBullets(:final items) => items,
              },
        ].map(v.fill).join('\n');
        expect(text, isNot(contains('{{')));
      }
    });
  });

  group('the document screen', () {
    Future<void> pump(WidgetTester tester, Widget child) async {
      await tester.pumpWidget(
        ProviderScope(
          overrides: [legalProvider.overrideWith((ref) async => (file: file, values: LegalValues.of(file, operator: 'Dana', contact: 'dana@example.com')))],
          child: MaterialApp(home: Scaffold(body: child)),
        ),
      );
      await tester.pumpAndSettle();
    }

    testWidgets('shows the title, the date and the summary', (tester) async {
      await pump(tester, LegalScreen(doc: file.privacy, effective: file.effective, values: LegalValues.of(file)));
      expect(find.text('Privacy Policy'), findsOneWidget);
      expect(find.text('In effect since ${file.effective}'), findsOneWidget);
      expect(find.text('The short version'), findsOneWidget);
      expect(find.text(file.privacy.sections.first.heading), findsOneWidget);
    });

    testWidgets('fills the operator into the text it shows', (tester) async {
      final v = LegalValues.of(file, operator: 'Dana', contact: 'dana@example.com');
      await pump(tester, LegalScreen(doc: file.privacy, effective: file.effective, values: v));
      final texts = tester.widgetList<Text>(find.byType(Text)).map((t) => t.data ?? '').join('\n');
      expect(texts, isNot(contains('{{operator}}')));
      expect(texts, contains('Dana'));
    });

    testWidgets('the consent line links to both documents', (tester) async {
      await pump(tester, const LegalConsent());
      final line = tester.widget<Text>(find.byType(Text).first);
      final spans = <String>[];
      line.textSpan!.visitChildren((s) {
        if (s is TextSpan && s.text != null) spans.add(s.text!);
        return true;
      });
      expect(spans.join(), 'By continuing, you agree to our Privacy Policy and Terms of Service.');
      expect(spans.contains('Privacy Policy'), isTrue);
      expect(spans.contains('Terms of Service'), isTrue);
    });

    testWidgets('tapping Privacy Policy in the consent line opens it', (tester) async {
      await pump(tester, const LegalConsent());
      await tester.tapOnText(find.textRange.ofSubstring('Privacy Policy'));
      await tester.pumpAndSettle();
      expect(find.text('In effect since ${file.effective}'), findsOneWidget);
      expect(find.text(file.privacy.sections.first.heading), findsOneWidget);
    });

    testWidgets('the account sheet row opens the Terms', (tester) async {
      await pump(tester, const LegalLinksTile());
      expect(find.text('Privacy Policy'), findsOneWidget);
      expect(find.text('Terms of Service'), findsOneWidget);
      await tester.tap(find.text('Terms of Service'));
      await tester.pumpAndSettle();
      expect(find.text(file.terms.sections.first.heading), findsOneWidget);
    });
  });
}
