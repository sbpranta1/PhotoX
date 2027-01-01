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
                child: _Glass(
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

/// Frosted, softly shadowed shape shared by the pill and the search button.
class _Glass extends StatelessWidget {
  const _Glass({required this.radius, required this.child});
  final double radius;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final dark = scheme.brightness == Brightness.dark;
    final shape = BorderRadius.circular(radius);
    return DecoratedBox(
      decoration: BoxDecoration(
        borderRadius: shape,
        boxShadow: [
          BoxShadow(color: Colors.black.withValues(alpha: dark ? 0.5 : 0.16), blurRadius: 28, offset: const Offset(0, 10)),
          BoxShadow(color: Colors.black.withValues(alpha: dark ? 0.25 : 0.05), blurRadius: 3, offset: const Offset(0, 1)),
        ],
      ),
      child: ClipRRect(
        borderRadius: shape,
        child: BackdropFilter(
          filter: ImageFilter.blur(sigmaX: 24, sigmaY: 24),
          child: DecoratedBox(
            decoration: BoxDecoration(
              borderRadius: shape,
              // A faint top-lit gradient and a hairline edge make it read as glass.
              gradient: LinearGradient(
                begin: Alignment.topCenter,
                end: Alignment.bottomCenter,
                colors: [
                  Color.alphaBlend(Colors.white.withValues(alpha: dark ? 0.06 : 0.5), scheme.surfaceContainerHigh).withValues(alpha: dark ? 0.82 : 0.86),
                  scheme.surfaceContainerHigh.withValues(alpha: dark ? 0.86 : 0.9),
                ],
              ),
              border: Border.all(color: (dark ? Colors.white : Colors.black).withValues(alpha: dark ? 0.1 : 0.06)),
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
    final fg = selected ? scheme.onSecondaryContainer : scheme.onSurfaceVariant;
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
          padding: EdgeInsets.symmetric(horizontal: selected ? 18 : 16),
          decoration: ShapeDecoration(
            shape: const StadiumBorder(),
            color: selected ? scheme.secondaryContainer : scheme.secondaryContainer.withValues(alpha: 0),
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
        child: _Glass(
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
