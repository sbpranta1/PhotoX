import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:photox/widgets/floating_nav.dart';

const _items = [
  FloatingNavItem(label: 'Photos', icon: Icons.photo_outlined, selectedIcon: Icons.photo_rounded),
  FloatingNavItem(label: 'Search', icon: Icons.search_rounded, selectedIcon: Icons.manage_search_rounded),
  FloatingNavItem(label: 'Albums', icon: Icons.photo_album_outlined, selectedIcon: Icons.photo_album_rounded),
];

Widget _host(int selected, ValueChanged<int> onSelected, {MediaQueryData Function(MediaQueryData)? media}) => MaterialApp(
  // Adjusts the real test window instead of replacing it, so the bar still gets a size.
  builder: media == null ? null : (context, child) => MediaQuery(data: media(MediaQuery.of(context)), child: child!),
  home: Scaffold(
    extendBody: true,
    body: const SizedBox.expand(),
    bottomNavigationBar: FloatingNavBar(items: _items, selectedIndex: selected, onSelected: onSelected),
  ),
);

void main() {
  testWidgets('shows every tab, the selected one filled', (tester) async {
    await tester.pumpWidget(_host(1, (_) {}));
    for (final i in _items) {
      expect(find.text(i.label), findsOneWidget);
    }
    expect(find.byIcon(Icons.manage_search_rounded), findsOneWidget);
    expect(find.byIcon(Icons.photo_outlined), findsOneWidget);
  });

  testWidgets('tapping a tab reports its index', (tester) async {
    int? tapped;
    await tester.pumpWidget(_host(0, (i) => tapped = i));
    await tester.tap(find.text('Albums'));
    expect(tapped, 2);
  });

  testWidgets('a doubled system text size still fits the pill', (tester) async {
    await tester.pumpWidget(_host(0, (_) {}, media: (m) => m.copyWith(textScaler: const TextScaler.linear(2))));
    expect(tester.takeException(), isNull);
    expect(find.text('Albums'), findsOneWidget);
    // Clamped, so the label stays inside the 68 px bar instead of overflowing it.
    final label = tester.getRect(find.text('Albums'));
    expect(label.height, lessThan(FloatingNavBar.height / 2));
    expect(tester.getRect(find.byType(FloatingNavBar)).bottom, greaterThanOrEqualTo(label.bottom));
  });

  testWidgets('reduced motion turns the tab animations off', (tester) async {
    await tester.pumpWidget(_host(0, (_) {}, media: (m) => m.copyWith(disableAnimations: true)));
    final scale = tester.widgetList<AnimatedScale>(find.byType(AnimatedScale));
    expect(scale, isNotEmpty);
    expect(scale.every((w) => w.duration == Duration.zero), isTrue);
    expect(tester.widget<AnimatedPositioned>(find.byType(AnimatedPositioned)).duration, Duration.zero);
  });

  testWidgets('reserves at least its own height at the bottom', (tester) async {
    await tester.pumpWidget(_host(0, (_) {}));
    final bar = tester.getRect(find.byType(FloatingNavBar));
    // The Scaffold reserves the bar's height so content can scroll clear of it.
    expect(bar.height, greaterThanOrEqualTo(FloatingNavBar.height));
  });
}
