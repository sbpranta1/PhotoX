import 'package:dio/dio.dart';

import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:flutter/services.dart' show PlatformException;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:photox/api/api_error.dart';
import 'package:photox/api/models.g.dart';
import 'package:photox/app/router.dart';
import 'package:photox/core/config.dart';
import 'package:photox/core/session.dart';
import 'package:photox/core/theme.dart';
import 'package:material_ui/material_ui.dart' show Brightness, FontWeight, TargetPlatform;

ServerInfo info({String vault = 'unlocked', bool setup = false, bool mfa = false}) => ServerInfo.fromJson({
  'product': 'photox',
  'name': 'Home',
  'version': '0.6.0',
  'setupRequired': setup,
  'mapEnabled': true,
  'mapProvider': 'osm',
  'mapTileUrl': '',
  'mapAttribution': '',
  'publicLinksEnabled': true,
  'duoEnabled': true,
  'registrationEnabled': false,
  'passwordLoginEnabled': true,
  'googleEnabled': false,
  'mfaRequired': mfa,
  'trashRetentionDays': 30, // an int on the wire; the model must accept it as double
  'vaultState': vault,
});

User user({bool mustChange = false, bool mfa = false}) => User.fromJson({
  'id': '00000000-0000-0000-0000-000000000001',
  'email': 'a@b.c',
  'name': 'Ana Lima',
  'role': 'admin',
  'isOwner': true,
  'status': 'active',
  'quotaBytes': null,
  'mfaEnabled': mfa,
  'hasPassword': true,
  'googleLinked': false,
  'mustChangePassword': mustChange,
  'createdAt': '2026-01-01T00:00:00Z',
  'lastLoginAt': null,
});

void main() {
  group('normalizeServerUrl', () {
    test('adds https for public hosts and strips noise', () {
      expect(normalizeServerUrl(' photos.example.com/ '), 'https://photos.example.com');
      expect(normalizeServerUrl('photos.example.com/api'), 'https://photos.example.com');
      expect(normalizeServerUrl('https://x.org/photox/'), 'https://x.org/photox');
    });
    test('uses http for LAN, localhost and Tailscale', () {
      expect(normalizeServerUrl('192.168.1.20:3000'), 'http://192.168.1.20:3000');
      expect(normalizeServerUrl('localhost:3000'), 'http://localhost:3000');
      expect(normalizeServerUrl('nas.local'), 'http://nas.local');
      expect(normalizeServerUrl('100.101.5.9'), 'http://100.101.5.9');
      expect(normalizeServerUrl('172.20.0.4'), 'http://172.20.0.4');
    });
    test('keeps an explicit scheme', () {
      expect(normalizeServerUrl('http://photos.example.com'), 'http://photos.example.com');
    });
    test('rejects junk', () {
      expect(() => normalizeServerUrl(''), throwsA(isA<ApiError>()));
      expect(() => normalizeServerUrl('ftp://x'), throwsA(isA<ApiError>()));
    });
  });

  group('ServerInfo', () {
    // What an anonymous visitor gets: enough to draw the sign-in screen, and nothing about how this
    // server is set up. Every configuration field must therefore be optional in the model.
    final anon = ServerInfo.fromJson({
      'product': 'photox',
      'setupRequired': false,
      'vaultState': 'unlocked',
      'registrationEnabled': false,
      'passwordLoginEnabled': true,
      'googleEnabled': true,
    });
    test('the signed-out shape parses', () {
      expect(anon.product, 'photox');
      expect(anon.passwordLoginEnabled, isTrue);
      expect(anon.googleEnabled, isTrue);
      expect(anon.vaultState, 'unlocked');
    });
    test('it carries no configuration', () {
      expect(anon.name, isNull);
      expect(anon.version, isNull);
      expect(anon.trashRetentionDays, isNull);
      expect(anon.mapEnabled, isNull);
      expect(anon.mapTileUrl, isNull);
      expect(anon.publicLinksEnabled, isNull);
      expect(anon.duoEnabled, isNull);
      expect(anon.mfaRequired, isNull);
    });
    test('the app still knows where to send the user', () {
      expect(requiredLocation(AsyncData(AuthState(serverUrl: 'https://h', info: anon))), '/login');
    });
    test('the signed-in shape fills the configuration in', () {
      expect(info().name, 'Home');
      expect(info().trashRetentionDays, 30);
    });
  });

  group('requiredLocation', () {
    AsyncValue<AuthState> s(AuthState a) => AsyncData(a);
    test('walks the flow in order', () {
      expect(requiredLocation(const AsyncLoading()), '/splash');
      expect(requiredLocation(s(const AuthState())), '/connect');
      expect(
        requiredLocation(
          s(
            AuthState(
              serverUrl: 'https://h',
              info: info(vault: 'sealed'),
            ),
          ),
        ),
        '/vault',
      );
      expect(requiredLocation(s(AuthState(serverUrl: 'https://h', info: info(setup: true)))), '/setup');
      expect(requiredLocation(s(AuthState(serverUrl: 'https://h', info: info()))), '/login');
      expect(requiredLocation(s(AuthState(serverUrl: 'https://h', info: info(), token: 't', user: user(mustChange: true)))), '/gate/password');
      expect(requiredLocation(s(AuthState(serverUrl: 'https://h', info: info(mfa: true), token: 't', user: user()))), '/gate/mfa');
      expect(requiredLocation(s(AuthState(serverUrl: 'https://h', info: info(mfa: true), token: 't', user: user(mfa: true)))), isNull);
    });
    test('offline start with a cached session goes straight to the library', () {
      expect(requiredLocation(s(AuthState(serverUrl: 'https://h', token: 't', user: user()))), isNull);
    });
  });

  group('ApiError.from', () {
    final req = RequestOptions(path: '/api/x');
    test('reads the server error envelope', () {
      final e = ApiError.from(
        DioException(
          requestOptions: req,
          type: DioExceptionType.badResponse,
          response: Response(
            requestOptions: req,
            statusCode: 401,
            data: {
              'error': {'code': 'INVALID_CREDENTIALS', 'message': 'Wrong email or password'},
            },
          ),
        ),
      );
      expect(e.code, 'INVALID_CREDENTIALS');
      expect(e.message, 'Wrong email or password');
      expect(e.isUnauthorized, isTrue);
    });
    test('vault sealed and rate limit', () {
      final e = ApiError.from(
        DioException(
          requestOptions: req,
          type: DioExceptionType.badResponse,
          response: Response(
            requestOptions: req,
            statusCode: 429,
            headers: Headers.fromMap({
              'retry-after': ['7'],
            }),
            data: {
              'error': {'code': 'VAULT_SEALED', 'message': 'locked'},
            },
          ),
        ),
      );
      expect(e.isVaultSealed, isTrue);
      expect(e.retryAfter, const Duration(seconds: 7));
    });
    test('network failures become friendly', () {
      expect(ApiError.from(DioException(requestOptions: req, type: DioExceptionType.connectionError)).code, 'OFFLINE');
      expect(ApiError.from(DioException(requestOptions: req, type: DioExceptionType.receiveTimeout)).code, 'TIMEOUT');
      final html = ApiError.from(
        DioException(
          requestOptions: req,
          type: DioExceptionType.badResponse,
          response: Response(requestOptions: req, statusCode: 404, data: '<html>'),
        ),
      );
      expect(html.status, 404);
    });
  });
  group('built-in server', () {
    test('build setting wins, normalized', () {
      expect(builtInServerUrl(define: 'photos.example.com/'), 'https://photos.example.com');
      expect(builtInServerUrl(define: 'http://192.168.1.5:3000/api'), 'http://192.168.1.5:3000');
    });
    test('a web build uses the site it is served from', () {
      expect(builtInServerUrl(define: '', webBase: Uri.parse('https://p.example.com/photos?x=1')), 'https://p.example.com');
      expect(builtInServerUrl(define: '', webBase: Uri.parse('file:///index.html')), isNull);
      expect(builtInServerUrl(define: ''), isNull);
    });
    test('a broken build setting falls back instead of crashing', () {
      expect(builtInServerUrl(define: 'ftp://nope'), isNull);
    });
    test('config/photox.json is read without the build flag', () {
      expect(serverFromConfigJson('{"PHOTOX_SERVER": " https://photos.example.com "}'), 'https://photos.example.com');
      expect(builtInServerUrl(define: serverFromConfigJson('{"PHOTOX_SERVER": "photos.example.com"}')), 'https://photos.example.com');
    });
    test('a missing or broken config file means "ask", not a crash', () {
      for (final t in [null, '', '   ', 'not json', '[1,2]', '{}', '{"PHOTOX_SERVER": 5}', '{"OTHER": "x"}']) {
        expect(serverFromConfigJson(t), '', reason: '$t');
      }
      expect(builtInServerUrl(define: serverFromConfigJson(null)), isNull);
    });
    test('the shipped config file is bundled and has an address', () {
      final pubspec = File('pubspec.yaml').readAsStringSync();
      expect(pubspec, contains('- $kConfigAsset'));
      final server = serverFromConfigJson(File(kConfigAsset).readAsStringSync());
      expect(builtInServerUrl(define: server), isNotNull);
    });
  });

  group('SessionStore', () {
    const def = 'https://photos.example.com';
    final u = user();
    test('no override: the built-in server, token kept only for it', () async {
      FlutterSecureStorage.setMockInitialValues({});
      final store = SessionStore();
      await store.saveSession(def, 'tok', u);
      final s = await store.load(fallback: def);
      expect((s.serverUrl, s.token, s.custom), (def, 'tok', false));
      // A new build pointed at another server must not send the old token there.
      final moved = await store.load(fallback: 'https://new.example.com');
      expect((moved.serverUrl, moved.token), ('https://new.example.com', null));
    });
    test('an override is used and flagged; equal to built-in is no override', () async {
      FlutterSecureStorage.setMockInitialValues({});
      final store = SessionStore();
      await store.saveServer('https://other.example.com');
      await store.saveSession('https://other.example.com', 'tok', u);
      final s = await store.load(fallback: def);
      expect((s.serverUrl, s.token, s.custom), ('https://other.example.com', 'tok', true));
      await store.saveServer(def);
      expect((await store.load(fallback: def)).custom, false);
      await store.saveServer(null);
      expect((await store.load(fallback: def)).token, isNull);
    });
    test('older installs (token saved next to px.server only) stay signed in', () async {
      FlutterSecureStorage.setMockInitialValues({'px.server': def, 'px.token': 'tok'});
      final s = await SessionStore().load(fallback: def);
      expect((s.serverUrl, s.token), (def, 'tok'));
    });
    test('nothing built in and nothing saved: ask', () async {
      FlutterSecureStorage.setMockInitialValues({});
      expect((await SessionStore().load()).hasServer, false);
    });
  });
  group('Google sign-in (app side)', () {
    test('PKCE challenge is unpadded base64url SHA-256 of the verifier', () {
      final p = newPkce();
      expect(p.verifier.length, 43);
      expect(RegExp(r'^[A-Za-z0-9_-]{43}$').hasMatch(p.challenge), isTrue);
      expect(p.challenge, base64Url.encode(sha256.convert(ascii.encode(p.verifier)).bytes).replaceAll('=', ''));
      expect(newPkce().verifier, isNot(p.verifier));
    });

    Future<(ProviderContainer, List<String>)> boot(Future<String> Function(String url) browser) async {
      FlutterSecureStorage.setMockInitialValues({});
      final seen = <String>[];
      final c = ProviderContainer(
        overrides: [
          builtInServerProvider.overrideWithValue('https://photos.example.com'),
          browserAuthProvider.overrideWithValue((url, scheme) {
            seen.add('$scheme $url');
            return browser(url);
          }),
        ],
      );
      await c.read(authProvider.future);
      return (c, seen);
    }

    test('opens the server start URL with the app scheme and a challenge', () async {
      final (c, seen) = await boot((_) async => 'photox://auth?error=Nope');
      addTearDown(c.dispose);
      await expectLater(
        c.read(authProvider.notifier).signInWithGoogle(inviteToken: ' inv1 '),
        throwsA(isA<ApiError>().having((e) => e.message, 'message', 'Nope')),
      );
      final u = Uri.parse(seen.single.split(' ').last);
      expect(seen.single.startsWith('photox '), isTrue);
      expect(u.toString().startsWith('https://photos.example.com/api/auth/google/start?'), isTrue);
      expect(u.queryParameters['app'], 'photox');
      expect(u.queryParameters['invite'], 'inv1');
      expect(u.queryParameters['challenge']!.length, 43);
    });

    test('closing the browser is a quiet cancel', () async {
      final (c, _) = await boot((_) async => throw PlatformException(code: 'CANCELED'));
      addTearDown(c.dispose);
      await expectLater(c.read(authProvider.notifier).signInWithGoogle(), throwsA(isA<SignInCancelled>()));
    });

    test('a callback without a code is an error, not a sign-in', () async {
      final (c, _) = await boot((_) async => 'photox://auth');
      addTearDown(c.dispose);
      await expectLater(c.read(authProvider.notifier).signInWithGoogle(), throwsA(isA<ApiError>()));
      expect(c.read(authProvider).value?.signedIn, isFalse);
    });
  });

  group('type', () {
    test('iPhone uses the system font, Android the bundled Inter', () {
      final ios = buildTheme(Brightness.light, platform: TargetPlatform.iOS);
      final android = buildTheme(Brightness.dark, platform: TargetPlatform.android);
      expect(fontFamilyFor(TargetPlatform.iOS), isNull);
      expect(ios.textTheme.bodyMedium?.fontFamily, isNot('Inter'));
      expect(android.textTheme.bodyMedium?.fontFamily, 'Inter');
    });

    test('titles are big and bold, body text is tracked in', () {
      final t = buildTheme(Brightness.light, platform: TargetPlatform.android).textTheme;
      expect(t.headlineMedium?.fontSize, 30);
      expect(t.headlineMedium?.fontWeight, FontWeight.w700);
      expect(t.headlineMedium!.letterSpacing!, lessThan(0));
      expect(t.bodyLarge!.letterSpacing!, lessThanOrEqualTo(0));
      final ios = buildTheme(Brightness.light, platform: TargetPlatform.iOS).textTheme;
      expect(ios.bodyLarge!.letterSpacing!, lessThan(t.bodyLarge!.letterSpacing!));
    });
  });
}
