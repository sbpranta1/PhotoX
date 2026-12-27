import 'package:flutter/gestures.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/theme.dart';
import 'legal.dart';
import 'legal_screen.dart';

/// "By continuing, you agree to ...", for the screens where an account is made
/// or used for the first time. Both documents open in the app, so nothing sends
/// anyone to a browser to find out what they are agreeing to.
class LegalConsent extends StatefulWidget {
  const LegalConsent({super.key});

  @override
  State<LegalConsent> createState() => _LegalConsentState();
}

class _LegalConsentState extends State<LegalConsent> {
  final _recognizers = <LegalKind, TapGestureRecognizer>{};

  @override
  void dispose() {
    for (final r in _recognizers.values) {
      r.dispose();
    }
    super.dispose();
  }

  TapGestureRecognizer _tap(LegalKind kind) => _recognizers[kind] ??= (TapGestureRecognizer()..onTap = () => showLegal(context, kind));

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final scheme = Theme.of(context).colorScheme;
    final base = t.bodySmall?.copyWith(color: scheme.onSurfaceVariant, height: 1.45);
    final link = base?.copyWith(color: scheme.primary, fontWeight: FontWeight.w600, decoration: TextDecoration.underline, decorationColor: scheme.primary);
    return Padding(
      padding: const EdgeInsets.only(top: Px.s5),
      child: Text.rich(
        TextSpan(
          children: [
            const TextSpan(text: 'By continuing, you agree to our '),
            TextSpan(text: LegalKind.privacy.label, style: link, recognizer: _tap(LegalKind.privacy)),
            const TextSpan(text: ' and '),
            TextSpan(text: LegalKind.terms.label, style: link, recognizer: _tap(LegalKind.terms)),
            const TextSpan(text: '.'),
          ],
        ),
        textAlign: TextAlign.center,
        style: base,
      ),
    );
  }
}

/// The quiet "Privacy Policy · Terms of Service" row for the account sheet.
class LegalLinksTile extends StatelessWidget {
  const LegalLinksTile({super.key});

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final t = Theme.of(context).textTheme;
    return Padding(
      padding: const EdgeInsets.only(left: Px.s4, right: Px.s4, top: Px.s2),
      child: Row(
        children: [
          for (final kind in LegalKind.values) ...[
            if (kind != LegalKind.values.first)
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: Px.s2),
                child: Text('\u00b7', style: t.bodySmall?.copyWith(color: scheme.onSurfaceVariant)),
              ),
            InkWell(
              onTap: () => showLegal(context, kind),
              borderRadius: BorderRadius.circular(Px.rSm),
              child: Padding(
                padding: const EdgeInsets.symmetric(vertical: Px.s1, horizontal: Px.s1),
                child: Text(kind.label, style: t.bodySmall?.copyWith(color: scheme.onSurfaceVariant)),
              ),
            ),
          ],
        ],
      ),
    );
  }
}
