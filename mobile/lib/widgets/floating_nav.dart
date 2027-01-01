import 'dart:math' as math;
import 'dart:ui' show ImageFilter;

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

/// One tab of a [FloatingNavBar].
class FloatingNavItem {
  const FloatingNavItem({required this.label, required this.icon, required this.selectedIcon});
  final String label;
  final IconData icon;
  final IconData selectedIcon;
}

/// The Google Photos style bottom bar: a frosted pill of text tabs where the
/// selected one grows a tinted capsule with its icon, and a separate round
/// glass search button next to it.
///
/// Use it as `Scaffold.bottomNavigationBar` with `extendBody: true`: the
/// Scaffold then adds its height to the body's bottom padding, so grids scroll
/// under the bar and their last row still clears it.
class FloatingNavBar extends StatelessWidget {
  const FloatingNavBar({super.key, required this.items, required this.selectedIndex, required this.onSelected, this.onSearch});

  final List<FloatingNavItem> items;
  final int selectedIndex;
  final ValueChanged<int> onSelected;

  /// Shows the round search button when set.
  final VoidCallback? onSearch;

  static const height = 62.0;
  static const _inset = 5.0;
  static const _gap = 10.0;

  @override
  Widget build(BuildContext context) {
    final safe = MediaQuery.paddingOf(context).bottom;
    final width = math.min(MediaQuery.sizeOf(context).width - 24, 560.0);
    return Padding(
      padding: EdgeInsets.only(bottom: math.max(safe, 10)),
      child: Center(
        heightFactor: 1,
        child: SizedBox(
          width: width,
          height: height,
          child: Row(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              Flexible(
                child: GlassSurface(
                  radius: height / 2,
                  child: Padding(
                    padding: const EdgeInsets.all(_inset),
                    // Shrinks as a whole on narrow phones or with big system text
                    // instead of clipping a label.
                    child: FittedBox(
                      fit: BoxFit.scaleDown,
                      child: SizedBox(
                        height: height - _inset * 2,
                        child: Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            for (var i = 0; i < items.length; i++)
                              _Tab(item: items[i], selected: i == selectedIndex, onTap: () => onSelected(i)),
                          ],
                        ),
                      ),
                    ),
                  ),
                ),
              ),
              if (onSearch != null) ...[
                const SizedBox(width: _gap),
                _SearchButton(onTap: onSearch!),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

/// Frosted, softly shadowed shape: the nav pill, the search button and the
/// timeline's floating month pill, menu button and selection bars.
///
/// Translucent enough that photos stay visible through it (Google Photos'
/// glass), with a hairline edge and a faint top light so it still reads as a
/// surface over a busy grid.
class GlassSurface extends StatelessWidget {
  const GlassSurface({super.key, required this.radius, required this.child, this.shadow = true});
  final double radius;
  final Widget child;
  final bool shadow;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final dark = scheme.brightness == Brightness.dark;
    final shape = BorderRadius.circular(radius);
    return DecoratedBox(
      decoration: BoxDecoration(
        borderRadius: shape,
        boxShadow: shadow
            ? [
                BoxShadow(color: Colors.black.withValues(alpha: dark ? 0.35 : 0.12), blurRadius: 24, offset: const Offset(0, 8)),
                BoxShadow(color: Colors.black.withValues(alpha: dark ? 0.2 : 0.04), blurRadius: 2, offset: const Offset(0, 1)),
              ]
            : null,
      ),
      child: ClipRRect(
        borderRadius: shape,
        child: BackdropFilter(
          filter: ImageFilter.blur(sigmaX: 30, sigmaY: 30),
          child: DecoratedBox(
            decoration: BoxDecoration(
              borderRadius: shape,
              gradient: LinearGradient(
                begin: Alignment.topCenter,
                end: Alignment.bottomCenter,
                colors: [
                  Color.alphaBlend(Colors.white.withValues(alpha: dark ? 0.08 : 0.45), scheme.surfaceContainerHigh).withValues(alpha: dark ? 0.6 : 0.68),
                  scheme.surfaceContainerHigh.withValues(alpha: dark ? 0.66 : 0.74),
                ],
              ),
              border: Border.all(color: (dark ? Colors.white : Colors.black).withValues(alpha: dark ? 0.12 : 0.06), width: 0.8),
            ),
            child: child,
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
    final reduceMotion = MediaQuery.disableAnimationsOf(context);
    final duration = reduceMotion ? Duration.zero : const Duration(milliseconds: 260);
    final dark = scheme.brightness == Brightness.dark;
    // Google's tint: the brand colour, faint enough for the glass to show through.
    final capsule = scheme.primary.withValues(alpha: dark ? 0.26 : 0.16);
    final fg = selected ? (dark ? Color.lerp(scheme.primary, Colors.white, 0.25)! : scheme.primary) : scheme.onSurface.withValues(alpha: 0.78);
    return Semantics(
      selected: selected,
      button: true,
      label: item.label,
      excludeSemantics: true,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: onTap,
        child: AnimatedContainer(
          duration: duration,
          curve: Curves.easeOutCubic,
          padding: EdgeInsets.symmetric(horizontal: selected ? 18 : 17),
          decoration: ShapeDecoration(
            shape: const StadiumBorder(),
            color: selected ? capsule : capsule.withValues(alpha: 0),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              // The icon slides in with the capsule, so only the current tab carries one.
              AnimatedSize(
                duration: duration,
                curve: Curves.easeOutCubic,
                child: selected
                    ? Padding(
                        padding: const EdgeInsets.only(right: 8),
                        child: Icon(item.selectedIcon, color: fg, size: 22),
                      )
                    : const SizedBox(height: 22),
              ),
              MediaQuery.withClampedTextScaling(
                maxScaleFactor: 1.3,
                child: AnimatedDefaultTextStyle(
                  duration: duration,
                  style: TextStyle(
                    color: fg,
                    fontSize: 15,
                    fontWeight: selected ? FontWeight.w700 : FontWeight.w600,
                    letterSpacing: -0.1,
                  ),
                  child: Text(item.label, maxLines: 1, softWrap: false),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _SearchButton extends StatelessWidget {
  const _SearchButton({required this.onTap});
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Semantics(
      button: true,
      label: 'Search',
      excludeSemantics: true,
      child: SizedBox.square(
        dimension: FloatingNavBar.height,
        child: GlassSurface(
          radius: FloatingNavBar.height / 2,
          child: Material(
            type: MaterialType.transparency,
            child: InkWell(
              customBorder: const CircleBorder(),
              onTap: () {
                HapticFeedback.selectionClick();
                onTap();
              },
              child: Icon(Icons.search_rounded, size: 26, color: scheme.onSurface),
            ),
          ),
        ),
      ),
    );
  }
}
