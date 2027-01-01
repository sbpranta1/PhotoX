import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:crypto/crypto.dart';
import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:photo_manager/photo_manager.dart' show PermissionState;
import 'package:photox/api/api_error.dart';
import 'package:photox/api/client.g.dart';
import 'package:photox/api/models.g.dart';
import 'package:photox/core/session.dart';
import 'package:photox/features/backup/api_server.dart';
import 'package:photox/features/backup/backup_controller.dart';
import 'package:photox/features/backup/backup_engine.dart';
import 'package:photox/features/backup/device_source.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// A phone library backed by real temp files, so hashing runs for real.
class _Source implements BackupSource {
  _Source(this.dir);
  final Directory dir;
  final items = <BackupItem>[];
  final bytes = <String, List<int>>{};
  final opened = <String>[];
  final unreadable = <String>{};
  int released = 0;

  void add(String id, String content, {int modified = 1, int created = 0, int part = 0}) {
    final it = BackupItem(localId: id, part: part, modifiedSec: modified, createdMs: created);
    items.removeWhere((i) => i.key == it.key);
    items.add(it);
    bytes[it.key] = utf8.encode(content);
  }

  @override
  Future<List<BackupItem>> list() async => [...items];

  @override
  Future<BackupFile?> open(BackupItem item) async {
    opened.add(item.key);
    if (unreadable.contains(item.key)) return null;
    final f = File('${dir.path}/${item.key.replaceAll('#', '_')}.jpg');
    await f.writeAsBytes(bytes[item.key]!);
    return BackupFile(path: f.path, filename: '${item.key}.jpg', size: bytes[item.key]!.length);
  }

  @override
  Future<void> release() async => released++;
}

String _sha(String s) => _sha1(utf8.encode(s));
String _sha1(List<int> b) => sha1.convert(b).toString();

class _Server implements BackupServer {
  final mine = <String>{};
  final partner = <String>{};
  final uploads = <String>[];
  final claims = <String>[];
  ApiError? failWith;
  final reject = <String, ApiError>{};

  @override
  Future<({Set<String> mine, Set<String> partner})> exists(List<String> sums) async =>
      (mine: sums.where(mine.contains).toSet(), partner: sums.where((s) => partner.contains(s) && !mine.contains(s)).toSet());

  @override
  Future<Set<String>> claim(List<String> sums) async {
    claims.addAll(sums);
    mine.addAll(sums);
    return sums.toSet();
  }

  @override
  Future<void> upload(
    BackupFile file, {
    required int modifiedMs,
    required int tzOffsetMin,
    void Function(int sent)? onBytes,
    String? resumeId,
    void Function(String? id)? onSession,
    bool Function()? cancelled,
  }) async {
    final f = failWith;
    if (f != null) throw f;
    final r = reject[file.filename];
    if (r != null) throw r;
    onBytes?.call(file.size);
    uploads.add(file.filename);
    mine.add(_sha1(await File(file.path).readAsBytes()));
  }
}

Future<BackupProgress> _run(BackupEngine e, {void Function()? canContinue}) => e.run(onProgress: (_) {}, canContinue: canContinue);

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late Directory dir;
  setUp(() async => dir = await Directory.systemTemp.createTemp('px-backup'));
  tearDown(() async => dir.delete(recursive: true));

  BackupEngine engine(_Source s, _Server srv, BackupIndex idx) => BackupEngine(source: s, server: srv, index: idx, batchSize: 2, tzOffsetMin: () => 330);

  test('uploads what is new, skips what the server has, claims the partner copies', () async {
    final s = _Source(dir)
      ..add('a', 'alpha')
      ..add('b', 'bravo')
      ..add('c', 'charlie')
      ..add('d', 'delta');
    final srv = _Server()
      ..mine.add(_sha('bravo'))
      ..partner.add(_sha('charlie'));
    final p = await _run(engine(s, srv, BackupIndex()));
    expect(p.phase, BackupPhase.done);
    expect(p.total, 4);
    expect(p.remaining, 0);
    expect(p.uploaded, 2);
    expect(srv.uploads, ['a.jpg', 'd.jpg'], reason: 'newest-first order is kept');
    expect(srv.claims, [_sha('charlie')]);
    expect(s.released, greaterThan(0));
  });

  test('a second run reads nothing it has already backed up', () async {
    final s = _Source(dir)
      ..add('a', 'alpha')
      ..add('b', 'bravo');
    final srv = _Server();
    final idx = BackupIndex();
    await _run(engine(s, srv, idx));
    s.opened.clear();
    final p = await _run(engine(s, srv, idx));
    expect(s.opened, isEmpty);
    expect(p.phase, BackupPhase.done);
    expect(p.uploaded, 0);
  });

  test('an edited photo is checked again and uploaded when its bytes changed', () async {
    final s = _Source(dir)..add('a', 'alpha');
    final srv = _Server();
    final idx = BackupIndex();
    await _run(engine(s, srv, idx));
    s.add('a', 'alpha', modified: 2); // metadata-only change: same bytes
    await _run(engine(s, srv, idx));
    expect(srv.uploads, ['a.jpg']);
    s.add('a', 'alpha edited', modified: 3);
    await _run(engine(s, srv, idx));
    expect(srv.uploads, ['a.jpg', 'a.jpg']);
  });

  test('files the server will never take are skipped for good; outages are retried', () async {
    final s = _Source(dir)
      ..add('a', 'alpha')
      ..add('b', 'bravo');
    final srv = _Server()..reject['a.jpg'] = const ApiError('UNSUPPORTED_CONTENT', 'nope', status: 415);
    final idx = BackupIndex();
    var p = await _run(engine(s, srv, idx));
    expect(p.phase, BackupPhase.done);
    expect(p.skipped, 1);
    expect(srv.uploads, ['b.jpg']);

    s.add('c', 'charlie');
    srv.failWith = const ApiError('OFFLINE', 'Cannot reach the server');
    p = await _run(engine(s, srv, idx));
    expect(p.phase, BackupPhase.error);
    expect(p.remaining, 1);
    expect(p.message, contains('reach'));

    srv.failWith = null;
    p = await _run(engine(s, srv, idx));
    expect(p.phase, BackupPhase.done);
    expect(srv.uploads, ['b.jpg', 'c.jpg'], reason: 'the rejected file is not tried again');
  });

  test('a full quota stops the run instead of skipping files', () async {
    final s = _Source(dir)..add('a', 'alpha');
    final srv = _Server()..failWith = const ApiError('QUOTA_EXCEEDED', 'Storage quota exceeded', status: 413);
    final p = await _run(engine(s, srv, BackupIndex()));
    expect(p.phase, BackupPhase.error);
    expect(p.skipped, 0);
    expect(p.remaining, 1);
  });

  test('losing Wi-Fi mid-run parks it as waiting', () async {
    final s = _Source(dir)
      ..add('a', 'alpha')
      ..add('b', 'bravo')
      ..add('c', 'charlie');
    final srv = _Server();
    var calls = 0;
    final p = await _run(
      engine(s, srv, BackupIndex()),
      canContinue: () {
        if (++calls > 3) throw const BackupStopped(BackupPhase.waitingForWifi, 'Waiting for Wi-Fi');
      },
    );
    expect(p.phase, BackupPhase.waitingForWifi);
    expect(p.remaining, greaterThan(0));
    expect(srv.uploads.length, lessThan(3));
  });

  test('a file that cannot be read now is left for the next run', () async {
    final s = _Source(dir)
      ..add('a', 'alpha')
      ..add('b', 'bravo');
    s.unreadable.add('a');
    final srv = _Server();
    final idx = BackupIndex();
    var p = await _run(engine(s, srv, idx));
    expect(p.phase, BackupPhase.error);
    expect(p.remaining, 1);
    expect(p.message, contains('could not be read'));
    s.unreadable.clear();
    p = await _run(engine(s, srv, idx));
    expect(p.phase, BackupPhase.done);
    expect(srv.uploads, ['b.jpg', 'a.jpg']);
  });

  test('Live Photos upload both halves', () async {
    final s = _Source(dir)
      ..add('live', 'still')
      ..add('live', 'motion', part: 1);
    final srv = _Server();
    await _run(engine(s, srv, BackupIndex()));
    expect(srv.uploads, ['live.jpg', 'live#1.jpg']);
  });

  test('the index survives a restart', () async {
    final f = File('${dir.path}/idx/acct.json');
    final s = _Source(dir)..add('a', 'alpha');
    final srv = _Server();
    await _run(engine(s, srv, BackupIndex(f)));
    expect(await f.exists(), isTrue);
    final again = BackupIndex(f);
    await again.load();
    expect(again['a']?.s, 'done');
    expect(again['a']?.h, _sha('alpha'));
  });

  test('a damaged index is simply rebuilt', () async {
    final f = File('${dir.path}/bad.json')..writeAsStringSync('{not json');
    final idx = BackupIndex(f);
    await idx.load();
    expect(idx.length, 0);
  });

  test('hashing matches SHA-1', () async {
    final f = File('${dir.path}/h.bin')..writeAsBytesSync(utf8.encode('abc'));
    expect(await sha1OfFile(f.path), 'a9993e364706816aba3e25717850c26c9cd0d89d');
  });

  test('upload names keep the real extension', () {
    expect(uploadName('IMG_0001.HEIC', '/cache/IMG_0001.HEIC'), 'IMG_0001.HEIC');
    expect(uploadName('IMG_0001.HEIC', '/cache/IMG_0001.MOV'), 'IMG_0001.MOV');
    expect(uploadName('', '/storage/DCIM/Camera/PXL_1.jpg'), 'PXL_1.jpg');
    expect(uploadName('Screenshot', '/x/y.png'), 'Screenshot.png');
  });

  test('which server answers mean skip for good', () {
    expect(permanentRejection(const ApiError('VIRUS_FOUND', '', status: 422)), 'VIRUS_FOUND');
    expect(permanentRejection(const ApiError('TOO_LARGE', '', status: 413)), 'TOO_LARGE');
    expect(permanentRejection(const ApiError('QUOTA_EXCEEDED', '', status: 413)), isNull);
    expect(permanentRejection(const ApiError('HTTP_503', '', status: 503)), isNull);
    expect(permanentRejection(const ApiError('OFFLINE', '')), isNull);
  });

  group('ApiBackupServer', () {
    test('small files go in one request with their dates', () async {
      final a = _UploadAdapter();
      final srv = ApiBackupServer(_api(a), retryDelay: Duration.zero);
      final f = File('${dir.path}/small.jpg')..writeAsBytesSync(List.filled(10, 7));
      var sent = 0;
      await srv.upload(BackupFile(path: f.path, filename: 'small.jpg', size: 10), modifiedMs: 1700000000000, tzOffsetMin: 330, onBytes: (n) => sent = n);
      expect(a.calls.single.path, '/api/assets');
      expect(a.calls.single.headers['x-filename'], 'small.jpg');
      expect(a.calls.single.headers['x-file-modified'], '1700000000000');
      expect(a.calls.single.headers['x-timezone-offset'], '330');
      expect(a.calls.single.bytes, 10);
      expect(sent, 10);
    });

    test('big files go in resumable pieces, and resume where the server got to', () async {
      final a = _UploadAdapter(piece: 4);
      final srv = ApiBackupServer(_api(a), retryDelay: Duration.zero, directLimit: 4);
      final f = File('${dir.path}/big.mov')..writeAsBytesSync(List.generate(10, (i) => i));
      final file = BackupFile(path: f.path, filename: 'big.mov', size: 10);
      String? session;
      await srv.upload(file, modifiedMs: 1, tzOffsetMin: 0, onSession: (id) => session ??= id);
      expect(a.calls.map((c) => '${c.method} ${c.path}${c.offset == null ? '' : '@${c.offset}'}'), [
        'POST /api/uploads',
        'PUT /api/uploads/u1@0',
        'PUT /api/uploads/u1@4',
        'PUT /api/uploads/u1@8',
        'POST /api/uploads/u1/finish',
      ]);
      expect(a.received, List.generate(10, (i) => i));
      expect(session, 'u1');

      // A restart after the first piece: it asks, then sends only the rest.
      final b = _UploadAdapter(piece: 4)..preset = (id: 'u9', offset: 4);
      await ApiBackupServer(_api(b), retryDelay: Duration.zero, directLimit: 4).upload(file, modifiedMs: 1, tzOffsetMin: 0, resumeId: 'u9');
      expect(b.calls.map((c) => '${c.method} ${c.path}${c.offset == null ? '' : '@${c.offset}'}'), [
        'GET /api/uploads/u9',
        'PUT /api/uploads/u9@4',
        'PUT /api/uploads/u9@8',
        'POST /api/uploads/u9/finish',
      ]);
    });

    test('finish is retried while the virus scanner is busy', () async {
      final a = _UploadAdapter(piece: 4)..busyFinishes = 2;
      final f = File('${dir.path}/big2.mov')..writeAsBytesSync(List.filled(6, 1));
      await ApiBackupServer(_api(a), retryDelay: Duration.zero, directLimit: 4).upload(BackupFile(path: f.path, filename: 'big2.mov', size: 6), modifiedMs: 1, tzOffsetMin: 0);
      expect(a.calls.where((c) => c.path.endsWith('/finish')).length, 3);
    });

    test('exists and claim map checksums', () async {
      final a = _UploadAdapter()
        ..existsBody = {
          'existing': [
            {'checksum': 'AB' * 20, 'id': '00000000-0000-0000-0000-000000000001'},
          ],
          'partner': [
            {'checksum': 'cd' * 20, 'id': '00000000-0000-0000-0000-000000000002'},
          ],
        };
      final r = await ApiBackupServer(_api(a)).exists(['ab' * 20, 'cd' * 20, 'ef' * 20]);
      expect(r.mine, {'ab' * 20});
      expect(r.partner, {'cd' * 20});
    });
  });

  group('BackupController', () {
    setUp(() => SharedPreferences.setMockInitialValues({}));

    test('turning on without photo access explains what is needed', () async {
      final c = _container(_Platform(permission: PermissionState.denied));
      addTearDown(c.dispose);
      c.listen(backupProvider, (_, _) {});
      await _settle();
      expect(await c.read(backupProvider.notifier).setEnabled(true), isFalse);
      expect(c.read(backupProvider).progress.phase, BackupPhase.needsPermission);
      expect(c.read(backupProvider).settings.enabled, isFalse);
    });

    test('Wi-Fi only waits off Wi-Fi, then backs up when it joins', () async {
      final plat = _Platform(permission: PermissionState.authorized, wifi: false, dir: dir);
      plat.source0.add('a', 'alpha');
      final srv = _Server();
      final c = _container(plat, server: srv);
      addTearDown(c.dispose);
      c.listen(backupProvider, (_, _) {});
      await _settle();
      expect(await c.read(backupProvider.notifier).setEnabled(true), isTrue);
      await _settle(ms: 700);
      expect(c.read(backupProvider).progress.phase, BackupPhase.waitingForWifi);
      expect(srv.uploads, isEmpty);

      plat.wifi = true;
      plat.wifiEvents.add(true);
      await _settle(ms: 2600);
      expect(c.read(backupProvider).progress.phase, BackupPhase.done);
      expect(srv.uploads, ['a.jpg']);

      final saved = (await SharedPreferences.getInstance()).getString('backup.settings.v1');
      expect(jsonDecode(saved!)['enabled'], isTrue);
    });
  });
}

Future<void> _settle({int ms = 50}) => Future<void>.delayed(Duration(milliseconds: ms));

ProviderContainer _container(_Platform p, {_Server? server}) => ProviderContainer(
  overrides: [
    authProvider.overrideWith(() => _Auth(AuthState(serverUrl: 'http://test', token: 't', user: _user))),
    backupPlatformProvider.overrideWithValue(p),
    backupServerProvider.overrideWithValue(server ?? _Server()),
  ],
);

final _user = User(
  id: 'u1',
  email: 'mom@family.test',
  name: 'Mom',
  role: 'user',
  isOwner: false,
  status: 'active',
  quotaBytes: null,
  mfaEnabled: false,
  hasPassword: true,
  googleLinked: false,
  mustChangePassword: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  lastLoginAt: null,
);

class _Auth extends AuthController {
  _Auth(this._s);
  final AuthState _s;
  @override
  Future<AuthState> build() async => _s;
}

class _Platform implements BackupPlatform {
  _Platform({required PermissionState permission, this.wifi = true, Directory? dir}) : _perm = permission, source0 = _Source(dir ?? Directory.systemTemp), _dir = dir;
  final PermissionState _perm;
  bool wifi;
  final _Source source0;
  final Directory? _dir;
  final wifiEvents = StreamController<bool>.broadcast();

  @override
  Future<PermissionState> permission({bool ask = false}) async => _perm;
  @override
  Future<bool> onWifi() async => wifi;
  @override
  Stream<bool> wifiChanges() => wifiEvents.stream;
  @override
  void watchLibrary(void Function() onChange) {}
  @override
  void unwatchLibrary() {}
  @override
  BackupSource source(BackupSettings s) => source0;
  @override
  Future<File> indexFile(String account) async => File('${(_dir ?? Directory.systemTemp).path}/idx-$account.json');
  @override
  Future<void> openSettings() async {}
}

PhotoxApi _api(HttpClientAdapter a) => PhotoxApi(Dio(BaseOptions(baseUrl: 'http://test'))..httpClientAdapter = a);

/// A miniature upload server: one-shot POST /assets plus the resumable flow.
class _UploadAdapter implements HttpClientAdapter {
  _UploadAdapter({this.piece = 64});
  final int piece;
  final calls = <({String method, String path, int? offset, Map<String, dynamic> headers, int bytes})>[];
  final received = <int>[];
  ({String id, int offset})? preset;
  int busyFinishes = 0;
  Map<String, dynamic> existsBody = {'existing': [], 'partner': []};
  int _size = 0;
  int _offset = 0;
  String _id = 'u1';

  Map<String, dynamic> _state() => {'id': _id, 'filename': 'f', 'size': _size, 'offset': _offset, 'chunkSize': 1, 'pieceBytes': piece, 'complete': _offset == _size};

  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? body, Future<void>? cancel) async {
    final data = <int>[];
    if (body != null) {
      await for (final c in body) {
        data.addAll(c);
      }
    }
    final off = o.queryParameters['offset'] as int?;
    calls.add((method: o.method, path: o.path, offset: off, headers: o.headers, bytes: data.length));
    ResponseBody json(Object v, [int status = 200]) => ResponseBody.fromString(jsonEncode(v), status, headers: {
      Headers.contentTypeHeader: [Headers.jsonContentType],
    });
    if (o.path == '/api/assets') return json({'id': 'a1', 'duplicate': false, 'status': 'processing'}, 201);
    if (o.path == '/api/assets/exists') return json(existsBody);
    if (o.method == 'POST' && o.path == '/api/uploads') {
      _size = (o.data as Map)['size'] as int;
      return json(_state(), 201);
    }
    if (o.method == 'GET' && o.path.startsWith('/api/uploads/')) {
      final p = preset;
      if (p != null) {
        _id = p.id;
        _offset = p.offset;
        _size = 10;
      }
      return json(_state());
    }
    if (o.method == 'PUT') {
      received.addAll(data);
      _offset += data.length;
      return json(_state());
    }
    if (o.path.endsWith('/finish')) {
      if (busyFinishes > 0) {
        busyFinishes--;
        return json({
          'error': {'code': 'SCAN_FAILED', 'message': 'busy'},
        }, 503);
      }
      return json({'id': 'a2', 'duplicate': false, 'status': 'processing'}, 201);
    }
    return json({
      'error': {'code': 'NOT_FOUND', 'message': o.path},
    }, 404);
  }

  @override
  void close({bool force = false}) {}
}
