import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../api/api_error.dart';
import '../../api/models.g.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../albums/album_widgets.dart';
import '../albums/albums_controller.dart';
import '../sharing/share_link_sheet.dart';
import '../timeline/timeline_parts.dart';
import 'collections.dart';

final sharedLinksProvider = FutureProvider.autoDispose<List<SharedLink>>((ref) => ref.watch(apiProvider).getSharedLinks());

String linkTitle(SharedLink l) {
  final t = l.albumTitle ?? l.title;
  if (t != null && t.isNotEmpty) return t;
  return itemCount(l.assetCount);
}

String linkStatus(BuildContext context, SharedLink l) {
  final views = l.viewCount.toInt();
  final parts = <String>['$views ${views == 1 ? 'view' : 'views'}'];
  if (l.expired) {
    parts.add('Expired');
  } else if (l.expiresAt != null) {
    parts.add('Expires ${MaterialLocalizations.of(context).formatShortDate(DateTime.parse(l.expiresAt!).toLocal())}');
  }
  if (l.hasPassword) parts.add('Password');
  if (!l.allowDownload) parts.add('View only');
  return parts.join('  ·  ');
}

class SharedLinksScreen extends ConsumerWidget {
  const SharedLinksScreen({super.key});

  Future<void> _delete(BuildContext context, WidgetRef ref, SharedLink l) async {
    final ok = await confirm(
      context,
      icon: Icons.link_off_rounded,
      title: 'Delete this link?',
      message: 'Anyone who has it will no longer be able to open it. The photos are not affected.',
      action: 'Delete',
    );
    if (!ok || !context.mounted) return;
    final messenger = ScaffoldMessenger.of(context);
    try {
      await ref.read(apiProvider).deleteSharedLinksById(l.id);
      ref.invalidate(sharedLinksProvider);
      if (l.albumId != null) ref.read(albumsProvider.notifier).reload(l.albumId!).ignore();
      messenger.showSnackBar(const SnackBar(content: Text('Link deleted')));
    } catch (e) {
      messenger.showSnackBar(SnackBar(content: Text(ApiError.from(e).message)));
    }
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final async = ref.watch(sharedLinksProvider);
    final dpr = MediaQuery.devicePixelRatioOf(context);
    final messenger = ScaffoldMessenger.of(context);
    final links = async.value;
    final Widget body;
    if (links != null) {
      body = links.isEmpty
          ? const SliverFillRemaining(
              hasScrollBody: false,
              child: EmptyState(
                icon: Icons.link_rounded,
                title: 'No shared links',
                message: 'Select photos and pick Share link, or create one from an album menu.',
              ),
            )
          : SliverList.builder(
              itemCount: links.length,
              itemBuilder: (context, i) {
                final l = links[i];
                final url = sharedLinkUrl(ref, l);
                return ListTile(
                  key: ValueKey(l.id),
                  contentPadding: const EdgeInsets.only(left: Px.s4, right: Px.s1),
                  leading: SizedBox.square(
                    dimension: 52,
                    child: AlbumCover(
                      coverAssetId: l.coverAssetId,
                      radius: Px.rSm,
                      icon: l.type == 'album' ? Icons.photo_album_outlined : Icons.photo_outlined,
                      decodeWidth: (52 * dpr).round(),
                    ),
                  ),
                  title: Text(linkTitle(l), maxLines: 1, overflow: TextOverflow.ellipsis),
                  subtitle: Text(linkStatus(context, l), maxLines: 1, overflow: TextOverflow.ellipsis),
                  enabled: !l.expired,
                  onTap: () async {
                    if (await shareUrl(context, url, subject: linkTitle(l))) messenger.showSnackBar(const SnackBar(content: Text('Link copied')));
                  },
                  trailing: PopupMenuButton<String>(
                    tooltip: 'Link options',
                    onSelected: (v) async {
                      switch (v) {
                        case 'copy':
                          await Clipboard.setData(ClipboardData(text: url));
                          messenger.showSnackBar(const SnackBar(content: Text('Link copied')));
                        case 'delete':
                          if (context.mounted) await _delete(context, ref, l);
                      }
                    },
                    itemBuilder: (_) => const [
                      PopupMenuItem(value: 'copy', child: Text('Copy link')),
                      PopupMenuItem(value: 'delete', child: Text('Delete link')),
                    ],
                  ),
                );
              },
            );
    } else if (async.hasError) {
      body = SliverFillRemaining(
        hasScrollBody: false,
        child: EmptyState(
          icon: Icons.cloud_off_rounded,
          title: "Couldn't load links",
          message: ApiError.from(async.error!).message,
          action: FilledButton.tonalIcon(
            onPressed: () => ref.invalidate(sharedLinksProvider),
            icon: const Icon(Icons.refresh_rounded),
            label: const Text('Try again'),
          ),
        ),
      );
    } else {
      body = const SliverFillRemaining(hasScrollBody: false, child: Center(child: CircularProgressIndicator()));
    }
    return RefreshIndicator(
      edgeOffset: MediaQuery.paddingOf(context).top + 64,
      onRefresh: () => ref.refresh(sharedLinksProvider.future).then((_) {}, onError: (_) {}),
      child: CustomScrollView(
        physics: const AlwaysScrollableScrollPhysics(),
        slivers: [
          SliverAppBar.medium(leading: backButton(context), title: const Text('Shared links')),
          body,
          SliverPadding(padding: EdgeInsets.only(bottom: MediaQuery.paddingOf(context).bottom + Px.s4)),
        ],
      ),
    );
  }
}
