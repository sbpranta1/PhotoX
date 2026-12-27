import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:crypto/crypto.dart';
import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/painting.dart';
import 'package:flutter/services.dart' show PlatformException;
import 'package:flutter_web_auth_2/flutter_web_auth_2.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import '../api/api_error.dart';
import '../api/client.g.dart';
import '../api/models.g.dart';
import '../features/security/biometrics.dart';
import 'config.dart';
import 'device.dart';

/// Where the app stands with its server. The router derives every redirect
/// from this one object, so screens never navigate on their own after auth.
@immutable
class AuthState {
  const AuthState({this.serverUrl, this.info, this.token, this.user, this.custom = false});

  final String? serverUrl;

  /// True when the user picked [serverUrl] in the app instead of using the
  /// server this build was made for.
  final bool custom;
  final ServerInfo? info;
  final String? token;
  final User? user;

  bool get hasServer => serverUrl != null;
  bool get signedIn => token != null;
  String get vaultState => info?.vaultState ?? 'unlocked';
  bool get vaultLocked => vaultState != 'unlocked';
  bool get needsSetup => info?.setupRequired ?? false;
  bool get mustChangePassword => user?.mustChangePassword ?? false;
  bool get mustSetUpMfa => (info?.mfaRequired ?? false) && !(user?.mfaEnabled ?? true);

  AuthState copyWith({String? serverUrl, ServerInfo? info, String? token, User? user, bool? custom, bool clearToken = false}) => AuthState(
    serverUrl: serverUrl ?? this.serverUrl,
    info: info ?? this.info,
    token: clearToken ? null : token ?? this.token,
    user: clearToken ? null : user ?? this.user,
    custom: custom ?? this.custom,
  );
}

/// Tokens live in the platform keychain (Keychain, Keystore, DPAPI, libsecret).
class SessionStore {
  SessionStore([FlutterSecureStorage? storage]) : _s = storage ?? const FlutterSecureStorage();
  final FlutterSecureStorage _s;

  /// `px.server` is a server the user chose in the app (an override of the
  /// built-in one). `px.session.server` is the server the saved token belongs
  /// to, so a token never leaks to a different server after the address
  /// changes (new build, or an override set or cleared).
  static const _kServer = 'px.server', _kSessionServer = 'px.session.server', _kToken = 'px.token', _kUser = 'px.user';

  /// [fallback] is the server to use when the user never picked one.
  Future<AuthState> load({String? fallback}) async {
    try {
      var override = await _s.read(key: _kServer);
      if (override != null && override == fallback) override = null;
      final url = override ?? fallback;
      if (url == null) return const AuthState();
      final token = await _s.read(key: _kToken);
      // Older builds saved the token next to px.server only.
      final owner = await _s.read(key: _kSessionServer) ?? await _s.read(key: _kServer);
      if (token == null || owner != url) return AuthState(serverUrl: url, custom: override != null);
      final userJson = await _s.read(key: _kUser);
      User? user;
      if (userJson != null) {
        try {
          user = User.fromJson(jsonDecode(userJson) as Map<String, dynamic>);
        } catch (_) {}
      }
      return AuthState(serverUrl: url, token: token, user: user, custom: override != null);
    } catch (_) {
      // A keychain that cannot be read (e.g. restored backup on a new device) means start over.
      return fallback == null ? const AuthState() : AuthState(serverUrl: fallback);
    }
  }

  /// Remembers a server picked in the app; null goes back to the built-in one.
  Future<void> saveServer(String? url) => url == null ? _s.delete(key: _kServer) : _s.write(key: _kServer, value: url);

  Future<void> saveSession(String server, String token, User user) async {
    await _s.write(key: _kSessionServer, value: server);
    await _s.write(key: _kToken, value: token);
    await _s.write(key: _kUser, value: jsonEncode(user.toJson()));
  }

  Future<void> saveUser(User user) => _s.write(key: _kUser, value: jsonEncode(user.toJson()));

  Future<void> clearSession() async {
    await _s.delete(key: _kToken);
    await _s.delete(key: _kUser);
    await _s.delete(key: _kSessionServer);
  }

  Future<void> clearAll() async {
    await clearSession();
    await _s.delete(key: _kServer);
  }
}

final sessionStoreProvider = Provider<SessionStore>((ref) => SessionStore());

/// The server this build was made for: the `PHOTOX_SERVER` build setting, or
/// for a web build the site it is served from (that site is the server).
/// Null means the user has to enter one.
String? builtInServerUrl({String define = kBuiltInServer, Uri? webBase}) {
  if (define.trim().isNotEmpty) {
    try {
      return normalizeServerUrl(define);
    } on ApiError {
      // A typo in the build config must not brick the app: fall back to asking.
    }
  }
  final base = webBase ?? (kIsWeb ? Uri.base : null);
  if (base != null && base.hasAuthority && (base.scheme == 'http' || base.scheme == 'https')) return base.origin;
  return null;
}

/// Overridable in tests.
final builtInServerProvider = Provider<String?>((ref) => builtInServerUrl());

/// Builds a Dio for [baseUrl]. [token] is read on every request so a fresh
/// sign-in takes effect without rebuilding the client.
Dio buildDio(String baseUrl, {String? Function()? token, void Function(ApiError e)? onError}) {
  final dio = Dio(
    BaseOptions(
      baseUrl: baseUrl,
      connectTimeout: const Duration(seconds: 12),
      receiveTimeout: const Duration(seconds: 60),
      headers: {'accept': 'application/json'},
    ),
  );
  dio.interceptors.add(
    InterceptorsWrapper(
      onRequest: (o, h) {
        final t = token?.call();
        if (t != null && !o.headers.containsKey('authorization')) o.headers['authorization'] = 'Bearer $t';
        h.next(o);
      },
      onError: (e, h) {
        onError?.call(ApiError.from(e));
        h.next(e);
      },
    ),
  );
  return dio;
}

/// Turns whatever the user typed into a base URL. No scheme means https,
/// except for obviously local addresses where http is the usual setup.
String normalizeServerUrl(String input) {
  var s = input.trim();
  if (s.isEmpty) throw const ApiError('BAD_URL', 'Enter your server address.');
  if (!s.contains('://')) {
    final host = s.split(RegExp(r'[/:]')).first.toLowerCase();
    final local =
        host == 'localhost' ||
        host.endsWith('.local') ||
        host.endsWith('.lan') ||
        RegExp(r'^(10|127)\.').hasMatch(host) ||
        RegExp(r'^192\.168\.').hasMatch(host) ||
        RegExp(r'^172\.(1[6-9]|2\d|3[01])\.').hasMatch(host) ||
        RegExp(r'^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.').hasMatch(host); // Tailscale CGNAT
    s = '${local ? 'http' : 'https'}://$s';
  }
  final u = Uri.tryParse(s);
  if (u == null || u.host.isEmpty || !(u.scheme == 'http' || u.scheme == 'https')) {
    throw const ApiError('BAD_URL', 'That does not look like a web address.');
  }
  var path = u.path.replaceAll(RegExp(r'/+$'), '');
  if (path.endsWith('/api')) path = path.substring(0, path.length - 4);
  return u.replace(path: path, query: null, fragment: null).toString().replaceAll(RegExp(r'[?#]$'), '');
}

/// Thrown when the user closes the Google sign-in browser. Not an error to show.
class SignInCancelled implements Exception {
  const SignInCancelled();
}

/// Google sign-in runs in the system browser on phones and tablets. Web
/// builds are served by the server, whose own web app handles Google; desktop
/// would need an embedded web view, which Google refuses.
bool get googleSignInSupported => !kIsWeb && (defaultTargetPlatform == TargetPlatform.android || defaultTargetPlatform == TargetPlatform.iOS);

/// PKCE (RFC 7636): a random verifier and its S256 challenge.
({String verifier, String challenge}) newPkce([Random? random]) {
  final r = random ?? Random.secure();
  final verifier = base64Url.encode(List<int>.generate(32, (_) => r.nextInt(256))).replaceAll('=', '');
  final challenge = base64Url.encode(sha256.convert(ascii.encode(verifier)).bytes).replaceAll('=', '');
  return (verifier: verifier, challenge: challenge);
}

/// Opens [url] in the system browser and returns the `photox://` URL it
/// ends on. Swappable in tests.
typedef BrowserAuth = Future<String> Function(String url, String callbackScheme);
final browserAuthProvider = Provider<BrowserAuth>(
  (ref) =>
      (url, scheme) => FlutterWebAuth2.authenticate(url: url, callbackUrlScheme: scheme),
);

class AuthController extends AsyncNotifier<AuthState> {
  SessionStore get _store => ref.read(sessionStoreProvider);

  @override
  Future<AuthState> build() async {
    // A keychain that never answers (seen with some Linux keyrings) must not
    // strand the app on the splash screen.
    final fallback = ref.read(builtInServerProvider);
    final saved = await _store
        .load(fallback: fallback)
        .timeout(const Duration(seconds: 4), onTimeout: () => fallback == null ? const AuthState() : AuthState(serverUrl: fallback));
    if (!saved.hasServer) return saved;
    // Refresh server info and the user in the background; a slow or offline
    // server must not keep the app on the splash screen.
    Future.microtask(() => _refresh(saved));
    return saved;
  }

  PhotoxApi _api(String url, {String? token}) => PhotoxApi(buildDio(url, token: () => token));

  Future<void> _refresh(AuthState s) async {
    try {
      final api = _api(s.serverUrl!, token: s.token);
      final info = await api.getServerInfo();
      var next = (state.value ?? s).copyWith(info: info);
      if (s.token != null && info.vaultState == 'unlocked') {
        try {
          final me = await api.getUsersMe();
          await _store.saveUser(me);
          next = next.copyWith(user: me);
        } on DioException catch (e) {
          if (ApiError.from(e).isUnauthorized) {
            await _store.clearSession();
            next = next.copyWith(clearToken: true);
          }
        }
      }
      state = AsyncData(next);
    } catch (_) {
      // Offline: keep the cached session and let screens show their own errors.
    }
  }

  Future<void> refresh() async {
    final s = state.value;
    if (s?.hasServer ?? false) await _refresh(s!);
  }

  /// The server this build was made for (null when there is none).
  String? get builtInServer => ref.read(builtInServerProvider);

  /// Checks that [input] is a PhotoX server and remembers it. A server other
  /// than the built-in one is kept as an override until [useBuiltInServer].
  Future<ServerInfo> connect(String input) async {
    final url = normalizeServerUrl(input);
    ServerInfo info;
    try {
      info = await _api(url).getServerInfo();
    } on DioException catch (e) {
      final err = ApiError.from(e);
      if (err.status == 404 || err.code == 'UNKNOWN') {
        throw const ApiError('NOT_PHOTOX', 'A server answered, but it is not PhotoX. Check the address.');
      }
      throw err;
    } on TypeError {
      throw const ApiError('NOT_PHOTOX', 'A server answered, but it is not PhotoX. Check the address.');
    }
    // Signed out, the answer is deliberately thin; the product marker is what makes it recognisable.
    if (info.product != 'photox') {
      throw const ApiError('NOT_PHOTOX', 'A server answered, but it is not PhotoX. Check the address.');
    }
    final custom = url != builtInServer;
    final same = url == state.value?.serverUrl;
    if (!same) {
      await _store.clearSession();
      _dropImages();
    }
    await _store.saveServer(custom ? url : null);
    state = AsyncData(same ? state.requireValue.copyWith(info: info, custom: custom) : AuthState(serverUrl: url, info: info, custom: custom));
    return info;
  }

  /// Drops an in-app server override and goes back to the built-in server
  /// (or to the connect screen when the build has none).
  Future<void> useBuiltInServer() async {
    final def = builtInServer;
    if (state.value?.serverUrl == def && !(state.value?.custom ?? false)) return;
    await _store.clearAll();
    _dropImages();
    if (def == null) {
      state = const AsyncData(AuthState());
      return;
    }
    final next = AuthState(serverUrl: def);
    state = AsyncData(next);
    await _refresh(next);
  }

  PhotoxApi _current() => _api(state.requireValue.serverUrl!, token: state.value?.token);

  /// Returns the MFA ticket when a second factor is needed, null when signed in.
  Future<String?> login(String email, String password) async {
    final res = await _guard(
      () => _current().postAuthLogin(
        body: LoginRequest(email: email.trim(), password: password, deviceName: deviceLabel()),
      ),
    );
    if (res.mfaRequired) return res.mfaTicket;
    await _signedIn(res.token!, res.user!);
    return null;
  }

  /// Google through the system browser. The server uses its own Web OAuth
  /// client, so the app needs no Google configuration; the one-time code it
  /// gets back is only redeemable with this sign-in's PKCE verifier.
  /// Returns the MFA ticket when a second factor is needed, null when signed in.
  Future<String?> signInWithGoogle({String? inviteToken}) async {
    final base = state.requireValue.serverUrl!;
    final pkce = newPkce();
    final start = Uri.parse('$base/api/auth/google/start').replace(
      queryParameters: {'app': kAppScheme, 'challenge': pkce.challenge, if (inviteToken != null && inviteToken.trim().isNotEmpty) 'invite': inviteToken.trim()},
    );
    String result;
    try {
      result = await ref.read(browserAuthProvider)(start.toString(), kAppScheme);
    } on PlatformException catch (e) {
      if (e.code == 'CANCELED' || e.code == 'CANCELLED') throw const SignInCancelled();
      throw ApiError('GOOGLE_FAILED', 'Could not open Google sign-in (${e.message ?? e.code}).');
    }
    final q = Uri.parse(result).queryParameters;
    if (q['error'] != null) throw ApiError('GOOGLE_FAILED', q['error']!);
    final code = q['code'];
    if (code == null || code.isEmpty) throw const ApiError('GOOGLE_FAILED', 'Google sign-in did not finish. Try again.');
    final res = await _guard(
      () => _current().postAuthGoogleExchange(
        body: GoogleExchangeRequest(code: code, verifier: pkce.verifier, deviceName: deviceLabel()),
      ),
    );
    if (res.mfaRequired) return res.mfaTicket;
    await _signedIn(res.token!, res.user!);
    return null;
  }

  Future<void> verifyMfa(String ticket, String code) async {
    final res = await _guard(
      () => _current().postAuthMfa(
        body: MfaLoginRequest(ticket: ticket, code: code.replaceAll(' ', '')),
      ),
    );
    await _signedIn(res.token, res.user);
  }

  Future<void> setupOwner({required String name, required String email, required String password}) async {
    final res = await _guard(
      () => _current().postAuthSetup(
        body: SetupRequest(name: name.trim(), email: email.trim(), password: password),
      ),
    );
    await _signedIn(res.token, res.user);
  }

  Future<void> register({required String name, required String email, required String password, String? inviteToken}) async {
    final res = await _guard(
      () => _current().postAuthRegister(
        body: RegisterRequest(
          name: name.trim(),
          email: email.trim(),
          password: password,
          inviteToken: (inviteToken?.trim().isEmpty ?? true) ? null : inviteToken!.trim(),
        ),
      ),
    );
    await _signedIn(res.token, res.user);
  }

  /// Forced (or voluntary) password change. Other sessions are signed out by the server.
  Future<void> changePassword({String? current, required String next}) async {
    await _guard(
      () => _current().postUsersMePassword(
        body: ChangePasswordRequest(currentPassword: (current?.isEmpty ?? true) ? null : current, newPassword: next),
      ),
    );
    await _reloadUser();
  }

  Future<MfaSetup> startMfaSetup() => _guard(() => _current().postUsersMeMfaSetup());

  Future<List<String>> enableMfa(String code) async {
    final r = await _guard(() => _current().postUsersMeMfaEnable(body: MfaCodeRequest(code: code.replaceAll(' ', ''))));
    return r.recoveryCodes;
  }

  /// Re-reads the signed-in user (after a gate is cleared).
  Future<void> _reloadUser() async {
    final me = await _guard(() => _current().getUsersMe());
    await _store.saveUser(me);
    state = AsyncData(state.requireValue.copyWith(user: me));
  }

  Future<void> reloadUser() => _reloadUser();

  /// Unlocks an encrypted server. Returns how long to wait when rate limited.
  Future<VaultStatus> unlockVault(String secret) async {
    final st = await _guard(() => _current().postVaultUnlock(body: VaultUnlockRequest(secret: secret)));
    await refresh();
    return st;
  }

  Future<void> signOut() async {
    try {
      await _current().postAuthLogout();
    } catch (_) {}
    await _store.clearSession();
    // The Locked folder PIN belongs to the account that just left: whoever
    // signs in next on this device must not inherit it.
    await ref.read(lockedPinStoreProvider).clear();
    _dropImages();
    state = AsyncData(state.requireValue.copyWith(clearToken: true));
  }

  /// Decoded photos of the account that just left must not linger in memory.
  void _dropImages() => PaintingBinding.instance.imageCache
    ..clear()
    ..clearLiveImages();

  /// Called by the app client when any request comes back 401.
  Future<void> sessionExpired() async {
    if (state.value?.token == null) return;
    await _store.clearSession();
    _dropImages();
    state = AsyncData(state.requireValue.copyWith(clearToken: true));
  }

  Future<void> _signedIn(String token, User user) async {
    await _store.saveSession(state.requireValue.serverUrl!, token, user);
    state = AsyncData(state.requireValue.copyWith(token: token, user: user));
    // The signed-out server info holds nothing but the sign-in essentials, so the settings this app
    // shows (library name, map, trash retention) are only readable now.
    unawaited(_refreshInfo());
  }

  /// Re-reads the server info with whatever session there is now.
  Future<void> _refreshInfo() async {
    final s = state.value;
    if (s == null || !s.hasServer) return;
    try {
      final info = await _api(s.serverUrl!, token: s.token).getServerInfo();
      if (state.value != null) state = AsyncData(state.requireValue.copyWith(info: info));
    } catch (_) {
      // Offline or just signed out again: the cached info stays.
    }
  }

  Future<T> _guard<T>(Future<T> Function() f) async {
    try {
      return await f();
    } on DioException catch (e) {
      final err = ApiError.from(e);
      if (err.isVaultSealed) unawaited(refresh());
      throw err;
    }
  }
}

final authProvider = AsyncNotifierProvider<AuthController, AuthState>(AuthController.new);

/// The signed-in API client. Rebuilt only when the server or token changes.
final apiProvider = Provider<PhotoxApi>((ref) {
  final s = ref.watch(authProvider.select((a) => (a.value?.serverUrl, a.value?.token)));
  final url = s.$1 ?? 'http://invalid.local';
  final token = s.$2;
  final dio = buildDio(
    url,
    token: () => token,
    onError: (e) {
      final auth = ref.read(authProvider.notifier);
      if (e.isUnauthorized && token != null) auth.sessionExpired();
      if (e.isVaultSealed) auth.refresh();
    },
  );
  ref.onDispose(dio.close);
  return PhotoxApi(dio);
});

/// Headers for image and video loaders, which fetch URLs outside Dio.
final authHeadersProvider = Provider<Map<String, String>>((ref) {
  final token = ref.watch(authProvider.select((a) => a.value?.token));
  return token == null ? const {} : {'authorization': 'Bearer $token'};
});
