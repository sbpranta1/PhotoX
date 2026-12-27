import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../api/api_error.dart';
import '../../api/models.g.dart';
import '../../core/session.dart';
import '../../core/theme.dart';

/// The way out of PhotoX, where the Privacy Policy says it is: Settings, then
/// Account, then Delete account.
class DeleteAccountTile extends ConsumerWidget {
  const DeleteAccountTile({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final user = ref.watch(authProvider.select((a) => a.value?.user));
    if (user == null) return const SizedBox.shrink();
    final scheme = Theme.of(context).colorScheme;
    final t = Theme.of(context).textTheme;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(Px.s4, Px.s3, Px.s4, Px.s1),
          child: Text('Account', style: t.labelLarge?.copyWith(color: scheme.onSurfaceVariant)),
        ),
        if (user.isOwner)
          Padding(
            padding: const EdgeInsets.fromLTRB(Px.s4, 0, Px.s4, Px.s2),
            child: Text(
              'You run this server, so this account cannot be deleted here. Make someone else the owner first, or uninstall the server.',
              style: t.bodySmall?.copyWith(color: scheme.onSurfaceVariant, height: 1.4),
            ),
          )
        else
          ListTile(
            leading: Icon(Icons.delete_forever_rounded, color: scheme.error),
            title: Text('Delete account', style: TextStyle(color: scheme.error)),
            subtitle: const Text('Removes everything you uploaded'),
            onTap: () => showDeleteAccountDialog(context),
          ),
      ],
    );
  }
}

Future<void> showDeleteAccountDialog(BuildContext context) =>
    showDialog<void>(context: context, useRootNavigator: true, builder: (_) => const DeleteAccountDialog());

/// Proving it is you is the same bar as adding a passkey or changing the Locked
/// folder PIN; typing DELETE is there so nobody does this by accident.
class DeleteAccountDialog extends ConsumerStatefulWidget {
  const DeleteAccountDialog({super.key});

  @override
  ConsumerState<DeleteAccountDialog> createState() => _DeleteAccountDialogState();
}

class _DeleteAccountDialogState extends ConsumerState<DeleteAccountDialog> {
  final _password = TextEditingController();
  final _code = TextEditingController();
  final _confirm = TextEditingController();
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    for (final c in [_password, _code, _confirm]) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _go(User user) async {
    setState(() {
      _busy = true;
      _error = null;
    });
    final messenger = ScaffoldMessenger.of(context);
    try {
      await ref
          .read(apiProvider)
          .postUsersMeDelete(
            body: DeleteAccountRequest(
              confirm: 'DELETE',
              password: _password.text.isEmpty ? null : _password.text,
              code: _code.text.isEmpty ? null : _code.text.replaceAll(' ', ''),
            ),
          );
      HapticFeedback.heavyImpact();
      if (mounted) Navigator.pop(context);
      await ref.read(authProvider.notifier).signOut();
      messenger.showSnackBar(const SnackBar(content: Text('Your account and everything in it are being deleted.')));
    } catch (e) {
      if (mounted) {
        setState(() {
          _error = ApiError.from(e).message;
          _busy = false;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final user = ref.watch(authProvider.select((a) => a.value?.user));
    if (user == null) return const SizedBox.shrink();
    final scheme = Theme.of(context).colorScheme;
    final proofNeeded = user.hasPassword || user.mfaEnabled;
    final ready = _confirm.text.trim() == 'DELETE' && (!proofNeeded || _password.text.isNotEmpty || _code.text.isNotEmpty);
    return AlertDialog(
      icon: Icon(Icons.delete_forever_rounded, color: scheme.error),
      title: const Text('Delete your account?'),
      content: SizedBox(
        width: 340,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            const Text(
              'Everything you uploaded is removed from this server for good: photos, videos, albums and the links you shared. '
              'Albums other people own keep their photos and simply lose you as a member. There is no undo and no copy kept.',
            ),
            if (user.hasPassword) ...[
              const SizedBox(height: Px.s4),
              TextField(
                controller: _password,
                autofocus: true,
                obscureText: true,
                enabled: !_busy,
                decoration: const InputDecoration(labelText: 'Password'),
                onChanged: (_) => setState(() {}),
              ),
            ],
            if (user.mfaEnabled) ...[
              const SizedBox(height: Px.s3),
              TextField(
                controller: _code,
                keyboardType: TextInputType.number,
                enabled: !_busy,
                decoration: InputDecoration(labelText: user.hasPassword ? 'Or a code from your authenticator app' : 'Code from your authenticator app'),
                onChanged: (_) => setState(() {}),
              ),
            ],
            const SizedBox(height: Px.s3),
            TextField(
              controller: _confirm,
              autofocus: !user.hasPassword,
              autocorrect: false,
              enabled: !_busy,
              decoration: const InputDecoration(labelText: 'Type DELETE to confirm'),
              onChanged: (_) => setState(() {}),
            ),
            if (_error != null) ...[const SizedBox(height: Px.s3), Text(_error!, style: TextStyle(color: scheme.error))],
          ],
        ),
      ),
      actions: [
        TextButton(onPressed: _busy ? null : () => Navigator.pop(context), child: const Text('Keep my account')),
        FilledButton(
          style: FilledButton.styleFrom(backgroundColor: scheme.error, foregroundColor: scheme.onError),
          onPressed: ready && !_busy ? () => _go(user) : null,
          child: _busy ? const SizedBox.square(dimension: 18, child: CircularProgressIndicator(strokeWidth: 2)) : const Text('Delete everything'),
        ),
      ],
    );
  }
}
