import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:photox/app/app.dart';
import 'package:photox/core/session.dart';

void main() {
  testWidgets('first launch shows the connect screen', (tester) async {
    FlutterSecureStorage.setMockInitialValues({});
    await tester.pumpWidget(const ProviderScope(child: PhotoxApp()));
    // Aurora animates forever, so pump fixed frames instead of pumpAndSettle.
    for (var i = 0; i < 10; i++) {
      await tester.pump(const Duration(milliseconds: 100));
    }
    expect(find.text('Welcome to PhotoX'), findsOneWidget);
    expect(find.widgetWithText(TextField, 'Server address'), findsOneWidget);
    expect(find.textContaining('By continuing, you agree to our'), findsOneWidget);
    // Continue stays disabled until something is typed.
    final button = tester.widget<FilledButton>(find.byType(FilledButton));
    expect(button.onPressed, isNull);
    await tester.enterText(find.byType(TextField), 'photos.example.com');
    await tester.pump();
    expect(tester.widget<FilledButton>(find.byType(FilledButton)).onPressed, isNotNull);
  });

  testWidgets('a build made for one server skips the address screen', (tester) async {
    FlutterSecureStorage.setMockInitialValues({});
    await tester.pumpWidget(ProviderScope(overrides: [builtInServerProvider.overrideWithValue('https://photos.example.com')], child: const PhotoxApp()));
    for (var i = 0; i < 10; i++) {
      await tester.pump(const Duration(milliseconds: 100));
    }
    expect(find.text('Sign in to your library.'), findsOneWidget);
    expect(find.textContaining('By continuing, you agree to our'), findsOneWidget);
    expect(find.widgetWithText(TextField, 'Server address'), findsNothing);
    expect(find.text('Change'), findsNothing);
  });
}
