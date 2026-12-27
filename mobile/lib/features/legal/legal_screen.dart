import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/theme.dart';
import 'legal.dart';

/// Opens the Privacy Policy or the Terms. Pushed on the root navigator so it
/// also works from a bottom sheet.
Future<void> showLegal(BuildContext context, LegalKind kind) =>
    Navigator.of(context, rootNavigator: true).push(MaterialPageRoute<void>(builder: (_) => LegalPage(kind: kind)));

/// Loads the bundled document, fills in who runs the server, and shows it.
class LegalPage extends ConsumerWidget {
  const LegalPage({super.key, required this.kind});
  final LegalKind kind;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final legal = ref.watch(legalProvider);
    return legal.when(
      data: (l) => LegalScreen(doc: l.file.doc(kind), effective: l.file.effective, values: l.values),
      loading: () => Scaffold(
        appBar: AppBar(title: Text(kind.label)),
        body: const Center(child: CircularProgressIndicator()),
      ),
      error: (e, _) => Scaffold(
        appBar: AppBar(title: Text(kind.label)),
        body: Center(
          child: Padding(
            padding: const EdgeInsets.all(Px.s6),
            child: Text('This document could not be opened. $e', textAlign: TextAlign.center),
          ),
        ),
      ),
    );
  }
}

/// One legal document: the summary first, then the sections. Everything is
/// selectable, so a sentence can be copied into an email.
class LegalScreen extends StatelessWidget {
  const LegalScreen({super.key, required this.doc, required this.effective, required this.values});

  final LegalDoc doc;
  final String effective;
  final LegalValues values;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final scheme = Theme.of(context).colorScheme;
    final body = t.bodyMedium?.copyWith(height: 1.5);
    return Scaffold(
      appBar: AppBar(title: Text(doc.title)),
      body: SafeArea(
        child: SelectionArea(
          child: ListView(
            padding: const EdgeInsets.fromLTRB(Px.s4, Px.s2, Px.s4, Px.s10),
            children: [
              Text('In effect since $effective', style: t.bodySmall?.copyWith(color: scheme.onSurfaceVariant)),
              if (doc.summary.isNotEmpty) ...[
                const SizedBox(height: Px.s4),
                Container(
                  padding: const EdgeInsets.all(Px.s4),
                  decoration: BoxDecoration(color: scheme.surfaceContainerHighest, borderRadius: BorderRadius.circular(Px.rMd)),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text('The short version', style: t.titleSmall),
                      const SizedBox(height: Px.s2),
                      for (final line in doc.summary) _Bullet(values.fill(line), style: body),
                    ],
                  ),
                ),
              ],
              for (final section in doc.sections) ...[
                const SizedBox(height: Px.s6),
                Text(section.heading, style: t.titleMedium),
                const SizedBox(height: Px.s2),
                for (final block in section.blocks)
                  ...switch (block) {
                    LegalParagraph(:final text) => [
                      Padding(
                        padding: const EdgeInsets.only(bottom: Px.s3),
                        child: Text(values.fill(text), style: body),
                      ),
                    ],
                    LegalBullets(:final items) => [for (final item in items) _Bullet(values.fill(item), style: body), const SizedBox(height: Px.s1)],
                  },
              ],
            ],
          ),
        ),
      ),
    );
  }
}

class _Bullet extends StatelessWidget {
  const _Bullet(this.text, {this.style});
  final String text;
  final TextStyle? style;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(bottom: Px.s2),
    child: Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text('\u2022  ', style: style),
        Expanded(child: Text(text, style: style)),
      ],
    ),
  );
}
