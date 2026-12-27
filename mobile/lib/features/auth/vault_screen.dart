import 'dart:async';

import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../api/api_error.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/auth_scaffold.dart';
import 'server_chip.dart';

/// Shown while the server's encrypted vault is sealed (after a reboot).
class VaultScreen extends ConsumerStatefulWidget {
  const VaultScreen({super.key});

  @override
  ConsumerState<VaultScreen> createState() => _VaultScreenState();
}

class _VaultScreenState extends ConsumerState<VaultScreen> {
  final _secret = TextEditingController();
  bool _busy = false;
  bool _show = false;
  String? _error;
  int _wait = 0;
  Timer? _timer;

  @override
  void dispose() {
    _secret.dispose();
    _timer?.cancel();
    super.dispose();
  }

  void _cooldown(int seconds) {
    _timer?.cancel();
    setState(() => _wait = seconds);
    if (seconds <= 0) return;
    _timer = Timer.periodic(const Duration(seconds: 1), (t) {
      if (!mounted) return t.cancel();
      setState(() => _wait = (_wait - 1).clamp(0, 1 << 30));
      if (_wait == 0) t.cancel();
    });
  }

  Future<void> _unlock() async {
    if (_busy || _wait > 0 || _secret.text.isEmpty) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final st = await ref.read(authProvider.notifier).unlockVault(_secret.text);
      if (st.state == 'unlocked') {
        HapticFeedback.lightImpact();
      } else if (st.retryAfter > 0) {
        _cooldown(st.retryAfter.ceil());
      }
    } catch (e) {
      HapticFeedback.heavyImpact();
      final err = ApiError.from(e);
      if (err.retryAfter != null) _cooldown(err.retryAfter!.inSeconds);
      if (mounted) setState(() => _error = err.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = ref.watch(authProvider).value;
    final scheme = Theme.of(context).colorScheme;
    final uninitialized = s?.vaultState == 'uninitialized';

    if (uninitialized) {
      return AuthScaffold(
        onLogoLongPress: () => showServerSheet(context),
        icon: _LockBadge(color: scheme.tertiary, icon: Icons.construction_rounded),
        title: 'Finish setup in a browser',
        subtitle: 'This server is new and its encryption passphrase has not been set yet. Open it in a web browser once to choose one, then come back.',
        children: [
          const ServerChip(),
          FilledButton.icon(
            icon: const Icon(Icons.open_in_new_rounded),
            label: const Text('Open in browser'),
            onPressed: s?.serverUrl == null ? null : () => launchUrl(Uri.parse(s!.serverUrl!), mode: LaunchMode.externalApplication),
          ),
          const SizedBox(height: Px.s3),
          OutlinedButton(onPressed: () => ref.read(authProvider.notifier).refresh(), child: const Text('I have done that')),
        ],
      );
    }

    return AuthScaffold(
      onLogoLongPress: () => showServerSheet(context),
      icon: _LockBadge(color: scheme.primary, icon: Icons.lock_rounded),
      title: 'PhotoX is locked',
      subtitle: 'The server restarted and its library is encrypted. Enter the server passphrase (or the recovery key) to unlock it for everyone.',
      children: [
        const ServerChip(),
        ErrorBanner(_error),
        TextField(
          controller: _secret,
          autofocus: true,
          obscureText: !_show,
          autocorrect: false,
          enableSuggestions: false,
          textInputAction: TextInputAction.done,
          onSubmitted: (_) => _unlock(),
          decoration: InputDecoration(
            labelText: 'Passphrase or recovery key',
            prefixIcon: const Icon(Icons.vpn_key_rounded),
            suffixIcon: IconButton(
              tooltip: _show ? 'Hide' : 'Show',
              icon: Icon(_show ? Icons.visibility_off_rounded : Icons.visibility_rounded),
              onPressed: () => setState(() => _show = !_show),
            ),
          ),
        ),
        const SizedBox(height: Px.s5),
        ListenableBuilder(
          listenable: _secret,
          builder: (context, _) => BusyButton(
            label: _wait > 0 ? 'Try again in ${_wait}s' : 'Unlock',
            icon: _wait > 0 ? null : Icons.lock_open_rounded,
            busy: _busy,
            onPressed: _secret.text.isEmpty || _wait > 0 ? null : _unlock,
          ),
        ),
      ],
    );
  }
}

class _LockBadge extends StatelessWidget {
  const _LockBadge({required this.color, required this.icon});
  final Color color;
  final IconData icon;

  @override
  Widget build(BuildContext context) => Container(
    width: 56,
    height: 56,
    decoration: BoxDecoration(
      color: color.withValues(alpha: 0.16),
      borderRadius: BorderRadius.circular(Px.rMd),
      border: Border.all(color: color.withValues(alpha: 0.35)),
    ),
    child: Icon(icon, color: color, size: 28),
  );
}
