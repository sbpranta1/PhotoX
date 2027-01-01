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

/// Google Photos' colours for the floating glass controls, taken from its
/// iOS app: a dark grey frosted fill, a navy capsule under the current tab,
/// light blue for the selected label and near-white for the rest.
class GlassColors {
  const GlassColors._(this.fill, this.capsule, this.selected, this.text, this.icon);
  final Color fill;
  final Color capsule;
  final Color selected;
  final Color text;
  final Color icon;

  static const _dark = GlassColors._(Color(0x9444464B), Color(0xFF214567), Color(0xFFC9E6FC), Color(0xFFE3E3E3), Color(0xFFFFFFFF));
  static const _light = GlassColors._(Color(0xB0F7F9FC), Color(0xFFD3E3FD), Color(0xFF041E49), Color(0xFF1F1F1F), Color(0xFF1F1F1F));

  static GlassColors of(BuildContext context) => Theme.of(context).colorScheme.brightness == Brightness.dark ? _dark : _light;
}

/// The system's bottom inset (3-button bar or gesture handle). Read from the
/// window as well, because a Scaffold body with a bottom bar has had it
/// removed from its MediaQuery.
double systemBottomInset(BuildContext context) {
  final view = View.maybeOf(context);
  final raw = view == null ? 0.0 : view.viewPadding.bottom / view.devicePixelRatio;
  return math.max(raw, MediaQuery.viewPaddingOf(context).bottom);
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

  // Google's measurements, in points: a 56 pill with the 40 capsule inset 8,
  // an equally tall round search button 8 to its right.
  static const height = 56.0;
  static const _inset = 8.0;
  static const _gap = 8.0;

  /// Gap from the bottom of the screen to the bottom of the bar: just above
  /// the system's nav buttons or gesture handle.
  static double bottomOffset(BuildContext context) {
    final inset = systemBottomInset(context);
    return inset > 0 ? inset + 7 : 12;
  }

  @override
  Widget build(BuildContext context) {
    final width = math.min(MediaQuery.sizeOf(context).width - 24, 560.0);
    return Padding(
      padding: EdgeInsets.only(bottom: bottomOffset(context)),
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
                          // The capsule fills the pill's height (40 of 56, as in
                          // Google's) instead of shrinking to the label.
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [for (var i = 0; i < items.length; i++) _Tab(item: items[i], selected: i == selectedIndex, onTap: () => onSelected(i))],
                        ),
                      ),
                    ),
                  ),
                ),
              ),
              if (onSearch != null) ...[const SizedBox(width: _gap), _SearchButton(onTap: onSearch!)],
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
/// Google Photos' glass: a blurred dark grey (light grey in light mode) that
/// lets the photos show through, with a faint light rim along the top.
class GlassSurface extends StatelessWidget {
  const GlassSurface({super.key, required this.radius, required this.child, this.shadow = true});
  final double radius;
  final Widget child;
  final bool shadow;

  @override
  Widget build(BuildContext context) {
    final dark = Theme.of(context).colorScheme.brightness == Brightness.dark;
    final fill = GlassColors.of(context).fill;
    final shape = BorderRadius.circular(radius);
    return DecoratedBox(
      decoration: BoxDecoration(
        borderRadius: shape,
        boxShadow: shadow
            ? [
                BoxShadow(
                  color: Colors.black.withValues(alpha: dark ? 0.16 : 0.06),
                  blurRadius: 12,
                  offset: const Offset(0, 2),
                ),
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
              color: fill,
              // The faint light rim along the top edge of Google's glass.
              border: Border(
                top: BorderSide(color: (dark ? Colors.white : Colors.black).withValues(alpha: dark ? 0.16 : 0.05), width: 0.7),
              ),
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
    final c = GlassColors.of(context);
    final reduceMotion = MediaQuery.disableAnimationsOf(context);
    final duration = reduceMotion ? Duration.zero : const Duration(milliseconds: 260);
    final fg = selected ? c.selected : c.text;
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
          padding: EdgeInsets.fromLTRB(selected ? 12 : 15, 0, selected ? 13 : 15, 0),
          decoration: ShapeDecoration(shape: const StadiumBorder(), color: selected ? c.capsule : c.capsule.withValues(alpha: 0)),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              // The icon slides in with the capsule, so only the current tab carries one.
              AnimatedSize(
                duration: duration,
                curve: Curves.easeOutCubic,
                child: selected
                    ? Padding(
                        padding: const EdgeInsets.only(right: 7),
                        child: Icon(item.selectedIcon, color: fg, size: 21),
                      )
                    : const SizedBox(height: 21),
              ),
              MediaQuery.withClampedTextScaling(
                maxScaleFactor: 1.3,
                child: AnimatedDefaultTextStyle(
                  duration: duration,
                  // Merged with the ambient style: a bare TextStyle here would drop
                  // the app font and fall back to the platform default.
                  style: DefaultTextStyle.of(context).style.merge(TextStyle(color: fg, fontSize: 14, fontWeight: FontWeight.w400, letterSpacing: 0)),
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
              child: Icon(Icons.search_rounded, size: 24, color: GlassColors.of(context).icon),
            ),
          ),
        ),
      ),
    );
  }
}
