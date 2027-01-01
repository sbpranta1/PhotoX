import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../api/models.g.dart';
import '../../core/session.dart';
import '../../core/theme.dart';

/// My Duo partner while the Duo is active, else null (also when the server
/// has Duo switched off or can't be reached: the Photos tab then shows just
/// my library, as it always did).
final duoPartnerProvider = FutureProvider<DuoStatusDuoPartner?>((ref) async {
  final api = ref.watch(apiProvider);
  try {
    final d = (await api.getDuo()).duo;
    return d != null && d.status == 'active' ? d.partner : null;
  } catch (_) {
    return null;
  }
});

/// Which Photos tab is open while a Duo is active: 'mine' or 'partner'.
class PhotosWho extends Notifier<String> {
  @override
  String build() => 'mine';

  void set(String who) => state = who == 'partner' ? 'partner' : 'mine';
}

final photosWhoProvider = NotifierProvider<PhotosWho, String>(PhotosWho.new);

/// First name only, for the tab label.
String firstName(String name) {
  final t = name.trim();
  if (t.isEmpty) return name;
  return t.split(RegExp(r'\s+')).first;
}

const photosTabsHeight = 48.0;

/// "Me" and the partner's first name, above the Photos grid.
class PhotosWhoTabs extends ConsumerWidget {
  const PhotosWhoTabs({super.key, required this.partner});
  final DuoStatusDuoPartner partner;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final who = ref.watch(photosWhoProvider);
    final cs = Theme.of(context).colorScheme;
    Widget tab(String id, String label) {
      final on = who == id;
      return Semantics(
        selected: on,
        button: true,
        child: InkWell(
          borderRadius: BorderRadius.circular(Px.s2),
          onTap: on
              ? null
              : () {
                  HapticFeedback.selectionClick();
                  ref.read(photosWhoProvider.notifier).set(id);
                },
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: Px.s3),
            decoration: BoxDecoration(
              border: Border(bottom: BorderSide(color: on ? cs.primary : Colors.transparent, width: 2.5)),
            ),
            alignment: Alignment.center,
            child: Text(
              label,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: Theme.of(context).textTheme.titleSmall?.copyWith(color: on ? cs.primary : cs.onSurfaceVariant, fontWeight: FontWeight.w600),
            ),
          ),
        ),
      );
    }

    return SizedBox(
      height: photosTabsHeight,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: Px.s2),
        child: Row(
          children: [
            tab('mine', 'Me'),
            const SizedBox(width: Px.s2),
            Flexible(child: tab('partner', firstName(partner.name))),
          ],
        ),
      ),
    );
  }
}
