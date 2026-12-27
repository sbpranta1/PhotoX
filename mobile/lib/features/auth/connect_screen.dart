import 'package:flutter/foundation.dart' show kIsWeb;
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../api/api_error.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/auth_scaffold.dart';
import '../legal/legal_links.dart';

class ConnectScreen extends ConsumerStatefulWidget {
  const ConnectScreen({super.key});

  @override
  ConsumerState<ConnectScreen> createState() => _ConnectScreenState();
}

class _ConnectScreenState extends ConsumerState<ConnectScreen> {
  // A web build served by (or proxied to) a PhotoX server is that server.
  final _url = TextEditingController(text: kIsWeb && Uri.base.hasAuthority ? Uri.base.origin : '');
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _url.dispose();
    super.dispose();
  }

  Future<void> _connect() async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref.read(authProvider.notifier).connect(_url.text);
      HapticFeedback.lightImpact();
      // The router moves on once the auth state changes.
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
    return AuthScaffold(
      title: 'Welcome to PhotoX',
      subtitle: 'Your family photos, on your own server. Enter the address you use to open PhotoX in a browser.',
      children: [
        ErrorBanner(_error),
        TextField(
          controller: _url,
          autofocus: true,
          keyboardType: TextInputType.url,
          textInputAction: TextInputAction.go,
          autocorrect: false,
          enableSuggestions: false,
          autofillHints: const [AutofillHints.url],
          onSubmitted: (_) => _connect(),
          decoration: const InputDecoration(labelText: 'Server address', hintText: 'photos.example.com', prefixIcon: Icon(Icons.dns_rounded)),
        ),
        const SizedBox(height: Px.s5),
        ListenableBuilder(
          listenable: _url,
          builder: (context, _) =>
              BusyButton(label: 'Continue', icon: Icons.arrow_forward_rounded, busy: _busy, onPressed: _url.text.trim().isEmpty ? null : _connect),
        ),
        const SizedBox(height: Px.s6),
        Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Icon(Icons.lock_outline_rounded, size: 16, color: scheme.onSurfaceVariant),
            const SizedBox(width: Px.s2),
            Expanded(
              child: Text(
                'Addresses without http:// use a secure https connection. Home network and Tailscale addresses use http.',
                style: t.bodySmall?.copyWith(color: scheme.onSurfaceVariant, height: 1.4),
              ),
            ),
          ],
        ),
        const LegalConsent(),
      ],
    );
  }
}
