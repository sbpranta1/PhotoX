import 'dart:math' as math;
import 'dart:ui' show ImageFilter;

import 'package:material_ui/material_ui.dart';

/// One tab of a [FloatingNavBar].
class FloatingNavItem {
  const FloatingNavItem({required this.label, required this.icon, required this.selectedIcon});
  final String label;
  final IconData icon;
  final IconData selectedIcon;
}

/// A frosted pill that floats above the content, with a darker inset pill that
/// slides to the selected tab (the style Slack and iOS 26 apps use).
///
/// Use it as `Scaffold.bottomNavigationBar` with `extendBody: true`: the
/// Scaffold then adds its height to the body's bottom padding, so grids scroll
/// under the bar and their last row still clears it.
class FloatingNavBar extends StatelessWidget {
  const FloatingNavBar({super.key, required this.items, required this.selectedIndex, required this.onSelected});

  final List<FloatingNavItem> items;
  final int selectedIndex;
  final ValueChanged<int> onSelected;

  static const height = 68.0;
  static const _inset = 5.0;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final dark = scheme.brightness == Brightness.dark;
    final safe = MediaQuery.paddingOf(context).bottom;
    final reduceMotion = MediaQuery.disableAnimationsOf(context);
    // Keep the pill a comfortable width on big phones and foldables.
    final width = math.min(MediaQuery.sizeOf(context).width - 24, 520.0);
    final pill = BorderRadius.circular(height / 2);
    return Padding(
      padding: EdgeInsets.only(bottom: math.max(safe, 10)),
      child: Center(
        heightFactor: 1,
        child: SizedBox(
          width: width,
          height: height,
          child: DecoratedBox(
            decoration: BoxDecoration(
              borderRadius: pill,
              boxShadow: [
                BoxShadow(
                  color: Colors.black.withValues(alpha: dark ? 0.45 : 0.14),
                  blurRadius: 24,
                  offset: const Offset(0, 8),
                ),
              ],
            ),
            child: ClipRRect(
              borderRadius: pill,
              child: BackdropFilter(
                filter: ImageFilter.blur(sigmaX: 22, sigmaY: 22),
                child: DecoratedBox(
                  decoration: BoxDecoration(
                    borderRadius: pill,
                    // A faint top-lit gradient and hairline edge make it read as glass.
                    gradient: LinearGradient(
                      begin: Alignment.topCenter,
                      end: Alignment.bottomCenter,
                      colors: [
                        scheme.surfaceContainerHighest.withValues(alpha: dark ? 0.86 : 0.9),
                        scheme.surfaceContainerHigh.withValues(alpha: dark ? 0.86 : 0.9),
                      ],
                    ),
                    border: Border.all(color: (dark ? Colors.white : Colors.black).withValues(alpha: dark ? 0.09 : 0.06)),
                  ),
                  child: LayoutBuilder(
                    builder: (context, box) {
                      final slot = box.maxWidth / items.length;
                      return Stack(
                        children: [
                          AnimatedPositioned(
                            duration: reduceMotion ? Duration.zero : const Duration(milliseconds: 320),
                            curve: Curves.easeOutBack,
                            left: selectedIndex * slot + _inset,
                            top: _inset,
                            bottom: _inset,
                            width: slot - _inset * 2,
                            child: DecoratedBox(
                              decoration: BoxDecoration(
                                borderRadius: BorderRadius.circular(height / 2),
                                color: dark ? Colors.black.withValues(alpha: 0.42) : scheme.surface.withValues(alpha: 0.95),
                                boxShadow: dark ? null : [BoxShadow(color: Colors.black.withValues(alpha: 0.06), blurRadius: 6, offset: const Offset(0, 1))],
                              ),
                            ),
                          ),
                          Row(
                            children: [
                              for (var i = 0; i < items.length; i++)
                                Expanded(
                                  child: _Tab(item: items[i], selected: i == selectedIndex, onTap: () => onSelected(i)),
                                ),
                            ],
                          ),
                        ],
                      );
                    },
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _Tab extends StatelessWidget {
  const _Tab({required this.item, required this.selected, required this.onTap});
  final FloatingNavItem item;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final color = selected ? scheme.primary : scheme.onSurface;
    final reduceMotion = MediaQuery.disableAnimationsOf(context);
    return Semantics(
      selected: selected,
      button: true,
      label: item.label,
      excludeSemantics: true,
      child: InkResponse(
        onTap: onTap,
        containedInkWell: true,
        highlightShape: BoxShape.rectangle,
        customBorder: const StadiumBorder(),
        child: Column(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            AnimatedScale(
              scale: selected ? 1.08 : 1,
              duration: reduceMotion ? Duration.zero : const Duration(milliseconds: 200),
              child: Icon(selected ? item.selectedIcon : item.icon, color: color, size: 26),
            ),
            const SizedBox(height: 2),
            // The pill is a fixed 68 px, so the label follows the system text
            // size only as far as it still fits next to the icon.
            MediaQuery.withClampedTextScaling(
              maxScaleFactor: 1.3,
              child: Text(
                item.label,
                maxLines: 1,
                overflow: TextOverflow.fade,
                softWrap: false,
                style: TextStyle(color: color, fontSize: 12.5, fontWeight: selected ? FontWeight.w700 : FontWeight.w600, letterSpacing: 0.1),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
