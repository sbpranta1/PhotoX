import 'dart:io' show Platform;

import 'package:flutter/foundation.dart' show kIsWeb;
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/format.dart';
import '../../core/theme.dart';
import 'backup_controller.dart';
import 'backup_engine.dart';
import 'backup_widgets.dart';
import 'device_source.dart';

/// Backup: a big status card on top, the few settings that matter below.
class BackupScreen extends ConsumerWidget {
  const BackupScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = ref.watch(backupProvider);
    final c = ref.read(backupProvider.notifier);
    final t = Theme.of(context).textTheme;
    final scheme = Theme.of(context).colorScheme;
    final set = s.settings;
    final ios = !kIsWeb && Platform.isIOS;
    return Scaffold(
      body: CustomScrollView(
        slivers: [
          const SliverAppBar.large(title: Text('Backup')),
          SliverPadding(
            padding: const EdgeInsets.symmetric(horizontal: Px.s4),
            sliver: SliverList.list(
              children: [
                _StatusCard(state: s),
                const SizedBox(height: Px.s6),
                _Group(
                  children: [
                    SwitchListTile(
                      secondary: const Icon(Icons.backup_rounded),
                      title: const Text('Back up this phone'),
                      subtitle: Text(ios ? 'Photos, videos and Live Photos, in original quality' : 'Photos and videos, in original quality'),
                      value: set.enabled,
                      onChanged: (v) async {
                        HapticFeedback.selectionClick();
                        final ok = await c.setEnabled(v);
                        if (!ok && context.mounted) _permissionHelp(context, ref);
                      },
                    ),
                    SwitchListTile(
                      secondary: const Icon(Icons.wifi_rounded),
                      title: const Text('Only on Wi-Fi'),
                      subtitle: const Text('Save mobile data. Backup waits for Wi-Fi.'),
                      value: set.wifiOnly,
                      onChanged: (v) => c.setWifiOnly(v),
                    ),
                    SwitchListTile(
                      secondary: const Icon(Icons.videocam_outlined),
                      title: const Text('Include videos'),
                      value: set.videos,
                      onChanged: (v) => c.setVideos(v),
                    ),
                  ],
                ),
                const SizedBox(height: Px.s4),
                _Group(
                  children: [
                    ListTile(
                      leading: const Icon(Icons.folder_outlined),
                      title: Text(ios ? 'Albums' : 'Folders'),
                      subtitle: Text(set.albums.isEmpty ? 'Everything on this phone' : '${set.albums.length} selected'),
                      trailing: const Icon(Icons.chevron_right_rounded),
                      onTap: () => _pickAlbums(context, ref),
                    ),
                    ListTile(
                      leading: const Icon(Icons.event_outlined),
                      title: const Text('What to back up'),
                      subtitle: Text(set.sinceMs == 0 ? 'The whole library' : 'Photos from ${shortDate(DateTime.fromMillisecondsSinceEpoch(set.sinceMs))} on'),
                      trailing: const Icon(Icons.chevron_right_rounded),
                      onTap: () => _pickSince(context, ref),
                    ),
                  ],
                ),
                Padding(
                  padding: const EdgeInsets.fromLTRB(Px.s4, Px.s5, Px.s4, Px.s2),
                  child: Text(
                    'Backup runs while PhotoX is open and picks up where it left off, so keep the app open for the first big backup. '
                    'Photos already on your server are recognised and never sent twice.'
                    '${ios ? ' Photos kept in iCloud are downloaded to back them up.' : ''}',
                    style: t.bodySmall?.copyWith(color: scheme.onSurfaceVariant, height: 1.45),
                  ),
                ),
                SizedBox(height: MediaQuery.paddingOf(context).bottom + Px.s8),
              ],
            ),
          ),
        ],
      ),
    );
  }

  static void _permissionHelp(BuildContext context, WidgetRef ref) {
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: const Text('PhotoX needs access to your photos to back them up.'),
        action: SnackBarAction(label: 'Settings', onPressed: () => ref.read(backupProvider.notifier).openSettings()),
      ),
    );
  }

  static Future<void> _pickSince(BuildContext context, WidgetRef ref) async {
    final c = ref.read(backupProvider.notifier);
    final current = ref.read(backupProvider).settings.sinceMs;
    final pick = await showModalBottomSheet<int>(
      context: context,
      useRootNavigator: true,
      builder: (context) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            ListTile(
              leading: Icon(current == 0 ? Icons.radio_button_checked_rounded : Icons.radio_button_off_rounded),
              title: const Text('The whole library'),
              subtitle: const Text('Every photo and video on this phone'),
              onTap: () => Navigator.pop(context, 0),
            ),
            ListTile(
              leading: Icon(current != 0 ? Icons.radio_button_checked_rounded : Icons.radio_button_off_rounded),
              title: const Text('Only new photos'),
              subtitle: const Text('From today on. Good when the rest is already imported.'),
              onTap: () {
                final now = DateTime.now();
                Navigator.pop(context, DateTime(now.year, now.month, now.day).millisecondsSinceEpoch);
              },
            ),
            const SizedBox(height: Px.s2),
          ],
        ),
      ),
    );
    if (pick != null && pick != current) await c.setSince(pick);
  }

  static Future<void> _pickAlbums(BuildContext context, WidgetRef ref) async {
    final picked = await showModalBottomSheet<Set<String>>(
      context: context,
      useRootNavigator: true,
      isScrollControlled: true,
      builder: (context) => _AlbumSheet(initial: ref.read(backupProvider).settings.albums),
    );
    if (picked != null) await ref.read(backupProvider.notifier).setAlbums(picked);
  }
}

class _StatusCard extends ConsumerWidget {
  const _StatusCard({required this.state});
  final BackupState state;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final t = Theme.of(context).textTheme;
    final scheme = Theme.of(context).colorScheme;
    final p = state.progress;
    final d = describeBackup(state);
    final c = ref.read(backupProvider.notifier);
    final warn = p.phase == BackupPhase.error || p.phase == BackupPhase.needsPermission;
    final ring = p.phase == BackupPhase.off ? 0.0 : p.fraction;
    Widget? action;
    switch (p.phase) {
      case BackupPhase.off:
        action = FilledButton.icon(
          onPressed: () async {
            final ok = await c.setEnabled(true);
            if (!ok && context.mounted) BackupScreen._permissionHelp(context, ref);
          },
          icon: const Icon(Icons.backup_rounded),
          label: const Text('Turn on backup'),
        );
      case BackupPhase.needsPermission:
        action = FilledButton.tonalIcon(onPressed: c.openSettings, icon: const Icon(Icons.settings_outlined), label: const Text('Open settings'));
      case BackupPhase.error:
      case BackupPhase.done:
        action = FilledButton.tonalIcon(onPressed: c.backUpNow, icon: const Icon(Icons.sync_rounded), label: const Text('Back up now'));
      case BackupPhase.waitingForWifi:
      case BackupPhase.scanning:
      case BackupPhase.uploading:
        action = null;
    }
    return DecoratedBox(
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(Px.rXl),
        gradient: LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: [
            Color.alphaBlend(Px.brand.withValues(alpha: 0.16), scheme.surfaceContainerHigh),
            Color.alphaBlend(Px.accent.withValues(alpha: 0.14), scheme.surfaceContainer),
          ],
        ),
      ),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(Px.s6, Px.s8, Px.s6, Px.s6),
        child: Column(
          children: [
            SizedBox.square(
              dimension: 132,
              child: TweenAnimationBuilder<double>(
                tween: Tween(end: ring),
                duration: Px.slow,
                curve: Px.emphasized,
                builder: (context, v, child) => CustomPaint(
                  painter: ProgressRingPainter(value: v, track: scheme.outlineVariant.withValues(alpha: 0.35), colors: const [Px.brand, Px.accent, Px.brand], stroke: 8),
                  child: child,
                ),
                child: Center(
                  child: AnimatedSwitcher(
                    duration: Px.medium,
                    child: p.busy && p.total > 0
                        ? Text(
                            '${(p.fraction * 100).floor()}%',
                            key: const ValueKey('pct'),
                            style: t.headlineMedium?.copyWith(fontWeight: FontWeight.w700, letterSpacing: -1, fontFeatures: const [FontFeature.tabularFigures()]),
                          )
                        : Icon(d.icon, key: ValueKey(d.icon), size: 48, color: warn ? scheme.error : scheme.primary),
                  ),
                ),
              ),
            ),
            const SizedBox(height: Px.s5),
            Text(d.title, style: t.headlineSmall?.copyWith(fontWeight: FontWeight.w700, letterSpacing: -0.5), textAlign: TextAlign.center),
            const SizedBox(height: Px.s1),
            Text(d.detail, style: t.bodyMedium?.copyWith(color: scheme.onSurfaceVariant), textAlign: TextAlign.center),
            if (p.current != null && p.phase == BackupPhase.uploading) ...[
              const SizedBox(height: Px.s5),
              Row(
                children: [
                  Expanded(
                    child: Text(p.current!, maxLines: 1, overflow: TextOverflow.ellipsis, style: t.labelMedium?.copyWith(color: scheme.onSurfaceVariant)),
                  ),
                  if (p.currentSize > 0) Text(bytes(p.currentSize.toDouble()), style: t.labelMedium?.copyWith(color: scheme.onSurfaceVariant)),
                ],
              ),
              const SizedBox(height: Px.s2),
              ClipRRect(
                borderRadius: BorderRadius.circular(99),
                child: LinearProgressIndicator(value: p.currentFraction, minHeight: 6, backgroundColor: scheme.outlineVariant.withValues(alpha: 0.3)),
              ),
            ],
            if (p.uploaded > 0 || p.skipped > 0) ...[
              const SizedBox(height: Px.s4),
              Wrap(
                spacing: Px.s2,
                runSpacing: Px.s2,
                alignment: WrapAlignment.center,
                children: [
                  if (p.uploaded > 0) _Pill(icon: Icons.north_rounded, label: '${formatCount(p.uploaded)} sent'),
                  if (p.skipped > 0) _Pill(icon: Icons.block_rounded, label: '${formatCount(p.skipped)} not supported'),
                ],
              ),
            ],
            if (action != null) ...[const SizedBox(height: Px.s6), SizedBox(width: double.infinity, child: action)],
          ],
        ),
      ),
    );
  }
}

class _Pill extends StatelessWidget {
  const _Pill({required this.icon, required this.label});
  final IconData icon;
  final String label;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return DecoratedBox(
      decoration: ShapeDecoration(shape: const StadiumBorder(), color: scheme.surface.withValues(alpha: 0.5)),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: Px.s3, vertical: 6),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(icon, size: 14, color: scheme.onSurfaceVariant),
            const SizedBox(width: 6),
            Text(label, style: Theme.of(context).textTheme.labelMedium),
          ],
        ),
      ),
    );
  }
}

/// Settings rows on one rounded surface, iOS-settings style.
class _Group extends StatelessWidget {
  const _Group({required this.children});
  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Material(
      color: scheme.surfaceContainer,
      borderRadius: BorderRadius.circular(Px.rLg),
      clipBehavior: Clip.antiAlias,
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: Px.s1),
        child: Column(children: children),
      ),
    );
  }
}

class _AlbumSheet extends StatefulWidget {
  const _AlbumSheet({required this.initial});
  final Set<String> initial;

  @override
  State<_AlbumSheet> createState() => _AlbumSheetState();
}

class _AlbumSheetState extends State<_AlbumSheet> {
  late final Set<String> _sel = {...widget.initial};
  late final Future<List<DeviceAlbum>> _albums = deviceAlbums();

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    return SafeArea(
      child: SizedBox(
        height: MediaQuery.sizeOf(context).height * 0.7,
        child: Column(
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(Px.s5, 0, Px.s3, Px.s2),
              child: Row(
                children: [
                  Expanded(child: Text('Back up from', style: t.titleLarge)),
                  FilledButton(onPressed: () => Navigator.pop(context, _sel), child: const Text('Done')),
                ],
              ),
            ),
            Expanded(
              child: FutureBuilder<List<DeviceAlbum>>(
                future: _albums,
                builder: (context, snap) {
                  if (snap.hasError) return Center(child: Text('Could not read the albums on this phone', style: t.bodyMedium));
                  final list = snap.data;
                  if (list == null) return const Center(child: CircularProgressIndicator());
                  return ListView(
                    children: [
                      for (final a in list)
                        a.isAll
                            ? RadioListTileLike(
                                selected: _sel.isEmpty,
                                title: 'Everything on this phone',
                                subtitle: '${formatCount(a.count)} items',
                                onTap: () => setState(_sel.clear),
                              )
                            : CheckboxListTile(
                                value: _sel.contains(a.id),
                                title: Text(a.name),
                                subtitle: Text('${formatCount(a.count)} items'),
                                onChanged: (v) => setState(() => v == true ? _sel.add(a.id) : _sel.remove(a.id)),
                              ),
                    ],
                  );
                },
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// A single-choice row without the RadioGroup plumbing.
class RadioListTileLike extends StatelessWidget {
  const RadioListTileLike({super.key, required this.selected, required this.title, this.subtitle, required this.onTap});
  final bool selected;
  final String title;
  final String? subtitle;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return ListTile(
      title: Text(title),
      subtitle: subtitle == null ? null : Text(subtitle!),
      trailing: Icon(selected ? Icons.check_circle_rounded : Icons.circle_outlined, color: selected ? scheme.primary : scheme.outline),
      onTap: onTap,
    );
  }
}
