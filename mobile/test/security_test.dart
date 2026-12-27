import 'dart:async';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:local_auth/local_auth.dart';
import 'package:material_ui/material_ui.dart';
import 'package:photox/api/client.g.dart';
import 'package:photox/core/session.dart';
import 'package:photox/features/library/locked.dart';
import 'package:photox/features/security/app_lock.dart';
import 'package:photox/features/security/biometrics.dart';
import 'package:photox/features/security/secure_window.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// A device unlock that answers whatever the test needs, and counts the asks.
class FakeBiometrics implements BiometricAuth {
  FakeBiometrics({this.available = true, this.result = true, this.types = const [BiometricType.fingerprint]});

  bool available;
  bool result;
  List<BiometricType> types;
  int asked = 0;

  @override
  Future<bool> isAvailable() async => available;

  @override
  Future<List<BiometricType>> enrolled() async => types;

  @override
  Future<bool> authenticate(String reason) async {
    asked++;
    return result;
  }
}

/// Records what the native window was told, so the app lock's side of the
/// Android snapshot block can be checked without a device.
class FakeSecureWindow implements SecureWindow {
  final calls = <bool>[];

  @override
  Future<void> setEnabled(bool on) async => calls.add(on);
}

/// Answers every request with one canned status, so the unlock call can be
/// accepted or refused without a server.
class _Adapter implements HttpClientAdapter {
  _Adapter(this.status, this.body);
  final int status;
  final String body;
  int calls = 0;

  @override
  Future<ResponseBody> fetch(RequestOptions options, Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    calls++;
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

const _lockedOk = '{"hasPin":true,"unlocked":true,"unlockedUntil":null,"count":0,"canUnlock":true}';

PhotoxApi _api(_Adapter adapter) => PhotoxApi(Dio(BaseOptions(baseUrl: 'http://test'))..httpClientAdapter = adapter);

ProviderContainer _container(FakeBiometrics bio, {FakeSecureWindow? window}) {
  final c = ProviderContainer(overrides: [biometricAuthProvider.overrideWithValue(bio), if (window != null) secureWindowProvider.overrideWithValue(window)]);
  addTearDown(c.dispose);
  return c;
}

/// The framework only accepts legal lifecycle moves, so the trip to the
/// background and back is driven one step at a time.
Future<void> _background(WidgetTester tester) async {
  for (final s in [AppLifecycleState.inactive, AppLifecycleState.hidden, AppLifecycleState.paused]) {
    tester.binding.handleAppLifecycleStateChanged(s);
  }
  await tester.pump();
}

Future<void> _foreground(WidgetTester tester) async {
  for (final s in [AppLifecycleState.hidden, AppLifecycleState.inactive, AppLifecycleState.resumed]) {
    tester.binding.handleAppLifecycleStateChanged(s);
  }
  await tester.pumpAndSettle();
}

Future<void> _pumpLock(WidgetTester tester, FakeBiometrics bio) async {
  await tester.pumpWidget(
    ProviderScope(
      overrides: [biometricAuthProvider.overrideWithValue(bio)],
      child: const MaterialApp(
        home: AppLock(child: Scaffold(body: Text('library'))),
      ),
    ),
  );
  await tester.pump();
  await tester.pump();
}

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues({AppLockController.prefEnabled: true, AppLockController.prefGrace: 0});
    FlutterSecureStorage.setMockInitialValues({});
    AppLock.resetSuspension();
  });

  group('biometric label', () {
    test('names what the phone calls it', () {
      expect(biometricLabel([BiometricType.face], platform: TargetPlatform.iOS), 'Face ID');
      expect(biometricLabel([BiometricType.face], platform: TargetPlatform.android), 'face unlock');
      expect(biometricLabel([BiometricType.fingerprint], platform: TargetPlatform.android), 'fingerprint');
      expect(biometricLabel([BiometricType.strong], platform: TargetPlatform.android), 'biometrics');
      expect(biometricLabel(const [], platform: TargetPlatform.android), 'device unlock');
    });
    test('delays are offered shortest first', () => expect(lockDelays.keys.toList(), [0, 60, 300, 900]));
  });

  testWidgets('the lock covers the library on a cold start', (tester) async {
    final bio = FakeBiometrics(result: false);
    await _pumpLock(tester, bio);
    expect(find.text('PhotoX is locked'), findsOneWidget);
    expect(find.text('Unlock'), findsOneWidget);
    expect(bio.asked, 1);
  });

  testWidgets('nothing covers the library when the lock is off', (tester) async {
    SharedPreferences.setMockInitialValues({AppLockController.prefEnabled: false});
    final bio = FakeBiometrics();
    await _pumpLock(tester, bio);
    expect(find.text('PhotoX is locked'), findsNothing);
    expect(bio.asked, 0);
  });

  testWidgets('a successful unlock lets the library through', (tester) async {
    await _pumpLock(tester, FakeBiometrics());
    await tester.pumpAndSettle();
    expect(find.text('PhotoX is locked'), findsNothing);
  });

  testWidgets('a refused unlock keeps the lock up and can be retried', (tester) async {
    final bio = FakeBiometrics(result: false);
    await _pumpLock(tester, bio);
    expect(find.text('PhotoX is locked'), findsOneWidget);
    bio.result = true;
    await tester.tap(find.text('Unlock'));
    await tester.pumpAndSettle();
    expect(bio.asked, 2);
    expect(find.text('PhotoX is locked'), findsNothing);
  });

  testWidgets('coming back after the delay locks again', (tester) async {
    final bio = FakeBiometrics();
    await _pumpLock(tester, bio);
    await tester.pumpAndSettle();
    expect(find.text('PhotoX is locked'), findsNothing);

    bio.result = false;
    await _background(tester);
    // The app switcher snapshot is covered too, without any buttons on it.
    expect(find.text('PhotoX is locked'), findsOneWidget);
    expect(find.text('Unlock'), findsNothing);

    await _foreground(tester);
    expect(find.text('PhotoX is locked'), findsOneWidget);
    expect(find.text('Unlock'), findsOneWidget);
  });

  testWidgets('a long enough delay survives a short trip to the background', (tester) async {
    SharedPreferences.setMockInitialValues({AppLockController.prefEnabled: true, AppLockController.prefGrace: 900});
    await _pumpLock(tester, FakeBiometrics());
    await tester.pumpAndSettle();
    await _background(tester);
    await _foreground(tester);
    expect(find.text('PhotoX is locked'), findsNothing);
  });

  testWidgets('the app lock tile hides on a device that cannot ask', (tester) async {
    await tester.pumpWidget(
      ProviderScope(
        overrides: [biometricAuthProvider.overrideWithValue(FakeBiometrics(available: false))],
        child: const MaterialApp(home: Scaffold(body: AppLockTile())),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.byType(SwitchListTile), findsNothing);
  });

  testWidgets('turning the lock off forgets the saved Locked folder PIN', (tester) async {
    FlutterSecureStorage.setMockInitialValues({'px.locked.pin': '2468'});
    final bio = FakeBiometrics();
    final container = _container(bio);
    final store = container.read(lockedPinStoreProvider);
    expect(await store.read(), '2468');
    await container.read(appLockProvider.future);
    await container.read(appLockProvider.notifier).setEnabled(false);
    expect(await store.read(), isNull);
  });

  testWidgets('a prompt the app opened itself does not ask for another unlock', (tester) async {
    final bio = FakeBiometrics();
    await _pumpLock(tester, bio);
    await tester.pumpAndSettle();
    bio.result = false;

    final prompt = Completer<void>();
    final suspended = AppLock.suspendWhile(() => prompt.future);
    await _background(tester);
    // The window is still covered while the system UI is up.
    expect(find.text('PhotoX is locked'), findsOneWidget);
    prompt.complete();
    await suspended;
    await _foreground(tester);
    expect(find.text('PhotoX is locked'), findsNothing);
    expect(bio.asked, 1);

    // The pause covered that one trip only: putting the app away still locks.
    await _background(tester);
    await _foreground(tester);
    expect(find.text('PhotoX is locked'), findsOneWidget);
  });

  testWidgets('the library behind the lock is hidden from a screen reader', (tester) async {
    final handle = tester.ensureSemantics();
    await _pumpLock(tester, FakeBiometrics(result: false));
    expect(find.text('PhotoX is locked'), findsOneWidget);
    expect(find.bySemanticsLabel('library'), findsNothing);
    handle.dispose();
  });

  testWidgets('the library is readable again once unlocked', (tester) async {
    final handle = tester.ensureSemantics();
    await _pumpLock(tester, FakeBiometrics());
    await tester.pumpAndSettle();
    expect(find.bySemanticsLabel('library'), findsOneWidget);
    handle.dispose();
  });

  test('the native window is told the lock is on, and when it is turned off', () async {
    final window = FakeSecureWindow();
    final container = _container(FakeBiometrics(), window: window);
    await container.read(appLockProvider.future);
    expect(window.calls, [true]);
    await container.read(appLockProvider.notifier).setEnabled(false);
    expect(window.calls, [true, false]);
  });

  test('signing out forgets the saved Locked folder PIN', () async {
    FlutterSecureStorage.setMockInitialValues({'px.server': 'https://photos.example.test', 'px.token': 'tok', 'px.locked.pin': '2468'});
    final container = _container(FakeBiometrics());
    await container.read(authProvider.future);
    expect(await container.read(lockedPinStoreProvider).read(), '2468');
    await container.read(authProvider.notifier).signOut();
    expect(await container.read(lockedPinStoreProvider).read(), isNull);
    expect(container.read(authProvider).value?.signedIn, isFalse);
  });

  group('Locked folder with a saved PIN', () {
    test('opens the folder after a device unlock', () async {
      FlutterSecureStorage.setMockInitialValues({'px.locked.pin': '2468'});
      final bio = FakeBiometrics();
      final container = _container(bio);
      final adapter = _Adapter(200, _lockedOk);
      expect(await unlockLockedWithBiometrics(container, _api(adapter)), isTrue);
      expect(bio.asked, 1);
      expect(adapter.calls, 1);
    });

    test('a refused unlock never reaches the server', () async {
      FlutterSecureStorage.setMockInitialValues({'px.locked.pin': '2468'});
      final container = _container(FakeBiometrics(result: false));
      final adapter = _Adapter(200, _lockedOk);
      expect(await unlockLockedWithBiometrics(container, _api(adapter)), isFalse);
      expect(adapter.calls, 0);
      // The PIN is still good, only the person was not.
      expect(await container.read(lockedPinStoreProvider).read(), '2468');
    });

    test('a PIN the server refuses is dropped', () async {
      FlutterSecureStorage.setMockInitialValues({'px.locked.pin': '2468'});
      final container = _container(FakeBiometrics());
      expect(await unlockLockedWithBiometrics(container, _api(_Adapter(403, '{"error":{"code":"INVALID_PIN"}}'))), isFalse);
      expect(await container.read(lockedPinStoreProvider).read(), isNull);
    });

    test('a network failure keeps the PIN for next time', () async {
      FlutterSecureStorage.setMockInitialValues({'px.locked.pin': '2468'});
      final container = _container(FakeBiometrics());
      expect(await unlockLockedWithBiometrics(container, _api(_Adapter(503, '{"error":{"code":"UNAVAILABLE"}}'))), isFalse);
      expect(await container.read(lockedPinStoreProvider).read(), '2468');
    });

    test('with no saved PIN nothing is asked', () async {
      final bio = FakeBiometrics();
      final container = _container(bio);
      final adapter = _Adapter(200, _lockedOk);
      expect(await unlockLockedWithBiometrics(container, _api(adapter)), isFalse);
      expect(bio.asked, 0);
      expect(adapter.calls, 0);
    });

    test('the saved PIN is ignored while the app lock is off', () async {
      SharedPreferences.setMockInitialValues({AppLockController.prefEnabled: false});
      FlutterSecureStorage.setMockInitialValues({'px.locked.pin': '2468'});
      final bio = FakeBiometrics();
      final container = _container(bio);
      expect(await unlockLockedWithBiometrics(container, _api(_Adapter(200, _lockedOk))), isFalse);
      expect(bio.asked, 0);
    });
  });
}
