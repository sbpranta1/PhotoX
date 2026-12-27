import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../api/api_error.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/auth_scaffold.dart';

/// Shows which server you are signing in to. Builds made for one server
/// (`PHOTOX_SERVER`) hide it unless the user switched to another server;
/// the switch itself stays one long-press on the logo away.
class ServerChip extends ConsumerWidget {
  const ServerChip({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = ref.watch(authProvider).value;
    final builtIn = ref.watch(builtInServerProvider);
    if (builtIn != null && !(s?.custom ?? false)) return const SizedBox.shrink();
    final scheme = Theme.of(context).colorScheme;
    final t = Theme.of(context).textTheme;
    final host = s?.serverUrl == null ? '' : Uri.parse(s!.serverUrl!).host;
    return Padding(
      padding: const EdgeInsets.only(bottom: Px.s5),
      child: Material(
        color: scheme.surfaceContainerHigh.withValues(alpha: 0.7),
        borderRadius: BorderRadius.circular(Px.rMd),
        child: InkWell(
          borderRadius: BorderRadius.circular(Px.rMd),
          onTap: () => showServerSheet(context),
          child: Padding(
            padding: const EdgeInsets.fromLTRB(Px.s3, Px.s3, Px.s2, Px.s3),
            child: Row(
              children: [
                Container(
                  width: 36,
                  height: 36,
                  decoration: BoxDecoration(color: scheme.primary.withValues(alpha: 0.16), borderRadius: BorderRadius.circular(Px.rSm)),
                  child: Icon(Icons.dns_rounded, size: 20, color: scheme.primary),
                ),
                const SizedBox(width: Px.s3),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(s?.info?.name ?? 'PhotoX', style: t.titleSmall, maxLines: 1, overflow: TextOverflow.ellipsis),
                      Text(
                        host,
                        style: t.bodySmall?.copyWith(color: scheme.onSurfaceVariant),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                      ),
                    ],
                  ),
                ),
                Text('Change', style: t.labelLarge?.copyWith(color: scheme.primary)),
                const SizedBox(width: Px.s2),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// Server address editor: point the app at another server, or go back to
/// the one this build was made for.
Future<void> showServerSheet(BuildContext context) {
  HapticFeedback.selectionClick();
  return showModalBottomSheet<void>(
    context: context,
    useRootNavigator: true,
    useSafeArea: true,
    isScrollControlled: true,
    builder: (context) => const _ServerSheet(),
  );
}

class _ServerSheet extends ConsumerStatefulWidget {
  const _ServerSheet();

  @override
  ConsumerState<_ServerSheet> createState() => _ServerSheetState();
}

class _ServerSheetState extends ConsumerState<_ServerSheet> {
  late final _url = TextEditingController(text: ref.read(authProvider).value?.serverUrl ?? '');
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _url.dispose();
    super.dispose();
  }

  Future<void> _do(Future<void> Function() f) async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await f();
      if (mounted) Navigator.pop(context);
    } catch (e) {
      HapticFeedback.heavyImpact();
      if (mounted) setState(() => _error = ApiError.from(e).message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final auth = ref.read(authProvider.notifier);
    final s = ref.watch(authProvider).value;
    final builtIn = ref.watch(builtInServerProvider);
    final t = Theme.of(context).textTheme;
    final scheme = Theme.of(context).colorScheme;
    final signedIn = s?.signedIn ?? false;
    return Padding(
      padding: EdgeInsets.fromLTRB(Px.s6, 0, Px.s6, Px.s6 + MediaQuery.viewInsetsOf(context).bottom),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text('Server', style: t.titleLarge),
          const SizedBox(height: Px.s2),
          Text(
            signedIn
                ? 'Switching to another server signs you out here. Nothing is deleted.'
                : builtIn == null
                ? 'The address you use to open PhotoX in a browser.'
                : 'This app is set up for ${Uri.parse(builtIn).host}. Use another server only if you run more than one.',
            style: t.bodyMedium?.copyWith(color: scheme.onSurfaceVariant, height: 1.4),
          ),
          const SizedBox(height: Px.s4),
          ErrorBanner(_error),
          TextField(
            controller: _url,
            keyboardType: TextInputType.url,
            textInputAction: TextInputAction.go,
            autocorrect: false,
            enableSuggestions: false,
            onSubmitted: (_) => _do(() async => auth.connect(_url.text)),
            decoration: const InputDecoration(labelText: 'Server address', hintText: 'photos.example.com', prefixIcon: Icon(Icons.dns_rounded)),
          ),
          const SizedBox(height: Px.s4),
          BusyButton(label: 'Connect', icon: Icons.arrow_forward_rounded, busy: _busy, onPressed: () => _do(() async => auth.connect(_url.text))),
          if (builtIn != null && (s?.custom ?? false)) ...[
            const SizedBox(height: Px.s2),
            TextButton.icon(
              icon: const Icon(Icons.restart_alt_rounded),
              label: Text('Use ${Uri.parse(builtIn).host}'),
              onPressed: _busy ? null : () => _do(auth.useBuiltInServer),
            ),
          ],
        ],
      ),
    );
  }
}
