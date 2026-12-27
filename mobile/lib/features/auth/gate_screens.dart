import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_svg/flutter_svg.dart';
import 'package:material_ui/material_ui.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../api/api_error.dart';
import '../../api/models.g.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/auth_scaffold.dart';

/// The owner reset your password (or created your account): pick your own.
class ChangePasswordGate extends ConsumerStatefulWidget {
  const ChangePasswordGate({super.key});

  @override
  ConsumerState<ChangePasswordGate> createState() => _ChangePasswordGateState();
}

class _ChangePasswordGateState extends ConsumerState<ChangePasswordGate> {
  final _current = TextEditingController();
  final _next = TextEditingController();
  final _again = TextEditingController();
  final _form = GlobalKey<FormState>();
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _current.dispose();
    _next.dispose();
    _again.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    if (_busy || !(_form.currentState?.validate() ?? false)) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref.read(authProvider.notifier).changePassword(current: _current.text, next: _next.text);
      TextInput.finishAutofillContext();
    } catch (e) {
      if (mounted) setState(() => _error = ApiError.from(e).message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final hasPassword = ref.watch(authProvider.select((a) => a.value?.user?.hasPassword ?? true));
    return AuthScaffold(
      title: 'Choose a new password',
      subtitle: 'Your account was set up with a temporary password. Pick one only you know.',
      leading: _SignOutButton(),
      children: [
        ErrorBanner(_error),
        Form(
          key: _form,
          child: AutofillGroup(
            child: Column(
              children: [
                if (hasPassword) ...[
                  TextFormField(
                    controller: _current,
                    obscureText: true,
                    autofillHints: const [AutofillHints.password],
                    textInputAction: TextInputAction.next,
                    decoration: const InputDecoration(labelText: 'Temporary password', prefixIcon: Icon(Icons.key_rounded)),
                    validator: (v) => (v ?? '').isEmpty ? 'Enter the password you signed in with' : null,
                  ),
                  const SizedBox(height: Px.s3),
                ],
                TextFormField(
                  controller: _next,
                  obscureText: true,
                  autofillHints: const [AutofillHints.newPassword],
                  textInputAction: TextInputAction.next,
                  decoration: const InputDecoration(
                    labelText: 'New password',
                    helperText: 'At least 10 characters.',
                    prefixIcon: Icon(Icons.lock_reset_rounded),
                  ),
                  validator: (v) => (v ?? '').length < 10 ? 'Use at least 10 characters' : null,
                ),
                const SizedBox(height: Px.s3),
                TextFormField(
                  controller: _again,
                  obscureText: true,
                  autofillHints: const [AutofillHints.newPassword],
                  textInputAction: TextInputAction.done,
                  onFieldSubmitted: (_) => _save(),
                  decoration: const InputDecoration(labelText: 'Repeat new password', prefixIcon: Icon(Icons.lock_rounded)),
                  validator: (v) => v != _next.text ? 'The passwords do not match' : null,
                ),
              ],
            ),
          ),
        ),
        const SizedBox(height: Px.s5),
        BusyButton(label: 'Save password', busy: _busy, onPressed: _save),
      ],
    );
  }
}

/// The server requires two-step verification and this account has none yet.
class MfaSetupGate extends ConsumerStatefulWidget {
  const MfaSetupGate({super.key});

  @override
  ConsumerState<MfaSetupGate> createState() => _MfaSetupGateState();
}

class _MfaSetupGateState extends ConsumerState<MfaSetupGate> {
  final _code = TextEditingController();
  MfaSetup? _setup;
  List<String>? _recovery;
  bool _busy = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _start();
  }

  @override
  void dispose() {
    _code.dispose();
    super.dispose();
  }

  Future<void> _start() async {
    setState(() => _error = null);
    try {
      final s = await ref.read(authProvider.notifier).startMfaSetup();
      if (mounted) setState(() => _setup = s);
    } catch (e) {
      if (mounted) setState(() => _error = ApiError.from(e).message);
    }
  }

  Future<void> _verify() async {
    if (_busy || _code.text.length < 6) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final codes = await ref.read(authProvider.notifier).enableMfa(_code.text);
      HapticFeedback.lightImpact();
      if (mounted) setState(() => _recovery = codes);
    } catch (e) {
      HapticFeedback.heavyImpact();
      if (mounted) setState(() => _error = ApiError.from(e).message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final t = Theme.of(context).textTheme;
    if (_recovery != null) {
      return AuthScaffold(
        title: 'Save your recovery codes',
        subtitle: 'Each code works once if you lose your phone. Keep them somewhere safe, like a password manager.',
        children: [
          Container(
            padding: const EdgeInsets.all(Px.s4),
            decoration: BoxDecoration(color: scheme.surfaceContainerHigh, borderRadius: BorderRadius.circular(Px.rMd)),
            child: Wrap(
              spacing: Px.s4,
              runSpacing: Px.s2,
              children: [
                for (final c in _recovery!)
                  SizedBox(
                    width: 150,
                    child: Text(c, style: t.titleMedium?.copyWith(fontFamily: 'monospace', letterSpacing: 1)),
                  ),
              ],
            ),
          ),
          const SizedBox(height: Px.s3),
          OutlinedButton.icon(
            icon: const Icon(Icons.copy_rounded),
            label: const Text('Copy codes'),
            onPressed: () {
              Clipboard.setData(ClipboardData(text: _recovery!.join('\n')));
              ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Recovery codes copied')));
            },
          ),
          const SizedBox(height: Px.s3),
          FilledButton(onPressed: () => ref.read(authProvider.notifier).reloadUser(), child: const Text('I saved them, continue')),
        ],
      );
    }

    return AuthScaffold(
      title: 'Turn on two-step verification',
      subtitle: 'This server requires a code from an authenticator app (like Google Authenticator, 1Password or Authy) when you sign in.',
      leading: _SignOutButton(),
      children: [
        ErrorBanner(_error),
        if (_setup == null && _error == null)
          const Center(
            child: Padding(padding: EdgeInsets.all(Px.s8), child: CircularProgressIndicator()),
          ),
        if (_setup == null && _error != null) OutlinedButton(onPressed: _start, child: const Text('Try again')),
        if (_setup != null) ...[
          Center(
            child: Container(
              padding: const EdgeInsets.all(Px.s3),
              decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(Px.rMd)),
              child: SvgPicture.string(_setup!.qrSvg, width: 196, height: 196),
            ),
          ),
          const SizedBox(height: Px.s4),
          OutlinedButton.icon(
            icon: const Icon(Icons.open_in_new_rounded),
            label: const Text('Open authenticator app'),
            onPressed: () => launchUrl(Uri.parse(_setup!.otpauthUri), mode: LaunchMode.externalApplication),
          ),
          const SizedBox(height: Px.s2),
          TextButton.icon(
            icon: const Icon(Icons.copy_rounded, size: 18),
            label: Text('Copy setup key ${_setup!.secret.substring(0, 4)}...'),
            onPressed: () {
              Clipboard.setData(ClipboardData(text: _setup!.secret));
              ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Setup key copied')));
            },
          ),
          const SizedBox(height: Px.s4),
          TextField(
            controller: _code,
            keyboardType: TextInputType.number,
            textAlign: TextAlign.center,
            autofillHints: const [AutofillHints.oneTimeCode],
            style: t.headlineSmall?.copyWith(letterSpacing: 10),
            inputFormatters: [FilteringTextInputFormatter.digitsOnly, LengthLimitingTextInputFormatter(6)],
            decoration: const InputDecoration(hintText: '000000', labelText: 'Code from the app'),
            onChanged: (v) {
              if (v.length == 6) _verify();
            },
          ),
          const SizedBox(height: Px.s5),
          BusyButton(label: 'Turn on', busy: _busy, onPressed: _verify),
        ],
      ],
    );
  }
}

class _SignOutButton extends ConsumerWidget {
  @override
  Widget build(BuildContext context, WidgetRef ref) => TextButton.icon(
    icon: const Icon(Icons.logout_rounded, size: 18),
    label: const Text('Sign out'),
    onPressed: () => ref.read(authProvider.notifier).signOut(),
  );
}
