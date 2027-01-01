import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:photox/widgets/floating_nav.dart';

const _items = [
  FloatingNavItem(label: 'Photos', icon: Icons.photo_outlined, selectedIcon: Icons.photo_rounded),
  FloatingNavItem(label: 'Collections', icon: Icons.photo_library_outlined, selectedIcon: Icons.photo_library_rounded),
  FloatingNavItem(label: 'Create', icon: Icons.auto_awesome_outlined, selectedIcon: Icons.auto_awesome_rounded),
];

Widget _host(int selected, ValueChanged<int> onSelected, {VoidCallback? onSearch, MediaQueryData Function(MediaQueryData)? media}) => MaterialApp(
  // Adjusts the real test window instead of replacing it, so the bar still gets a size.
  builder: media == null ? null : (context, child) => MediaQuery(data: media(MediaQuery.of(context)), child: child!),
  home: Scaffold(
    extendBody: true,
    body: const SizedBox.expand(),
    bottomNavigationBar: FloatingNavBar(items: _items, selectedIndex: selected, onSelected: onSelected, onSearch: onSearch),
  ),
);

void main() {
  testWidgets('labels every tab; only the selected one carries its icon', (tester) async {
    await tester.pumpWidget(_host(1, (_) {}));
    for (final i in _items) {
      expect(find.text(i.label), findsOneWidget);
    }
    expect(find.byIcon(Icons.photo_library_rounded), findsOneWidget);
    expect(find.byIcon(Icons.photo_rounded), findsNothing);
    expect(find.byIcon(Icons.auto_awesome_rounded), findsNothing);
  });

  testWidgets('tapping a tab reports its index', (tester) async {
    int? tapped;
    await tester.pumpWidget(_host(0, (i) => tapped = i));
    await tester.tap(find.text('Create'));
    expect(tapped, 2);
  });

  testWidgets('the round search button sits beside the pill', (tester) async {
    var searched = 0;
    await tester.pumpWidget(_host(0, (_) {}, onSearch: () => searched++));
    await tester.tap(find.byIcon(Icons.search_rounded));
    expect(searched, 1);
    final pill = tester.getRect(find.text('Create'));
    expect(tester.getRect(find.byIcon(Icons.search_rounded)).left, greaterThan(pill.right));
  });

  testWidgets('no search button unless asked for', (tester) async {
    await tester.pumpWidget(_host(0, (_) {}));
    expect(find.byIcon(Icons.search_rounded), findsNothing);
  });

  for (final width in [320.0, 412.0]) {
    testWidgets('a doubled system text size still fits on a ${width.toInt()} dp phone', (tester) async {
      tester.view.physicalSize = Size(width * 3, 900 * 3);
      tester.view.devicePixelRatio = 3;
      addTearDown(tester.view.reset);
      await tester.pumpWidget(
        _host(
          1,
          (_) {},
          onSearch: () {},
          media: (m) => m.copyWith(textScaler: const TextScaler.linear(2)),
        ),
      );
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      final bar = tester.getRect(find.byType(FloatingNavBar));
      for (final i in _items) {
        final r = tester.getRect(find.text(i.label));
        expect(r.left, greaterThanOrEqualTo(0));
        expect(r.right, lessThanOrEqualTo(width));
        expect(bar.bottom, greaterThanOrEqualTo(r.bottom));
      }
      expect(tester.getRect(find.byIcon(Icons.search_rounded)).right, lessThanOrEqualTo(width));
    });
  }

  testWidgets('reduced motion turns the tab animations off', (tester) async {
    await tester.pumpWidget(_host(0, (_) {}, media: (m) => m.copyWith(disableAnimations: true)));
    final boxes = tester.widgetList<AnimatedContainer>(find.byType(AnimatedContainer));
    expect(boxes, hasLength(_items.length));
    expect(boxes.every((w) => w.duration == Duration.zero), isTrue);
    expect(tester.widgetList<AnimatedSize>(find.byType(AnimatedSize)).every((w) => w.duration == Duration.zero), isTrue);
  });

  testWidgets('floats just above a 3-button nav bar, and the labels are regular weight', (tester) async {
    tester.view.physicalSize = const Size(412 * 3, 915 * 3);
    tester.view.devicePixelRatio = 3;
    tester.view.padding = const FakeViewPadding(bottom: 48 * 3);
    tester.view.viewPadding = const FakeViewPadding(bottom: 48 * 3);
    addTearDown(tester.view.reset);
    await tester.pumpWidget(_host(0, (_) {}, onSearch: () {}));
    final search = tester.getRect(find.byIcon(Icons.search_rounded));
    final circle = tester.getRect(find.ancestor(of: find.byIcon(Icons.search_rounded), matching: find.byType(SizedBox)).first);
    expect(circle.height, FloatingNavBar.height);
    expect(circle.bottom, 915 - 48 - 7);
    expect(search.center.dy, moreOrLessEquals(circle.center.dy, epsilon: 0.5));
    // The selected capsule fills the pill's height (less its inset), not just the label's.
    // Compared with the fitted row, since the wide test font makes the bar scale down.
    final capsule = tester.getRect(find.byType(AnimatedContainer).first);
    expect(capsule.height, moreOrLessEquals(tester.getRect(find.byType(FittedBox)).height, epsilon: 0.5));
    expect(capsule.height, greaterThan(tester.getRect(find.text('Photos')).height * 1.6));
    for (final i in _items) {
      expect(
        tester.widget<Text>(find.text(i.label)).style?.fontWeight ?? DefaultTextStyle.of(tester.element(find.text(i.label))).style.fontWeight,
        FontWeight.w400,
      );
    }
  });

  testWidgets('reserves at least its own height at the bottom', (tester) async {
    await tester.pumpWidget(_host(0, (_) {}));
    final bar = tester.getRect(find.byType(FloatingNavBar));
    // The Scaffold reserves the bar's height so content can scroll clear of it.
    expect(bar.height, greaterThanOrEqualTo(FloatingNavBar.height));
  });
}
