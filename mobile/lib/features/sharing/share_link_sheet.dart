import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';
import 'package:share_plus/share_plus.dart';

import '../../api/api_error.dart';
import '../../api/models.g.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../security/app_lock.dart';

/// Public URL of a shared link (the server is its own public origin).
String sharedLinkUrl(WidgetRef ref, SharedLink l) {
  final base = ref.read(authProvider).value?.serverUrl ?? '';
  return '${base.replaceFirst(RegExp(r'/+$'), '')}${l.path}';
}

/// Opens the system share sheet for [url]; copies it when there is none
/// (desktop browsers). Returns true when it was copied instead.
Future<bool> shareUrl(BuildContext context, String url, {String? subject}) async {
  final box = context.findRenderObject() as RenderBox?;
  final origin = box == null || !box.hasSize ? null : box.localToGlobal(Offset.zero) & box.size;
  try {
    // The share sheet backgrounds the app; that must not ask for another unlock.
    final r = await AppLock.suspendWhile(() => SharePlus.instance.share(ShareParams(uri: Uri.parse(url), subject: subject, sharePositionOrigin: origin)));
    if (r.status != ShareResultStatus.unavailable) return false;
  } catch (_) {}
  await Clipboard.setData(ClipboardData(text: url));
  return true;
}

/// Creates a public link to some photos or a whole album, then offers
/// share and copy. Mirrors the web ShareDialog options.
Future<void> showShareLinkSheet(BuildContext context, {List<String>? assetIds, String? albumId, String? title}) => showModalBottomSheet<void>(
  context: context,
  useRootNavigator: true,
  useSafeArea: true,
  isScrollControlled: true,
  showDragHandle: true,
  builder: (_) => ShareLinkSheet(assetIds: assetIds, albumId: albumId, title: title),
);

/// Expiry choices: label and days (null = never).
const linkExpiries = <(String, int?)>[('Never', null), ('1 day', 1), ('7 days', 7), ('30 days', 30)];

class ShareLinkSheet extends ConsumerStatefulWidget {
  const ShareLinkSheet({super.key, this.assetIds, this.albumId, this.title});
  final List<String>? assetIds;
  final String? albumId;
  final String? title;

  @override
  ConsumerState<ShareLinkSheet> createState() => _ShareLinkSheetState();
}

class _ShareLinkSheetState extends ConsumerState<ShareLinkSheet> {
  int? _days;
  bool _download = true;
  bool _usePw = false;
  final _pw = TextEditingController();
  bool _busy = false;
  String? _error;
  SharedLink? _link;

  @override
  void dispose() {
    _pw.dispose();
    super.dispose();
  }

  String get _heading {
    if (widget.albumId != null) return 'Share "${widget.title ?? 'album'}"';
    final n = widget.assetIds?.length ?? 0;
    return 'Share ${n == 1 ? '1 item' : '$n items'}';
  }

  bool get _pwShort => _usePw && _pw.text.length < 4;

  Future<void> _create() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final l = await ref
          .read(apiProvider)
          .postSharedLinks(
            body: CreateSharedLinkRequest(
              albumId: widget.albumId,
              assetIds: widget.albumId == null ? widget.assetIds : null,
              expiresInDays: _days,
              allowDownload: _download,
              password: _usePw ? _pw.text : null,
            ),
          );
      if (mounted) setState(() => _link = l);
    } catch (e) {
      if (mounted) setState(() => _error = ApiError.from(e).message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final scheme = Theme.of(context).colorScheme;
    final enabled = ref.watch(authProvider.select((a) => a.value?.info?.publicLinksEnabled ?? true));
    final pad = MediaQuery.viewInsetsOf(context).bottom;
    return Padding(
      padding: EdgeInsets.fromLTRB(Px.s5, 0, Px.s5, Px.s6 + pad),
      child: AnimatedSize(
        duration: Px.medium,
        curve: Px.emphasized,
        alignment: Alignment.topCenter,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(_heading, style: t.titleLarge?.copyWith(fontWeight: FontWeight.w700)),
            const SizedBox(height: Px.s1),
            Text(
              _link == null ? 'Anyone with the link can view. You can turn it off later in Library > Shared links.' : 'Link ready. Send it any way you like.',
              style: t.bodyMedium?.copyWith(color: scheme.onSurfaceVariant),
            ),
            const SizedBox(height: Px.s4),
            if (!enabled)
              _Notice(icon: Icons.link_off_rounded, text: 'Public links are turned off on this server. An admin can turn them on in Settings.')
            else if (_link != null)
              _Created(link: _link!, subject: widget.title)
            else
              ..._options(context),
          ],
        ),
      ),
    );
  }

  List<Widget> _options(BuildContext context) {
    final t = Theme.of(context).textTheme;
    return [
      Text('Link expires', style: t.labelLarge),
      const SizedBox(height: Px.s2),
      Wrap(
        spacing: Px.s2,
        runSpacing: Px.s2,
        children: [
          for (final (label, days) in linkExpiries)
            ChoiceChip(label: Text(label), selected: _days == days, onSelected: _busy ? null : (_) => setState(() => _days = days)),
        ],
      ),
      const SizedBox(height: Px.s2),
      SwitchListTile(
        contentPadding: EdgeInsets.zero,
        title: const Text('Allow downloads'),
        subtitle: const Text('Viewers can save the original files'),
        value: _download,
        onChanged: _busy ? null : (v) => setState(() => _download = v),
      ),
      SwitchListTile(
        contentPadding: EdgeInsets.zero,
        title: const Text('Require a password'),
        subtitle: const Text('Send it separately, e.g. by text message'),
        value: _usePw,
        onChanged: _busy ? null : (v) => setState(() => _usePw = v),
      ),
      if (_usePw)
        Padding(
          padding: const EdgeInsets.only(bottom: Px.s2),
          child: TextField(
            controller: _pw,
            autofocus: true,
            enabled: !_busy,
            onChanged: (_) => setState(() {}),
            decoration: InputDecoration(labelText: 'Link password', errorText: _pw.text.isNotEmpty && _pwShort ? 'At least 4 characters' : null),
          ),
        ),
      if (_error != null) _Notice(icon: Icons.error_outline_rounded, text: _error!, error: true),
      const SizedBox(height: Px.s3),
      FilledButton.icon(
        onPressed: _busy || _pwShort ? null : _create,
        icon: _busy ? const SizedBox.square(dimension: 18, child: CircularProgressIndicator(strokeWidth: 2)) : const Icon(Icons.link_rounded),
        label: const Text('Create link'),
      ),
    ];
  }
}

class _Created extends ConsumerWidget {
  const _Created({required this.link, this.subject});
  final SharedLink link;
  final String? subject;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final scheme = Theme.of(context).colorScheme;
    final t = Theme.of(context).textTheme;
    final url = sharedLinkUrl(ref, link);
    final messenger = ScaffoldMessenger.of(context);
    void copied() => messenger.showSnackBar(const SnackBar(content: Text('Link copied')));
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Container(
          padding: const EdgeInsets.symmetric(horizontal: Px.s4, vertical: Px.s3),
          decoration: BoxDecoration(color: scheme.surfaceContainerHigh, borderRadius: BorderRadius.circular(Px.rMd)),
          child: Row(
            children: [
              Icon(Icons.link_rounded, color: scheme.primary),
              const SizedBox(width: Px.s3),
              Expanded(child: SelectableText(url, maxLines: 2, style: t.bodyMedium)),
            ],
          ),
        ),
        const SizedBox(height: Px.s2),
        Wrap(
          spacing: Px.s2,
          children: [
            if (link.hasPassword) const Chip(avatar: Icon(Icons.lock_rounded, size: 16), label: Text('Password')),
            Chip(label: Text(link.allowDownload ? 'Downloads on' : 'View only')),
            Chip(
              label: Text(
                link.expiresAt == null
                    ? 'Never expires'
                    : 'Expires ${MaterialLocalizations.of(context).formatShortDate(DateTime.parse(link.expiresAt!).toLocal())}',
              ),
            ),
          ],
        ),
        const SizedBox(height: Px.s3),
        Row(
          children: [
            Expanded(
              child: OutlinedButton.icon(
                onPressed: () async {
                  await Clipboard.setData(ClipboardData(text: url));
                  copied();
                },
                icon: const Icon(Icons.copy_rounded),
                label: const Text('Copy'),
              ),
            ),
            const SizedBox(width: Px.s3),
            Expanded(
              child: Builder(
                builder: (bc) => FilledButton.icon(
                  onPressed: () async {
                    if (await shareUrl(bc, url, subject: subject)) copied();
                  },
                  icon: const Icon(Icons.ios_share_rounded),
                  label: const Text('Share'),
                ),
              ),
            ),
          ],
        ),
      ],
    );
  }
}

class _Notice extends StatelessWidget {
  const _Notice({required this.icon, required this.text, this.error = false});
  final IconData icon;
  final String text;
  final bool error;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final fg = error ? scheme.onErrorContainer : scheme.onSurfaceVariant;
    return Container(
      margin: const EdgeInsets.only(top: Px.s2),
      padding: const EdgeInsets.all(Px.s3),
      decoration: BoxDecoration(color: error ? scheme.errorContainer : scheme.surfaceContainerHigh, borderRadius: BorderRadius.circular(Px.rMd)),
      child: Row(
        children: [
          Icon(icon, color: fg),
          const SizedBox(width: Px.s3),
          Expanded(
            child: Text(text, style: TextStyle(color: fg)),
          ),
        ],
      ),
    );
  }
}
