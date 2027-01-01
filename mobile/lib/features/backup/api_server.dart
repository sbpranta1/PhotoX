import 'dart:async';
import 'dart:io';
import 'dart:math' as math;

import 'package:dio/dio.dart';

import '../../api/api_error.dart';
import '../../api/client.g.dart';
import '../../api/models.g.dart';
import 'backup_engine.dart';

/// Files up to this size go in one request. Bigger ones use resumable
/// uploads, which also keeps every request under Cloudflare's 100 MB limit.
const kDirectUploadLimit = 48 << 20;

/// [BackupServer] on top of the generated PhotoX client.
class ApiBackupServer implements BackupServer {
  ApiBackupServer(this.api, {this.retryDelay = const Duration(seconds: 3), this.directLimit = kDirectUploadLimit});
  final PhotoxApi api;
  final Duration retryDelay;
  final int directLimit;

  @override
  Future<({Set<String> mine, Set<String> partner})> exists(List<String> sums) async {
    final mine = <String>{};
    final partner = <String>{};
    // The server takes up to 5000 per call.
    for (var i = 0; i < sums.length; i += 5000) {
      final r = await api.postAssetsExists(body: ExistsRequest(checksums: sums.sublist(i, math.min(i + 5000, sums.length))));
      mine.addAll(r.existing.map((e) => e.checksum.toLowerCase()));
      partner.addAll(r.partner.map((e) => e.checksum.toLowerCase()));
    }
    return (mine: mine, partner: partner);
  }

  @override
  Future<Set<String>> claim(List<String> sums) async {
    final out = <String>{};
    for (var i = 0; i < sums.length; i += 1000) {
      final r = await api.postAssetsClaim(body: ClaimRequest(checksums: sums.sublist(i, math.min(i + 1000, sums.length))));
      out.addAll(r.claimed.map((c) => c.checksum.toLowerCase()));
    }
    return out;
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
    final f = File(file.path);
    if (file.size <= directLimit) {
      await _guard(
        () => api.postAssets(
          data: counted(f.openRead(), 0, onBytes),
          length: file.size,
          xFilename: file.filename,
          xFileModified: '$modifiedMs',
          xTimezoneOffset: '$tzOffsetMin',
        ),
      );
      return;
    }

    UploadState? s;
    if (resumeId != null) {
      try {
        s = await api.getUploadsById(resumeId);
        if (s.size.toInt() != file.size) s = null;
      } on DioException catch (e) {
        if (e.response?.statusCode != 404) throw ApiError.from(e);
      }
    }
    final UploadState session =
        s ?? await _guard(() => api.postUploads(body: StartUploadRequest(filename: file.filename, size: file.size, modifiedMs: modifiedMs, tzOffsetMin: tzOffsetMin)));
    onSession?.call(session.id);
    var offset = session.offset.toInt();
    final piece = math.max(session.pieceBytes.toInt(), session.chunkSize.toInt());
    var failures = 0;
    while (offset < file.size) {
      if (cancelled?.call() ?? false) throw const BackupStopped(BackupPhase.off, 'Backup is off');
      final end = math.min(offset + piece, file.size);
      try {
        final next = await api.putUploadsById(session.id, data: counted(f.openRead(offset, end), offset, onBytes), length: end - offset, offset: offset);
        offset = next.offset.toInt();
        failures = 0;
      } on DioException catch (e) {
        final err = ApiError.from(e);
        // A dropped connection mid-piece: ask where the server got to and go on from there.
        if (!_transient(err) || ++failures > 4) throw err;
        await Future<void>.delayed(retryDelay * failures);
        offset = (await _guard(() => api.getUploadsById(session.id))).offset.toInt();
      }
    }
    for (var attempt = 0; ; attempt++) {
      try {
        await api.postUploadsByIdFinish(session.id);
        break;
      } on DioException catch (e) {
        final err = ApiError.from(e);
        // 503: the virus scanner is busy; the server keeps the upload for a retry.
        if (err.status != 503 || attempt >= 3) throw err;
        await Future<void>.delayed(retryDelay * (attempt + 1) * 5);
      }
    }
    onSession?.call(null);
  }

  static bool _transient(ApiError e) => e.isOffline || (e.status != null && e.status! >= 500);

  static Future<T> _guard<T>(Future<T> Function() f) async {
    try {
      return await f();
    } on DioException catch (e) {
      throw ApiError.from(e);
    }
  }
}

/// Passes the bytes through, reporting the running total from [base].
Stream<List<int>> counted(Stream<List<int>> s, int base, void Function(int sent)? onBytes) {
  if (onBytes == null) return s;
  var sent = base;
  return s.map((chunk) {
    sent += chunk.length;
    onBytes(sent);
    return chunk;
  });
}
