import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:isolate';

import 'package:crypto/crypto.dart';

import '../../api/api_error.dart';

/// One file to back up. A Live Photo is two: the still (part 0) and its
/// motion video (part 1), which the server pairs up again on arrival.
class BackupItem {
  const BackupItem({required this.localId, this.part = 0, required this.modifiedSec, required this.createdMs, this.isVideo = false});

  /// The phone's own id for the photo (MediaStore id or PHAsset localIdentifier).
  final String localId;
  final int part;

  /// Changes when the photo is edited on the phone, which makes it a new backup.
  final int modifiedSec;

  /// When it was taken, as far as the phone knows. The server prefers the file's own EXIF date.
  final int createdMs;
  final bool isVideo;

  String get key => part == 0 ? localId : '$localId#$part';

  @override
  String toString() => 'BackupItem($key)';
}

/// The original file on disk, ready to hash and send.
class BackupFile {
  const BackupFile({required this.path, required this.filename, required this.size});
  final String path;
  final String filename;
  final int size;
}

/// The phone's photo library.
abstract class BackupSource {
  /// Everything the backup settings cover, newest first.
  Future<List<BackupItem>> list();

  /// The original file (on iOS this may download it from iCloud first).
  /// Null when it has gone or cannot be read right now.
  Future<BackupFile?> open(BackupItem item);

  /// Drop any temporary copies [open] made.
  Future<void> release();
}

/// The three calls backup needs from the server.
abstract class BackupServer {
  /// Which checksums are already in my library, and which my Duo partner has.
  Future<({Set<String> mine, Set<String> partner})> exists(List<String> sums);

  /// Adds the partner's copies to my library; returns the checksums that worked.
  Future<Set<String>> claim(List<String> sums);

  /// Sends one file. [resumeId] continues an earlier resumable upload;
  /// [onSession] hands out a new one so it can be resumed after a restart.
  Future<void> upload(
    BackupFile file, {
    required int modifiedMs,
    required int tzOffsetMin,
    void Function(int sent)? onBytes,
    String? resumeId,
    void Function(String? id)? onSession,
    bool Function()? cancelled,
  });
}

/// What the index remembers about one phone photo.
class IndexEntry {
  IndexEntry({required this.m, this.h, this.s, this.u});

  /// modifiedSec the checksum belongs to.
  int m;

  /// SHA-1 of the original file.
  String? h;

  /// 'done', or 'skip:CODE' for a file the server will never take (wrong type, too large, virus).
  String? s;

  /// Resumable upload in progress.
  String? u;

  bool get settled => s != null;

  List<Object?> toJson() => [m, h, s, u];

  static IndexEntry fromJson(List<dynamic> j) =>
      IndexEntry(m: (j[0] as num).toInt(), h: j.length > 1 ? j[1] as String? : null, s: j.length > 2 ? j[2] as String? : null, u: j.length > 3 ? j[3] as String? : null);
}

/// Remembers checksums and what is already backed up, so a second run only
/// reads the photos that are new or edited. One file per server account.
class BackupIndex {
  BackupIndex([this.file]);

  /// Null keeps it in memory (tests).
  final File? file;
  final Map<String, IndexEntry> _m = {};
  bool _dirty = false;

  int get length => _m.length;
  IndexEntry? operator [](String key) => _m[key];

  Future<void> load() async {
    final f = file;
    if (f == null || !await f.exists()) return;
    try {
      final j = jsonDecode(await f.readAsString()) as Map<String, dynamic>;
      final e = j['e'] as Map<String, dynamic>? ?? const {};
      _m
        ..clear()
        ..addAll(e.map((k, v) => MapEntry(k, IndexEntry.fromJson(v as List<dynamic>))));
    } on Object {
      // A damaged index only costs a re-check: every photo is hashed again and
      // the server says which it already has.
      _m.clear();
    }
  }

  void put(String key, IndexEntry e) {
    _m[key] = e;
    _dirty = true;
  }

  void touch() => _dirty = true;

  /// Written to a side file first so a crash mid-write never loses the index.
  Future<void> save() async {
    final f = file;
    if (f == null || !_dirty) return;
    final tmp = File('${f.path}.tmp');
    await tmp.parent.create(recursive: true);
    await tmp.writeAsString(jsonEncode({'v': 1, 'e': _m.map((k, v) => MapEntry(k, v.toJson()))}), flush: true);
    await tmp.rename(f.path);
    _dirty = false;
  }

  Future<void> clear() async {
    _m.clear();
    _dirty = false;
    final f = file;
    if (f != null && await f.exists()) await f.delete();
  }
}

enum BackupPhase {
  /// Backup is switched off.
  off,

  /// The phone has not given access to its photos.
  needsPermission,

  /// Only on Wi-Fi, and the phone is not on Wi-Fi.
  waitingForWifi,

  /// Reading the library and comparing it with the server.
  scanning,
  uploading,

  /// Everything covered by the settings is on the server.
  done,

  /// Stopped on a problem; tried again later.
  error,
}

/// What the backup is doing, for the chip and the backup screen.
class BackupProgress {
  const BackupProgress({
    this.phase = BackupPhase.off,
    this.total = 0,
    this.remaining = 0,
    this.uploaded = 0,
    this.current,
    this.currentSize = 0,
    this.currentSent = 0,
    this.message,
    this.lastDone,
    this.skipped = 0,
  });

  final BackupPhase phase;

  /// Photos and videos the settings cover.
  final int total;

  /// Of those, not on the server yet.
  final int remaining;

  /// Sent in this run.
  final int uploaded;

  /// Skipped for good (the server will not take them).
  final int skipped;
  final String? current;
  final int currentSize;
  final int currentSent;
  final String? message;
  final DateTime? lastDone;

  bool get busy => phase == BackupPhase.scanning || phase == BackupPhase.uploading;
  double get fraction => total == 0 ? 1 : ((total - remaining) / total).clamp(0.0, 1.0);
  double get currentFraction => currentSize == 0 ? 0 : (currentSent / currentSize).clamp(0.0, 1.0);

  BackupProgress copyWith({
    BackupPhase? phase,
    int? total,
    int? remaining,
    int? uploaded,
    int? skipped,
    String? current,
    bool clearCurrent = false,
    int? currentSize,
    int? currentSent,
    String? message,
    bool clearMessage = false,
    DateTime? lastDone,
  }) => BackupProgress(
    phase: phase ?? this.phase,
    total: total ?? this.total,
    remaining: remaining ?? this.remaining,
    uploaded: uploaded ?? this.uploaded,
    skipped: skipped ?? this.skipped,
    current: clearCurrent ? null : (current ?? this.current),
    currentSize: clearCurrent ? 0 : (currentSize ?? this.currentSize),
    currentSent: clearCurrent ? 0 : (currentSent ?? this.currentSent),
    message: clearMessage ? null : (message ?? this.message),
    lastDone: lastDone ?? this.lastDone,
  );
}

/// Why a run ended early.
class BackupStopped implements Exception {
  const BackupStopped(this.phase, this.message);
  final BackupPhase phase;
  final String message;
  @override
  String toString() => message;
}

/// SHA-1 of a file, read in a background isolate so the grid never stutters.
Future<String> sha1OfFile(String path) => Isolate.run(() async => (await sha1.bind(File(path).openRead()).first).toString());

/// Server answers that mean "this file will never be accepted", so the run
/// moves on instead of trying it again every time.
String? permanentRejection(ApiError e) {
  if (e.code == 'QUOTA_EXCEEDED') return null;
  if (e.code == 'TOO_LARGE' || e.code == 'UNSUPPORTED_TYPE' || e.code == 'UNSUPPORTED_CONTENT' || e.code == 'CONTENT_MISMATCH' || e.code == 'VIRUS_FOUND' || e.code == 'EMPTY_BODY') {
    return e.code;
  }
  final s = e.status;
  if (s == 415 || s == 422) return e.code;
  return null;
}

/// One pass over the library: hash what is new, ask the server what it
/// already has, claim the partner's copies and upload the rest. Safe to stop
/// at any point; the next run picks up where this one left off.
class BackupEngine {
  BackupEngine({
    required this.source,
    required this.server,
    required this.index,
    Future<String> Function(String path)? hasher,
    this.batchSize = 25,
    int Function()? tzOffsetMin,
  }) : _hash = hasher ?? sha1OfFile,
       _tz = tzOffsetMin ?? (() => DateTime.now().timeZoneOffset.inMinutes);

  final BackupSource source;
  final BackupServer server;
  final BackupIndex index;
  final int batchSize;
  final Future<String> Function(String path) _hash;
  final int Function() _tz;

  /// [canContinue] is asked before every file; throwing [BackupStopped] from it
  /// (no Wi-Fi, switched off) ends the run cleanly.
  Future<BackupProgress> run({
    required void Function(BackupProgress p) onProgress,
    void Function()? canContinue,
    bool Function()? cancelled,
    void Function(int uploaded)? onUploaded,
  }) async {
    var p = const BackupProgress(phase: BackupPhase.scanning);
    void emit(BackupProgress next) {
      p = next;
      onProgress(p);
    }

    emit(p);
    await index.load();
    final items = await source.list();
    bool settled(BackupItem i) {
      final e = index[i.key];
      return e != null && e.m == i.modifiedSec && e.settled;
    }

    final pending = items.where((i) => !settled(i)).toList();
    var skipped = items.where((i) => index[i.key]?.s?.startsWith('skip:') ?? false).length;
    var remaining = pending.length;
    emit(p.copyWith(total: items.length, remaining: remaining, skipped: skipped, phase: pending.isEmpty ? BackupPhase.done : BackupPhase.scanning));
    var uploaded = 0;
    // Files that could not be read this time (iCloud offline, say). Not
    // settled, so the next run tries them again.
    var unreadable = 0;

    void settle(BackupItem i, String state) {
      final e = index[i.key] ?? IndexEntry(m: i.modifiedSec);
      e
        ..m = i.modifiedSec
        ..s = state
        ..u = null;
      index.put(i.key, e);
      remaining--;
      if (state.startsWith('skip:')) skipped++;
    }

    void check() {
      canContinue?.call();
      if (cancelled?.call() ?? false) throw const BackupStopped(BackupPhase.off, 'Backup is off');
    }

    try {
      for (var start = 0; start < pending.length; start += batchSize) {
        final batch = pending.sublist(start, (start + batchSize).clamp(0, pending.length));
        final sums = <BackupItem, String>{};
        final opened = <BackupItem, BackupFile>{};

        // 1. Checksums, from the index when the photo has not changed.
        for (final item in batch) {
          check();
          final e = index[item.key];
          if (e != null && e.m == item.modifiedSec && e.h != null) {
            sums[item] = e.h!;
            continue;
          }
          final f = await source.open(item);
          if (f == null) {
            unreadable++;
            continue;
          }
          emit(p.copyWith(phase: BackupPhase.scanning, current: f.filename, currentSize: 0, currentSent: 0));
          final h = await _hash(f.path);
          index.put(item.key, IndexEntry(m: item.modifiedSec, h: h, u: e?.m == item.modifiedSec ? e?.u : null));
          sums[item] = h;
          opened[item] = f;
        }
        if (sums.isEmpty) continue;

        // 2. What the server already has.
        final unique = sums.values.toSet().toList();
        final have = await server.exists(unique);
        final claimed = have.partner.isEmpty ? const <String>{} : await server.claim(have.partner.toList());
        final onServer = {...have.mine, ...claimed};
        for (final item in batch) {
          final h = sums[item];
          if (h != null && onServer.contains(h)) settle(item, 'done');
        }
        emit(p.copyWith(remaining: remaining, skipped: skipped));

        // 3. Upload the rest, newest first.
        for (final item in batch) {
          final h = sums[item];
          if (h == null || onServer.contains(h)) continue;
          check();
          final f = opened[item] ?? await source.open(item);
          if (f == null) {
            unreadable++;
            continue;
          }
          emit(p.copyWith(phase: BackupPhase.uploading, current: f.filename, currentSize: f.size, currentSent: 0, clearMessage: true));
          var lastEmit = DateTime.fromMillisecondsSinceEpoch(0);
          try {
            await server.upload(
              f,
              modifiedMs: item.createdMs,
              tzOffsetMin: _tz(),
              resumeId: index[item.key]?.u,
              onSession: (id) {
                index[item.key]?.u = id;
                index.touch();
              },
              cancelled: cancelled,
              onBytes: (sent) {
                final now = DateTime.now();
                if (now.difference(lastEmit).inMilliseconds < 120 && sent < f.size) return;
                lastEmit = now;
                emit(p.copyWith(currentSent: sent));
              },
            );
            settle(item, 'done');
            onServer.add(h);
            uploaded++;
            onUploaded?.call(uploaded);
          } on ApiError catch (e) {
            final why = permanentRejection(e);
            if (why == null) rethrow;
            settle(item, 'skip:$why');
          }
          emit(p.copyWith(remaining: remaining, uploaded: uploaded, skipped: skipped, clearCurrent: true));
        }
        await index.save();
        await source.release();
      }
    } on BackupStopped catch (s) {
      await _wrapUp();
      emit(p.copyWith(phase: s.phase, message: s.message, remaining: remaining, uploaded: uploaded, skipped: skipped, clearCurrent: true));
      return p;
    } on Object catch (e) {
      await _wrapUp();
      final err = ApiError.from(e);
      emit(p.copyWith(phase: BackupPhase.error, message: err.message, remaining: remaining, uploaded: uploaded, skipped: skipped, clearCurrent: true));
      return p;
    }
    await _wrapUp();
    emit(
      p.copyWith(
        phase: remaining == 0 ? BackupPhase.done : BackupPhase.error,
        message: remaining == 0 ? null : (unreadable > 0 ? '$unreadable ${unreadable == 1 ? 'item' : 'items'} could not be read right now. Trying again later.' : null),
        clearMessage: remaining == 0,
        remaining: remaining,
        uploaded: uploaded,
        skipped: skipped,
        lastDone: remaining == 0 ? DateTime.now() : null,
        clearCurrent: true,
      ),
    );
    return p;
  }

  Future<void> _wrapUp() async {
    try {
      await index.save();
    } on Object {
      // Losing the index only means some photos are re-checked next time.
    }
    try {
      await source.release();
    } on Object {
      // Temporary copies are cleaned up by the OS eventually.
    }
  }
}
