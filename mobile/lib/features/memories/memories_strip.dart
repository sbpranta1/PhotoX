import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../api/models.g.dart';
import '../../core/theme.dart';
import '../../widgets/px_image.dart';
import '../backup/backup_widgets.dart';
import '../timeline/photos_who.dart';
import '../timeline/timeline_view.dart';
import 'memories_controller.dart';
import 'story_screen.dart';

/// Card size, and with it the height the timeline reserves for the strip.
const _cardW = 160.0;
const _cardH = _cardW * 3 / 2;
const memoriesStripHeight = _cardH + Px.s6;

/// The Photos tab: the timeline with the memories carousel as its header.
/// The header is left out entirely when there is nothing to look back on, so
/// the grid keeps starting right under the floating controls.
///
/// While a Duo is active, two tabs sit on top: "Me" (my library, with the
/// memories) and my partner's first name (what they share, read-only).
/// A photo we both have shows in both tabs; the server stores it once.
class PhotosTimeline extends ConsumerWidget {
  const PhotosTimeline({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final partner = ref.watch(duoPartnerProvider).value;
    final theirs = partner != null && ref.watch(photosWhoProvider) == 'partner';
    final cards = theirs ? const <MemoryCard>[] : ref.watch(memoriesProvider).value ?? const <MemoryCard>[];
    final strip = cards.isEmpty ? 0.0 : memoriesStripHeight;
    final tabs = partner == null ? 0.0 : photosTabsHeight;
    return TimelineView(
      // A fresh grid per tab: the selection and scroll position belong to one person's photos.
      key: ValueKey(theirs ? 'photos-partner' : 'photos-mine'),
      title: 'Photos',
      floatingTop: true,
      reselectTab: 0,
      actions: const [BackupStatusButton(flat: true)],
      header: partner == null
          ? (cards.isEmpty ? null : const MemoriesStrip())
          : Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                PhotosWhoTabs(partner: partner),
                if (cards.isNotEmpty) const MemoriesStrip(),
              ],
            ),
      headerHeight: strip + tabs,
      keepHeaderWhenEmpty: partner != null,
      selectionActions: theirs ? partnerSelectionActions : null,
      emptyIcon: theirs ? Icons.people_outline_rounded : Icons.photo_library_outlined,
      emptyTitle: theirs ? 'Nothing from ${firstName(partner.name)} yet' : 'No photos yet',
      emptyMessage: theirs ? 'Photos they back up show here.' : 'Photos you upload show up here, newest first.',
    );
  }
}

/// Horizontal carousel of memory cards; tapping one opens its story.
class MemoriesStrip extends ConsumerWidget {
  const MemoriesStrip({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final cards = ref.watch(memoriesProvider).value ?? const <MemoryCard>[];
    if (cards.isEmpty) return const SizedBox.shrink();
    return SizedBox(
      height: memoriesStripHeight,
      // Edge to edge: cards scroll off the right side of the screen, not into
      // an empty gutter (the fast-scroll handle is hidden while at rest).
      child: ListView.separated(
        scrollDirection: Axis.horizontal,
        physics: const BouncingScrollPhysics(parent: AlwaysScrollableScrollPhysics()),
        padding: const EdgeInsets.fromLTRB(Px.s4, 0, Px.s4, Px.s6),
        itemCount: cards.length,
        separatorBuilder: (_, _) => const SizedBox(width: Px.s2),
        itemBuilder: (context, i) => MemoryCardTile(
          card: cards[i],
          onTap: () => openStory(context, cards: cards, initial: i),
        ),
      ),
    );
  }
}

/// One tall rounded card: the cover photo, a playful accent shape and the
/// title over a gradient, like the memories row in Google Photos.
class MemoryCardTile extends ConsumerWidget {
  const MemoryCardTile({super.key, required this.card, required this.onTap});
  final MemoryCard card;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final cover = coverOf(card);
    final accent = accentColor(card.accent);
    return SizedBox(
      width: _cardW,
      height: _cardH,
      child: Material(
        // The photo sits in a shaped window over the accent colour, darkened
        // so the white title keeps its contrast whatever the accent is.
        color: Color.lerp(accent, Colors.black, 0.32),
        borderRadius: BorderRadius.circular(Px.rLg),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: onTap,
          child: Stack(
            fit: StackFit.expand,
            children: [
              ClipPath(
                clipper: MemoryWindowClipper(memoryShapeOf(card.id)),
                child: Stack(
                  fit: StackFit.expand,
                  children: [
                    if (cover != null)
                      PxImage(
                        image: assetImage(ref, cover, size: 'thumb'),
                        hash: cover.thumbhash,
                      ),
                    const DecoratedBox(
                      decoration: BoxDecoration(
                        gradient: LinearGradient(
                          begin: Alignment.bottomCenter,
                          end: Alignment.topCenter,
                          colors: [Color(0xA6000000), Color(0x00000000)],
                          stops: [0, 0.48],
                        ),
                      ),
                    ),
                  ],
                ),
              ),
              Positioned(
                left: Px.s3,
                right: Px.s3,
                bottom: Px.s4,
                child: Column(
                  children: [
                    Text(
                      card.title,
                      textAlign: TextAlign.center,
                      maxLines: 3,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        color: Colors.white,
                        fontSize: 22,
                        fontWeight: FontWeight.w700,
                        height: 1.05,
                        letterSpacing: -0.5,
                        shadows: [Shadow(color: Color(0x66000000), blurRadius: 12)],
                      ),
                    ),
                    const SizedBox(height: 4),
                    Text(
                      card.subtitle,
                      textAlign: TextAlign.center,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(color: Colors.white.withValues(alpha: 0.85), fontSize: 12, fontWeight: FontWeight.w500),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// The asset the card shows, or null for a card the server trimmed to nothing.
TimelineAsset? coverOf(MemoryCard card) {
  for (final a in card.items) {
    if (a.id == card.coverId) return a;
  }
  return card.items.isEmpty ? null : card.items.first;
}

/// How many window shapes a card can get.
const memoryShapes = 5;

/// Same card, same shape, every build: a small hash over the card id (the same
/// one the web carousel uses, so a card looks alike on both).
int memoryShapeOf(String id) {
  var h = 5381;
  for (final c in id.codeUnits) {
    h = ((h * 33) ^ c) & 0xffffffff;
  }
  return h % memoryShapes;
}

/// The window the cover photo is cut to. Every shape leaves the bottom third
/// of the card to the accent colour, which is where the title goes.
Path memoryWindowPath(int shape, Size s) {
  final w = s.width, h = s.height;
  switch (shape % memoryShapes) {
    case 0: // A gentle two-hump wave.
      return Path()
        ..moveTo(0, 0)
        ..lineTo(w, 0)
        ..lineTo(w, 0.58 * h)
        ..cubicTo(0.82 * w, 0.74 * h, 0.66 * w, 0.54 * h, 0.46 * w, 0.64 * h)
        ..cubicTo(0.30 * w, 0.72 * h, 0.14 * w, 0.62 * h, 0, 0.66 * h)
        ..close();
    case 1: // A domed top, like a window.
      return Path()
        ..moveTo(0, 0.30 * h)
        ..cubicTo(0.16 * w, 0.03 * h, 0.84 * w, 0.03 * h, w, 0.30 * h)
        ..lineTo(w, 0.68 * h)
        ..lineTo(0, 0.68 * h)
        ..close();
    case 2: // One big corner arc, top right.
      return Path()
        ..moveTo(0, 0)
        ..lineTo(0.40 * w, 0)
        ..cubicTo(0.74 * w, 0.03 * h, 0.97 * w, 0.26 * h, w, 0.60 * h)
        ..lineTo(w, 0.68 * h)
        ..lineTo(0, 0.68 * h)
        ..close();
    case 3: // A speech bubble whose tail points at the title.
      final body = Path()..addRRect(RRect.fromLTRBR(0.02 * w, 0.04 * h, 0.98 * w, 0.61 * h, Radius.circular(0.10 * w)));
      final tail = Path()
        ..moveTo(0.33 * w, 0.55 * h)
        ..lineTo(0.40 * w, 0.73 * h)
        ..lineTo(0.47 * w, 0.55 * h)
        ..close();
      return Path.combine(PathOperation.union, body, tail);
    default: // A lopsided blob, like a torn-out print.
      return Path()
        ..moveTo(0, 0.06 * h)
        ..cubicTo(0.28 * w, -0.03 * h, 0.72 * w, 0.02 * h, w, 0)
        ..lineTo(w, 0.54 * h)
        ..cubicTo(0.76 * w, 0.70 * h, 0.54 * w, 0.56 * h, 0.30 * w, 0.64 * h)
        ..cubicTo(0.18 * w, 0.68 * h, 0.07 * w, 0.64 * h, 0, 0.58 * h)
        ..close();
  }
}

class MemoryWindowClipper extends CustomClipper<Path> {
  const MemoryWindowClipper(this.shape);
  final int shape;

  @override
  Path getClip(Size size) => memoryWindowPath(shape, size);

  @override
  bool shouldReclip(MemoryWindowClipper old) => old.shape != shape;
}

/// '#06b6d4' from the server; falls back to the brand colour.
Color accentColor(String hex) {
  final v = int.tryParse(hex.replaceFirst('#', ''), radix: 16);
  return v == null || hex.length != 7 ? Px.brand : Color(0xFF000000 | v);
}
