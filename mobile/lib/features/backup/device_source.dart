import 'package:photo_manager/photo_manager.dart';

import 'backup_engine.dart';

/// Asks for access to the photo library. On Android this includes the photo
/// locations (ACCESS_MEDIA_LOCATION), without which Android strips GPS from
/// every file it hands out.
Future<PermissionState> requestPhotoAccess() => PhotoManager.requestPermissionExtend(
  requestOption: const PermissionRequestOption(androidPermission: AndroidPermission(type: RequestType.common, mediaLocation: true)),
);

bool hasPhotoAccess(PermissionState s) => s == PermissionState.authorized || s == PermissionState.limited;

/// A device folder (Android) or album (iOS) the user can pick for backup.
class DeviceAlbum {
  const DeviceAlbum({required this.id, required this.name, required this.count, required this.isAll});
  final String id;
  final String name;
  final int count;
  final bool isAll;
}

Future<List<DeviceAlbum>> deviceAlbums() async {
  final paths = await PhotoManager.getAssetPathList(type: RequestType.common, hasAll: true);
  final out = <DeviceAlbum>[];
  for (final p in paths) {
    final n = await p.assetCountAsync;
    if (n == 0 && !p.isAll) continue;
    out.add(DeviceAlbum(id: p.id, name: p.isAll ? 'All photos' : p.name, count: n, isAll: p.isAll));
  }
  out.sort((a, b) => a.isAll != b.isAll ? (a.isAll ? -1 : 1) : b.count.compareTo(a.count));
  return out;
}

/// [BackupSource] over the phone's photo library (photo_manager).
class DeviceBackupSource implements BackupSource {
  DeviceBackupSource({required this.videos, required this.albums, required this.sinceMs});

  final bool videos;

  /// Album ids to back up; empty means the whole library.
  final Set<String> albums;

  /// Only photos taken from this time on (0 = everything).
  final int sinceMs;

  final Map<String, AssetEntity> _byId = {};

  @override
  Future<List<BackupItem>> list() async {
    final type = videos ? RequestType.common : RequestType.image;
    final paths = await PhotoManager.getAssetPathList(type: type, hasAll: true, onlyAll: albums.isEmpty);
    final chosen = albums.isEmpty ? paths.where((p) => p.isAll) : paths.where((p) => albums.contains(p.id));
    _byId.clear();
    for (final path in chosen) {
      final count = await path.assetCountAsync;
      for (var start = 0; start < count; start += 500) {
        final page = await path.getAssetListRange(start: start, end: start + 500);
        for (final a in page) {
          if (a.type != AssetType.image && a.type != AssetType.video) continue;
          if (sinceMs > 0 && (a.createDateSecond ?? 0) * 1000 < sinceMs) continue;
          _byId[a.id] = a;
        }
      }
    }
    final assets = _byId.values.toList()..sort((a, b) => (b.createDateSecond ?? 0).compareTo(a.createDateSecond ?? 0));
    return [
      for (final a in assets) ...[
        BackupItem(localId: a.id, modifiedSec: a.modifiedDateSecond ?? 0, createdMs: (a.createDateSecond ?? 0) * 1000, isVideo: a.type == AssetType.video),
        // The motion half of an iPhone Live Photo; the server pairs it with the still.
        if (a.isLivePhoto) BackupItem(localId: a.id, part: 1, modifiedSec: a.modifiedDateSecond ?? 0, createdMs: (a.createDateSecond ?? 0) * 1000, isVideo: true),
      ],
    ];
  }

  @override
  Future<BackupFile?> open(BackupItem item) async {
    try {
      final a = _byId[item.localId] ?? await AssetEntity.fromId(item.localId);
      if (a == null) return null;
      final live = item.part == 1;
      final f = await a.loadFile(isOrigin: true, withSubtype: live);
      if (f == null || !await f.exists()) return null;
      final title = live ? await a.titleAsyncWithSubtype : await a.titleAsync;
      return BackupFile(path: f.path, filename: uploadName(title, f.path), size: await f.length());
    } on Object {
      return null;
    }
  }

  @override
  Future<void> release() async {
    // Originals are copied into the plugin's cache (iOS exports and iCloud
    // downloads, Android 10+ copies with location kept), so clear it per batch.
    await PhotoManager.clearFileCache();
  }
}

/// The name to upload under: the phone's title, but with the extension of the
/// file actually handed over (an iOS Live Photo's motion half is a .MOV even
/// when its title says .HEIC).
String uploadName(String? title, String path) {
  final base = path.split(RegExp(r'[/\\]')).last;
  final t = (title ?? '').trim();
  if (t.isEmpty) return base;
  final dot = base.lastIndexOf('.');
  if (dot <= 0) return t;
  final ext = base.substring(dot);
  final tDot = t.lastIndexOf('.');
  final stem = tDot > 0 ? t.substring(0, tDot) : t;
  return tDot > 0 && t.substring(tDot).toLowerCase() == ext.toLowerCase() ? t : '$stem$ext';
}
