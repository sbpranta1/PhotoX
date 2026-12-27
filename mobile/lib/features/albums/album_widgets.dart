import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../api/models.g.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/px_image.dart';
import 'albums_controller.dart';

/// Square album cover: the cover photo, or a soft icon tile when empty.
class AlbumCover extends ConsumerWidget {
  const AlbumCover({super.key, required this.coverAssetId, this.radius = Px.rMd, this.icon = Icons.photo_album_outlined, this.decodeWidth});
  final String? coverAssetId;
  final double radius;
  final IconData icon;

  /// Physical pixels to decode at (keeps small covers cheap).
  final int? decodeWidth;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final scheme = Theme.of(context).colorScheme;
    final id = coverAssetId;
    Widget child;
    if (id == null) {
      child = ColoredBox(
        color: scheme.surfaceContainerHigh,
        child: Center(child: Icon(icon, size: 36, color: scheme.onSurfaceVariant.withValues(alpha: 0.7))),
      );
    } else {
      ImageProvider img = NetworkImage(assetImageUrl(ref, id), headers: ref.watch(authHeadersProvider));
      if (decodeWidth != null) img = ResizeImage(img, width: decodeWidth, policy: ResizeImagePolicy.fit);
      child = PxImage(image: img);
    }
    return ClipRRect(borderRadius: BorderRadius.circular(radius), child: child);
  }
}

/// Grid card: cover, title, count and a shared marker.
class AlbumCard extends StatelessWidget {
  const AlbumCard({super.key, required this.album, required this.onTap});
  final Album album;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final scheme = Theme.of(context).colorScheme;
    final shared = isSharedAlbum(album);
    final sub = [itemCount(album.assetCount), if (album.role != 'owner') 'from ${album.ownerName}'].join('  ·  ');
    return Semantics(
      button: true,
      label: '${album.title}, ${itemCount(album.assetCount)}${shared ? ', shared' : ''}',
      excludeSemantics: true,
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(Px.rMd),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            AspectRatio(
              aspectRatio: 1,
              child: Hero(
                tag: 'album:${album.id}',
                child: AlbumCover(coverAssetId: album.coverAssetId, decodeWidth: (MediaQuery.devicePixelRatioOf(context) * 220).round()),
              ),
            ),
            const SizedBox(height: Px.s2),
            Row(
              children: [
                Expanded(
                  child: Text(
                    album.title.isEmpty ? 'Untitled' : album.title,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: t.titleSmall?.copyWith(fontWeight: FontWeight.w600),
                  ),
                ),
                if (shared) ...[const SizedBox(width: Px.s1), Icon(Icons.people_alt_outlined, size: 16, color: scheme.onSurfaceVariant)],
              ],
            ),
            Text(
              sub,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: t.bodySmall?.copyWith(color: scheme.onSurfaceVariant),
            ),
          ],
        ),
      ),
    );
  }
}

/// Asks for a short text (album title). Null when cancelled.
Future<String?> promptText(BuildContext context, {required String title, String initial = '', String action = 'Save', String label = 'Title'}) {
  return showDialog<String>(
    context: context,
    builder: (c) => _PromptDialog(title: title, initial: initial, action: action, label: label),
  );
}

class _PromptDialog extends StatefulWidget {
  const _PromptDialog({required this.title, required this.initial, required this.action, required this.label});
  final String title, initial, action, label;

  @override
  State<_PromptDialog> createState() => _PromptDialogState();
}

class _PromptDialogState extends State<_PromptDialog> {
  late final _c = TextEditingController(text: widget.initial)..selection = TextSelection(baseOffset: 0, extentOffset: widget.initial.length);

  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  void _ok() {
    final v = _c.text.trim();
    if (v.isNotEmpty) Navigator.pop(context, v);
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: Text(widget.title),
      content: TextField(
        controller: _c,
        autofocus: true,
        maxLength: 200,
        textCapitalization: TextCapitalization.sentences,
        decoration: InputDecoration(labelText: widget.label, counterText: ''),
        onChanged: (_) => setState(() {}),
        onSubmitted: (_) => _ok(),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
        FilledButton(onPressed: _c.text.trim().isEmpty ? null : _ok, child: Text(widget.action)),
      ],
    );
  }
}

/// A yes/no question; true when confirmed.
Future<bool> confirm(BuildContext context, {required String title, required String message, required String action, IconData? icon}) async {
  final ok = await showDialog<bool>(
    context: context,
    builder: (c) => AlertDialog(
      icon: icon == null ? null : Icon(icon),
      title: Text(title),
      content: Text(message),
      actions: [
        TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('Cancel')),
        FilledButton(onPressed: () => Navigator.pop(c, true), child: Text(action)),
      ],
    ),
  );
  return ok ?? false;
}
