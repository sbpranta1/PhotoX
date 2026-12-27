import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart' show AssetBundle, rootBundle;
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/session.dart';

/// One paragraph or one bulleted list inside a section.
sealed class LegalBlock {
  const LegalBlock();

  factory LegalBlock.fromJson(Map<String, dynamic> j) =>
      j['ul'] != null ? LegalBullets(List<String>.from(j['ul'] as List)) : LegalParagraph(j['p'] as String? ?? '');
}

@immutable
class LegalParagraph extends LegalBlock {
  const LegalParagraph(this.text);
  final String text;
}

@immutable
class LegalBullets extends LegalBlock {
  const LegalBullets(this.items);
  final List<String> items;
}

@immutable
class LegalSection {
  const LegalSection({required this.id, required this.heading, required this.blocks});
  final String id;
  final String heading;
  final List<LegalBlock> blocks;

  factory LegalSection.fromJson(Map<String, dynamic> j) => LegalSection(
    id: j['id'] as String,
    heading: j['heading'] as String,
    blocks: (j['blocks'] as List).map((b) => LegalBlock.fromJson(b as Map<String, dynamic>)).toList(growable: false),
  );
}

@immutable
class LegalDoc {
  const LegalDoc({required this.title, required this.summary, required this.sections});
  final String title;

  /// The plain-language version, shown above the sections.
  final List<String> summary;
  final List<LegalSection> sections;

  factory LegalDoc.fromJson(Map<String, dynamic> j) => LegalDoc(
    title: j['title'] as String,
    summary: List<String>.from((j['summary'] as List?) ?? const []),
    sections: (j['sections'] as List).map((s) => LegalSection.fromJson(s as Map<String, dynamic>)).toList(growable: false),
  );
}

enum LegalKind {
  privacy('Privacy Policy'),
  terms('Terms of Service');

  const LegalKind(this.label);
  final String label;
}

/// The Privacy Policy and Terms as shipped in the app bundle (assets/legal.json,
/// kept in step with shared/legal.json by tool/sync_legal.ts), so they can be
/// read before the app knows a server, and offline.
@immutable
class LegalFile {
  const LegalFile({
    required this.version,
    required this.effective,
    required this.publisherName,
    required this.publisherContact,
    required this.privacy,
    required this.terms,
  });

  final int version;

  /// YYYY-MM-DD.
  final String effective;
  final String publisherName;
  final String publisherContact;
  final LegalDoc privacy;
  final LegalDoc terms;

  LegalDoc doc(LegalKind kind) => switch (kind) {
    LegalKind.privacy => privacy,
    LegalKind.terms => terms,
  };

  factory LegalFile.fromJson(Map<String, dynamic> j) {
    final publisher = (j['publisher'] as Map<String, dynamic>?) ?? const {};
    final docs = j['docs'] as Map<String, dynamic>;
    return LegalFile(
      version: (j['version'] as num).toInt(),
      effective: j['effective'] as String,
      publisherName: (publisher['name'] as String?)?.trim() ?? '',
      publisherContact: (publisher['contact'] as String?)?.trim() ?? '',
      privacy: LegalDoc.fromJson(docs['privacy'] as Map<String, dynamic>),
      terms: LegalDoc.fromJson(docs['terms'] as Map<String, dynamic>),
    );
  }
}

/// What the `{{...}}` placeholders in the documents stand for.
@immutable
class LegalValues {
  const LegalValues({required this.operator, required this.contact, required this.publisher, required this.publisherContact});

  /// Who runs the server the app is signed in to.
  final String operator;

  /// How to reach that person about their copy of your photos.
  final String contact;

  /// Who publishes the app itself.
  final String publisher;
  final String publisherContact;

  /// Wording for when the app has no server to ask, or the server did not say.
  static const genericOperator = 'the owner of your PhotoX server';
  static const genericContact = 'ask the owner of your PhotoX server directly';
  static const genericPublisher = 'the PhotoX developer';
  static const genericPublisherContact = 'the contact listed on the app store page';

  factory LegalValues.of(LegalFile file, {String? operator, String? contact}) => LegalValues(
    operator: (operator?.trim().isEmpty ?? true) ? genericOperator : operator!.trim(),
    contact: (contact?.trim().isEmpty ?? true) ? genericContact : contact!.trim(),
    publisher: file.publisherName.isEmpty ? genericPublisher : file.publisherName,
    publisherContact: file.publisherContact.isEmpty ? genericPublisherContact : file.publisherContact,
  );

  /// Unknown placeholders are left visible on purpose: a missing one should
  /// look like a bug, not like a sentence with a hole in it.
  String fill(String text) => text.replaceAllMapped(RegExp(r'\{\{(operator|contact|publisher|publisherContact)\}\}'), (m) {
    return switch (m[1]) {
      'operator' => operator,
      'contact' => contact,
      'publisher' => publisher,
      _ => publisherContact,
    };
  });
}

Future<LegalFile> loadLegalFile([AssetBundle? bundle]) async {
  final text = await (bundle ?? rootBundle).loadString('assets/legal.json');
  return LegalFile.fromJson(jsonDecode(text) as Map<String, dynamic>);
}

final legalFileProvider = FutureProvider<LegalFile>((ref) => loadLegalFile());

/// The documents with the placeholders filled in. Who the operator is comes
/// from the server (`GET /api/legal`, public); with no server, or an older or
/// unreachable one, the generic wording is used instead.
final legalProvider = FutureProvider<({LegalFile file, LegalValues values})>((ref) async {
  final file = await ref.watch(legalFileProvider.future);
  final hasServer = ref.watch(authProvider.select((a) => a.value?.hasServer ?? false));
  if (!hasServer) return (file: file, values: LegalValues.of(file));
  try {
    final info = await ref.watch(apiProvider).getLegal();
    return (file: file, values: LegalValues.of(file, operator: info.operator, contact: info.contact));
  } catch (_) {
    return (file: file, values: LegalValues.of(file));
  }
});
