import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../api/models.g.dart';
import '../../core/format.dart';
import '../../core/session.dart';
import '../../core/theme.dart';

/// Imports are started in the browser (they need 50 GB Takeout parts on a real
/// disk), so the app only reports how the one already running is getting on.
final runningImportProvider = StreamProvider.autoDispose<ImportStatus?>((ref) async* {
  final api = ref.watch(apiProvider);
  ImportStatus? pick(List<ImportStatus> l) {
    for (final i in l) {
      if (i.status == 'indexing' || i.status == 'importing') return i;
    }
    return null;
  }

  while (true) {
    final current = pick(await api.getImports());
    yield current;
    // Idle polling is cheap but pointless, so it slows right down when nothing is running.
    await Future<void>.delayed(Duration(seconds: current == null ? 30 : 3));
  }
});

/// A thin progress card for an import running on the server. Renders nothing
/// when there is none, so it can sit unconditionally in a list.
class ImportCard extends ConsumerWidget {
  const ImportCard({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final status = ref.watch(runningImportProvider).value;
    if (status == null) return const SizedBox.shrink();
    final scheme = Theme.of(context).colorScheme;
    final t = Theme.of(context).textTheme;
    final fraction = status.bytesTotal > 0 ? (status.bytesDone / status.bytesTotal).clamp(0.0, 1.0) : 0.0;
    final percent = (fraction * 100).round();
    final subtitle =
        '${status.imported} imported'
        '${status.duplicates > 0 ? '  ·  ${status.duplicates} already here' : ''}'
        '  ·  ${bytes(status.bytesDone.toDouble())} of ${bytes(status.bytesTotal.toDouble())}';
    return Padding(
      padding: const EdgeInsets.fromLTRB(Px.s4, Px.s2, Px.s4, Px.s2),
      child: Material(
        color: scheme.secondaryContainer,
        borderRadius: BorderRadius.circular(Px.s4),
        child: InkWell(
          borderRadius: BorderRadius.circular(Px.s4),
          onTap: () => _openInBrowser(ref, status.id),
          child: Padding(
            padding: const EdgeInsets.all(Px.s4),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Icon(Icons.drive_folder_upload_rounded, color: scheme.onSecondaryContainer),
                    const SizedBox(width: Px.s3),
                    Expanded(
                      child: Text(
                        'Import running  ·  $percent%',
                        style: t.titleSmall?.copyWith(color: scheme.onSecondaryContainer, fontWeight: FontWeight.w700),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: Px.s3),
                ClipRRect(
                  borderRadius: BorderRadius.circular(Px.s1),
                  child: LinearProgressIndicator(value: fraction, minHeight: 6, backgroundColor: scheme.onSecondaryContainer.withValues(alpha: 0.18)),
                ),
                const SizedBox(height: Px.s2),
                Text(status.phase ?? 'Working', style: t.bodySmall?.copyWith(color: scheme.onSecondaryContainer)),
                if (status.currentFile != null)
                  Text(
                    status.currentFile!,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: t.bodySmall?.copyWith(color: scheme.onSecondaryContainer.withValues(alpha: 0.75)),
                  ),
                const SizedBox(height: Px.s1),
                Text(subtitle, style: t.bodySmall?.copyWith(color: scheme.onSecondaryContainer.withValues(alpha: 0.75))),
              ],
            ),
          ),
        ),
      ),
    );
  }

  Future<void> _openInBrowser(WidgetRef ref, String id) async {
    final server = ref.read(authProvider).value?.serverUrl;
    if (server == null) return;
    await launchUrl(Uri.parse('$server/import/$id'), mode: LaunchMode.externalApplication);
  }
}
