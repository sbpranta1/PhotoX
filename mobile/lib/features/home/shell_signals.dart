import 'package:flutter_riverpod/flutter_riverpod.dart';

/// Screens that want the bottom nav out of the way right now (a timeline in
/// selection mode shows its own action bar there). The shell hides the nav
/// while any owner is registered.
final navHiddenProvider = NotifierProvider<NavHidden, Set<Object>>(NavHidden.new);

class NavHidden extends Notifier<Set<Object>> {
  @override
  Set<Object> build() => const {};

  void set(Object owner, bool hidden) {
    if (state.contains(owner) == hidden) return;
    state = hidden ? {...state, owner} : ({...state}..remove(owner));
  }
}

/// Bumped when the current tab is tapped again: (tab index, tick). The tab's
/// main screen scrolls back to the top, like Google Photos.
final tabReselectProvider = NotifierProvider<TabReselect, (int, int)>(TabReselect.new);

class TabReselect extends Notifier<(int, int)> {
  @override
  (int, int) build() => (-1, 0);

  void reselect(int tab) => state = (tab, state.$2 + 1);
}
