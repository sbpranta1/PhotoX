import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:photox/api/client.g.dart';
import 'package:photox/api/models.g.dart';
import 'package:photox/core/session.dart';
import 'package:photox/features/security/delete_account.dart';

/// Records what the app asked the server to do, and answers with one status.
class _Adapter implements HttpClientAdapter {
  _Adapter({this.status = 200, this.body = '{"ok":true}'});
  int status;
  String body;
  final calls = <({String method, String path, Object? data})>[];

  @override
  Future<ResponseBody> fetch(RequestOptions options, Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    calls.add((method: options.method, path: options.path, data: options.data));
    return ResponseBody.fromString(
      body,
      status,
      headers: {
        Headers.contentTypeHeader: [Headers.jsonContentType],
      },
    );
  }

  @override
  void close({bool force = false}) {}
}

class _FakeAuth extends AuthController {
  _FakeAuth(this._state);
  final AuthState _state;
  int signedOut = 0;

  @override
  Future<AuthState> build() async => _state;

  @override
  Future<void> signOut() async => signedOut++;
}

User _user({bool isOwner = false, bool hasPassword = true, bool mfaEnabled = false}) => User(
  id: 'u1',
  email: 'mom@family.test',
  name: 'Mom',
  role: 'user',
  isOwner: isOwner,
  status: 'active',
  quotaBytes: null,
  mfaEnabled: mfaEnabled,
  hasPassword: hasPassword,
  googleLinked: false,
  mustChangePassword: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  lastLoginAt: null,
);

Future<_FakeAuth> _pump(WidgetTester tester, User user, _Adapter adapter) async {
  final auth = _FakeAuth(AuthState(serverUrl: 'http://test', token: 't', user: user));
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        authProvider.overrideWith(() => auth),
        apiProvider.overrideWithValue(PhotoxApi(Dio(BaseOptions(baseUrl: 'http://test'))..httpClientAdapter = adapter)),
      ],
      child: const MaterialApp(home: Scaffold(body: DeleteAccountTile())),
    ),
  );
  await tester.pumpAndSettle();
  return auth;
}

void main() {
  testWidgets('the owner is told why they cannot delete their account', (tester) async {
    await _pump(tester, _user(isOwner: true), _Adapter());
    expect(find.text('Account'), findsOneWidget);
    expect(find.text('Delete account'), findsNothing);
    expect(find.textContaining('You run this server'), findsOneWidget);
  });

  testWidgets('everyone else gets the way out under Account', (tester) async {
    await _pump(tester, _user(), _Adapter());
    expect(find.text('Account'), findsOneWidget);
    expect(find.text('Delete account'), findsOneWidget);
  });

  testWidgets('deleting needs both the password and the word DELETE', (tester) async {
    final adapter = _Adapter();
    await _pump(tester, _user(), adapter);
    await tester.tap(find.text('Delete account'));
    await tester.pumpAndSettle();
    expect(find.text('Delete your account?'), findsOneWidget);

    FilledButton button() => tester.widget<FilledButton>(find.widgetWithText(FilledButton, 'Delete everything'));
    expect(button().onPressed, isNull, reason: 'nothing typed yet');

    await tester.enterText(find.widgetWithText(TextField, 'Password'), 'correct horse battery 2');
    await tester.pump();
    expect(button().onPressed, isNull, reason: 'the confirmation is still missing');

    await tester.enterText(find.widgetWithText(TextField, 'Type DELETE to confirm'), 'delete');
    await tester.pump();
    expect(button().onPressed, isNull, reason: 'lower case is not the confirmation');

    await tester.enterText(find.widgetWithText(TextField, 'Type DELETE to confirm'), 'DELETE');
    await tester.pump();
    expect(button().onPressed, isNotNull);
    expect(adapter.calls, isEmpty);
  });

  testWidgets('confirming asks the server and signs out', (tester) async {
    final adapter = _Adapter();
    final auth = await _pump(tester, _user(), adapter);
    await tester.tap(find.text('Delete account'));
    await tester.pumpAndSettle();
    await tester.enterText(find.widgetWithText(TextField, 'Password'), 'correct horse battery 2');
    await tester.enterText(find.widgetWithText(TextField, 'Type DELETE to confirm'), 'DELETE');
    await tester.pump();
    await tester.tap(find.widgetWithText(FilledButton, 'Delete everything'));
    await tester.pumpAndSettle();

    expect(adapter.calls.length, 1);
    expect(adapter.calls.single.method, 'POST');
    expect(adapter.calls.single.path, '/api/users/me/delete');
    expect(adapter.calls.single.data, containsPair('confirm', 'DELETE'));
    expect(adapter.calls.single.data, containsPair('password', 'correct horse battery 2'));
    expect(auth.signedOut, 1);
    expect(find.text('Delete your account?'), findsNothing);
  });

  testWidgets('a refused delete says why and keeps the account', (tester) async {
    final adapter = _Adapter(status: 403, body: '{"error":{"code":"REAUTH_REQUIRED","message":"Confirm it is you"}}');
    final auth = await _pump(tester, _user(), adapter);
    await tester.tap(find.text('Delete account'));
    await tester.pumpAndSettle();
    await tester.enterText(find.widgetWithText(TextField, 'Password'), 'wrong');
    await tester.enterText(find.widgetWithText(TextField, 'Type DELETE to confirm'), 'DELETE');
    await tester.pump();
    await tester.tap(find.widgetWithText(FilledButton, 'Delete everything'));
    await tester.pumpAndSettle();

    expect(find.text('Confirm it is you'), findsOneWidget);
    expect(find.text('Delete your account?'), findsOneWidget);
    expect(auth.signedOut, 0);
  });

  testWidgets('an account with two-factor can confirm with a code instead', (tester) async {
    final adapter = _Adapter();
    await _pump(tester, _user(hasPassword: false, mfaEnabled: true), adapter);
    await tester.tap(find.text('Delete account'));
    await tester.pumpAndSettle();
    expect(find.widgetWithText(TextField, 'Password'), findsNothing);
    await tester.enterText(find.widgetWithText(TextField, 'Code from your authenticator app'), '123 456');
    await tester.enterText(find.widgetWithText(TextField, 'Type DELETE to confirm'), 'DELETE');
    await tester.pump();
    await tester.tap(find.widgetWithText(FilledButton, 'Delete everything'));
    await tester.pumpAndSettle();
    expect(adapter.calls.single.data, containsPair('code', '123456'));
  });
}
