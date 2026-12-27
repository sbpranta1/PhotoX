import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_svg/flutter_svg.dart';
import 'package:material_ui/material_ui.dart';

import '../../api/api_error.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/auth_scaffold.dart';
import '../legal/legal_links.dart';
import 'server_chip.dart';

enum _Step { signIn, mfa, register }

/// Sign in, the second factor and account creation share one screen so the
/// switch between them is an in-place cross-fade rather than a page push.
class LoginScreen extends ConsumerStatefulWidget {
  const LoginScreen({super.key, this.setup = false});

  /// First run: create the owner account instead of signing in.
  final bool setup;

  @override
  ConsumerState<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends ConsumerState<LoginScreen> {
  final _name = TextEditingController();
  final _email = TextEditingController();
  final _password = TextEditingController();
  final _code = TextEditingController();
  final _invite = TextEditingController();
  final _form = GlobalKey<FormState>();
  late _Step _step = widget.setup ? _Step.register : _Step.signIn;
  String? _ticket;
  bool _busy = false;
  bool _showPassword = false;
  bool _recovery = false;
  String? _error;

  @override
  void dispose() {
    for (final c in [_name, _email, _password, _code, _invite]) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _run(Future<void> Function() f) async {
    if (_busy || !(_form.currentState?.validate() ?? false)) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await f();
      TextInput.finishAutofillContext();
      HapticFeedback.lightImpact();
    } catch (e) {
      HapticFeedback.heavyImpact();
      final err = ApiError.from(e);
      if (mounted) setState(() => _error = err.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _submit() {
    final auth = ref.read(authProvider.notifier);
    switch (_step) {
      case _Step.signIn:
        _run(() async {
          final ticket = await auth.login(_email.text, _password.text);
          if (ticket != null && mounted) {
            setState(() {
              _ticket = ticket;
              _step = _Step.mfa;
              _code.clear();
            });
          }
        });
      case _Step.mfa:
        _run(() => auth.verifyMfa(_ticket!, _code.text));
      case _Step.register:
        _run(
          () => widget.setup
              ? auth.setupOwner(name: _name.text, email: _email.text, password: _password.text)
              : auth.register(name: _name.text, email: _email.text, password: _password.text, inviteToken: _invite.text),
        );
    }
  }

  Future<void> _google() async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final ticket = await ref.read(authProvider.notifier).signInWithGoogle(inviteToken: _step == _Step.register ? _invite.text : null);
      HapticFeedback.lightImpact();
      if (ticket != null && mounted) {
        setState(() {
          _ticket = ticket;
          _step = _Step.mfa;
          _code.clear();
        });
      }
    } on SignInCancelled {
      // Closed the browser: nothing to report.
    } catch (e) {
      HapticFeedback.heavyImpact();
      if (mounted) setState(() => _error = ApiError.from(e).message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _go(_Step s) => setState(() {
    _step = s;
    _error = null;
  });

  @override
  Widget build(BuildContext context) {
    final info = ref.watch(authProvider.select((a) => a.value?.info));
    final passwordOk = info?.passwordLoginEnabled ?? true;
    final google = googleSignInSupported && (info?.googleEnabled ?? false) && !widget.setup && _step != _Step.mfa;
    final (title, subtitle) = switch (_step) {
      _Step.signIn => ('Welcome to PhotoX', 'Sign in to your library.'),
      _Step.mfa => ('Two-step verification', _recovery ? 'Enter one of your recovery codes.' : 'Enter the 6-digit code from your authenticator app.'),
      _Step.register when widget.setup => ('Create the owner account', 'This first account manages the server, users and settings.'),
      _Step.register => ('Create your account', 'Join the family library on this server.'),
    };

    return AuthScaffold(
      title: title,
      subtitle: subtitle,
      onLogoLongPress: () => showServerSheet(context),
      leading: _step == _Step.signIn || widget.setup
          ? null
          : IconButton(icon: const Icon(Icons.arrow_back_rounded), tooltip: 'Back', onPressed: () => _go(_Step.signIn)),
      children: [
        if (_step != _Step.mfa) const ServerChip(),
        ErrorBanner(_error),
        // Google first: on a family server it is the usual way in.
        if (google) ...[
          _GoogleButton(busy: _busy, onPressed: _google),
          if (passwordOk || _step != _Step.signIn) const _OrDivider() else const SizedBox(height: Px.s4),
        ],
        Form(
          key: _form,
          child: AutofillGroup(
            child: AnimatedSwitcher(
              duration: Px.medium,
              switchInCurve: Px.emphasizedDecel,
              switchOutCurve: Px.emphasizedAccel,
              transitionBuilder: (child, a) => FadeTransition(
                opacity: a,
                child: SlideTransition(
                  position: Tween(begin: const Offset(0.04, 0), end: Offset.zero).animate(a),
                  child: child,
                ),
              ),
              child: KeyedSubtree(key: ValueKey(_step), child: _fields(passwordOk, google)),
            ),
          ),
        ),
        const SizedBox(height: Px.s5),
        if (passwordOk || _step != _Step.signIn)
          BusyButton(
            label: switch (_step) {
              _Step.signIn => 'Sign in',
              _Step.mfa => 'Verify',
              _Step.register => widget.setup ? 'Create account' : 'Create account',
            },
            busy: _busy,
            onPressed: _submit,
          ),
        if (_step == _Step.mfa)
          TextButton(
            onPressed: () => setState(() {
              _recovery = !_recovery;
              _code.clear();
            }),
            child: Text(_recovery ? 'Use authenticator code' : 'Use a recovery code'),
          ),
        if (_step == _Step.signIn && (info?.registrationEnabled ?? false)) ...[
          const SizedBox(height: Px.s2),
          TextButton(onPressed: () => _go(_Step.register), child: const Text('New here? Create an account')),
        ],
        // Signing in or creating an account is the moment of agreeing, so the
        // documents are one tap away from it (not only from the account sheet).
        if (_step != _Step.mfa) const LegalConsent(),
      ],
    );
  }

  Widget _fields(bool passwordOk, bool google) {
    final scheme = Theme.of(context).colorScheme;
    switch (_step) {
      case _Step.mfa:
        return TextFormField(
          controller: _code,
          autofocus: true,
          keyboardType: _recovery ? TextInputType.visiblePassword : TextInputType.number,
          autofillHints: const [AutofillHints.oneTimeCode],
          textAlign: TextAlign.center,
          style: Theme.of(context).textTheme.headlineSmall?.copyWith(letterSpacing: _recovery ? 2 : 10, fontFeatures: const [FontFeature.tabularFigures()]),
          inputFormatters: _recovery ? null : [FilteringTextInputFormatter.digitsOnly, LengthLimitingTextInputFormatter(6)],
          decoration: InputDecoration(hintText: _recovery ? 'xxxx-xxxx' : '000000'),
          onChanged: (v) {
            if (!_recovery && v.length == 6) _submit();
          },
          onFieldSubmitted: (_) => _submit(),
          validator: (v) => (v == null || v.replaceAll(' ', '').length < 6) ? 'Enter the full code' : null,
        );
      case _Step.signIn when !passwordOk:
        return Text(
          google
              ? 'This server uses Google accounts. Continue with the Google account the owner invited.'
              : 'Password sign-in is turned off on this server. Sign in with Google in the browser, or ask the owner to turn password sign-in back on.',
          style: TextStyle(color: scheme.onSurfaceVariant, height: 1.45),
        );
      case _Step.signIn:
      case _Step.register:
        final register = _step == _Step.register;
        return Column(
          children: [
            if (register) ...[
              TextFormField(
                controller: _name,
                textInputAction: TextInputAction.next,
                textCapitalization: TextCapitalization.words,
                autofillHints: const [AutofillHints.name],
                decoration: const InputDecoration(labelText: 'Your name', prefixIcon: Icon(Icons.person_outline_rounded)),
                validator: (v) => (v ?? '').trim().isEmpty ? 'Enter your name' : null,
              ),
              const SizedBox(height: Px.s3),
            ],
            TextFormField(
              controller: _email,
              autofocus: !register,
              keyboardType: TextInputType.emailAddress,
              textInputAction: TextInputAction.next,
              autocorrect: false,
              autofillHints: const [AutofillHints.email, AutofillHints.username],
              decoration: const InputDecoration(labelText: 'Email', prefixIcon: Icon(Icons.alternate_email_rounded)),
              validator: (v) => (v ?? '').contains('@') ? null : 'Enter your email address',
            ),
            const SizedBox(height: Px.s3),
            TextFormField(
              controller: _password,
              obscureText: !_showPassword,
              textInputAction: register && !widget.setup ? TextInputAction.next : TextInputAction.done,
              autofillHints: [register ? AutofillHints.newPassword : AutofillHints.password],
              onFieldSubmitted: (_) => register && !widget.setup ? null : _submit(),
              decoration: InputDecoration(
                labelText: 'Password',
                prefixIcon: const Icon(Icons.key_rounded),
                helperText: register ? 'At least 10 characters. A short sentence works well.' : null,
                suffixIcon: IconButton(
                  tooltip: _showPassword ? 'Hide password' : 'Show password',
                  icon: Icon(_showPassword ? Icons.visibility_off_rounded : Icons.visibility_rounded),
                  onPressed: () => setState(() => _showPassword = !_showPassword),
                ),
              ),
              validator: (v) {
                if ((v ?? '').isEmpty) return 'Enter your password';
                if (register && v!.length < 10) return 'Use at least 10 characters';
                return null;
              },
            ),
            if (register && !widget.setup) ...[
              const SizedBox(height: Px.s3),
              TextFormField(
                controller: _invite,
                textInputAction: TextInputAction.done,
                autocorrect: false,
                onFieldSubmitted: (_) => _submit(),
                decoration: const InputDecoration(labelText: 'Invite code (if you have one)', prefixIcon: Icon(Icons.mail_outline_rounded)),
              ),
            ],
          ],
        );
    }
  }
}

/// Google's sign-in button: white surface, the four-colour G, and Google's
/// wording, as its branding rules ask.
class _GoogleButton extends StatelessWidget {
  const _GoogleButton({required this.busy, required this.onPressed});
  final bool busy;
  final VoidCallback onPressed;

  static const _g =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48">'
      '<path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/>'
      '<path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/>'
      '<path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/>'
      '<path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/>'
      '</svg>';

  @override
  Widget build(BuildContext context) {
    final dark = Theme.of(context).brightness == Brightness.dark;
    return SizedBox(
      height: 52,
      child: OutlinedButton(
        style: OutlinedButton.styleFrom(
          backgroundColor: dark ? const Color(0xFF131314) : Colors.white,
          foregroundColor: dark ? const Color(0xFFE3E3E3) : const Color(0xFF1F1F1F),
          side: BorderSide(color: dark ? const Color(0xFF8E918F) : const Color(0xFF747775)),
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(Px.rMd)),
        ),
        onPressed: busy ? null : onPressed,
        child: Row(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            SvgPicture.string(_g, width: 20, height: 20),
            const SizedBox(width: Px.s3),
            const Text('Continue with Google', style: TextStyle(fontWeight: FontWeight.w500, fontSize: 15)),
          ],
        ),
      ),
    );
  }
}

class _OrDivider extends StatelessWidget {
  const _OrDivider();

  @override
  Widget build(BuildContext context) {
    final c = Theme.of(context).colorScheme.onSurfaceVariant;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: Px.s4),
      child: Row(
        children: [
          const Expanded(child: Divider()),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: Px.s3),
            child: Text('or', style: TextStyle(color: c)),
          ),
          const Expanded(child: Divider()),
        ],
      ),
    );
  }
}
