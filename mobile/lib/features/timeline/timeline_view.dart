import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/gestures.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../api/api_error.dart';
import '../../api/models.g.dart';
import '../../core/format.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/floating_nav.dart';
import '../../widgets/logo.dart';
import '../../widgets/px_image.dart';
import '../albums/album_picker.dart';
import '../albums/albums_controller.dart';
import '../home/home_shell.dart';
import '../home/shell_signals.dart';
import '../sharing/share_link_sheet.dart';
import '../viewer/viewer_screen.dart';
import 'layout.dart';
import 'scrubber.dart';
import 'timeline_controller.dart';
import 'timeline_parts.dart';

/// One selection-bar action.
typedef SelAction = ({IconData icon, String label, String action});

const _share = (icon: Icons.ios_share_rounded, label: 'Share link', action: 'share');
const _addTo = (icon: Icons.library_add_outlined, label: 'Add to album', action: 'album-add');

/// What can be done with a Duo partner's photos: they are read-only, but can be
/// kept in my own library (the file is shared, so it takes no extra space).
const partnerSelectionActions = [(icon: Icons.add_photo_alternate_outlined, label: 'Save to my library', action: 'duo-save')];

/// Selection actions for a view. The floating action bar shows the first
/// four and the rest under "More", so the order is the priority.
/// Actions other than bulk ones ('share', 'album-add', 'album-remove') are
/// handled by the timeline itself.
List<SelAction> selectionActionsFor(String view, {bool canEdit = true}) => switch (view) {
  // Links only carry photos you own, so an album viewer would always get an error.
  'album' => [if (canEdit) _share, _addTo, if (canEdit) (icon: Icons.playlist_remove_rounded, label: 'Remove from album', action: 'album-remove')],
  'trash' => const [
    (icon: Icons.restore_rounded, label: 'Restore', action: 'restore'),
    (icon: Icons.delete_forever_rounded, label: 'Delete forever', action: 'delete'),
  ],
  'archive' => const [
    (icon: Icons.unarchive_outlined, label: 'Unarchive', action: 'unarchive'),
    (icon: Icons.favorite_border_rounded, label: 'Favorite', action: 'favorite'),
    (icon: Icons.delete_outline_rounded, label: 'Move to trash', action: 'trash'),
    _addTo,
  ],
  'locked' => const [
    (icon: Icons.lock_open_rounded, label: 'Move out of Locked', action: 'unlock'),
    (icon: Icons.delete_forever_rounded, label: 'Delete forever', action: 'delete'),
  ],
  _ => const [
    _share,
    _addTo,
    (icon: Icons.delete_outline_rounded, label: 'Move to trash', action: 'trash'),
    (icon: Icons.favorite_border_rounded, label: 'Favorite', action: 'favorite'),
    (icon: Icons.archive_outlined, label: 'Archive', action: 'archive'),
    (icon: Icons.lock_outline_rounded, label: 'Move to Locked', action: 'lock'),
  ],
};

/// Pick mode: the grid only selects, and the bar shows [label] to finish.
typedef TimelinePick = ({String label, Future<void> Function(Set<String> ids) onDone});

/// The photo grid: justified rows grouped by month and day, with a scrubber,
/// pinch / ctrl+wheel zoom, long-press drag-select and a hero into the viewer.
///
/// Smoothness comes from three things: every row's extent is known before it
/// is built (no measuring while scrolling), months load lazily by count, and
/// the scroll position is re-anchored whenever extents change above you.
class TimelineView extends ConsumerStatefulWidget {
  const TimelineView({
    super.key,
    this.query = timelineMain,
    required this.title,
    this.showLogo = false,
    this.emptyIcon = Icons.photo_library_outlined,
    this.emptyTitle = 'No photos yet',
    this.emptyMessage = 'Photos you upload show up here, newest first.',
    this.leading,
    this.actions = const [],
    this.selectionActions,
    this.emptyAction,
    this.pick,
    this.pickMin = 1,
    this.pickMax,
    this.pickPhotosOnly = false,
    this.header,
    this.headerHeight = 0,
    this.keepHeaderWhenEmpty = false,
    this.floatingTop = false,
    this.reselectTab,
  });

  final TimelineQuery query;
  final String title;
  final bool showLogo;
  final IconData emptyIcon;
  final String emptyTitle;
  final String emptyMessage;
  final Widget? leading;

  /// Extra buttons in the title bar (before the account button).
  final List<Widget> actions;

  /// Overrides [selectionActionsFor] for this view.
  final List<SelAction>? selectionActions;
  final Widget? emptyAction;
  final TimelinePick? pick;

  /// In pick mode: how many photos the finish button needs, and the most
  /// that can be picked. With a max of one, a tap swaps the pick.
  final int pickMin;
  final int? pickMax;

  /// In pick mode: videos can't be picked (creations are made from photos).
  final bool pickPhotosOnly;

  /// Scrolls above the first month (the memories carousel on Photos). Its
  /// height has to be known up front, like every other row in the grid.
  final Widget? header;
  final double headerHeight;

  /// Show [header] over the empty state too (the Duo tabs must stay reachable).
  final bool keepHeaderWhenEmpty;

  /// Google Photos' top: no bar, just frosted controls floating over the
  /// grid (account and [actions] on the left, the current month in the
  /// middle, the grid menu on the right). Used by the Photos tab.
  final bool floatingTop;

  /// Tapping this bottom-nav tab again scrolls the grid back to the top.
  final int? reselectTab;

  @override
  ConsumerState<TimelineView> createState() => _TimelineViewState();
}

const _barH = 60.0;
const _zoomPref = 'px.zoom';
const _daysPref = 'px.grid.days';
const _featuresPref = 'px.grid.features';

/// Height of the floating month pill at the top (Google's is 36 pt).
const _pillH = 36.0;

/// The row of top controls and its round buttons (the ••• menu, close).
const _btnH = 40.0;

/// Height of the floating selection action bar; the nav's height, so the
/// grid's bottom padding is the same whichever of the two is showing.
const _actionBarH = FloatingNavBar.height;

/// The ids a month select-all covers.
Set<String> monthSelectionIds(List<TimelineAsset> assets) => {for (final a in assets) a.id};

/// The selection after a change from [prev] to [next], held to pick rules:
/// no videos when [isVideo] is given, and at most [max] photos (what was
/// already picked stays; with a max of one the new photo replaces the old).
/// Also returns a note to show when something was left out.
(Set<String>, String?) limitPick(Set<String> prev, Set<String> next, {int? max, bool Function(String id)? isVideo}) {
  var out = next;
  String? note;
  if (isVideo != null) {
    final videos = {
      for (final id in out.difference(prev))
        if (isVideo(id)) id,
    };
    if (videos.isNotEmpty) {
      out = out.difference(videos);
      note = 'Videos can\'t be used here, only photos';
    }
  }
  if (max != null && out.length > max) {
    final added = out.difference(prev);
    if (max == 1 && added.isNotEmpty) return ({added.last}, note);
    final kept = prev.intersection(out);
    out = {...kept.take(max), ...added.take(math.max(0, max - kept.length))};
    note = [?note, 'You can pick up to $max photos'].join('. ');
  }
  return (out, note);
}

/// The pick-mode title: a hint before anything is picked, then the count.
String pickTitle(int n, {int min = 1, int? max}) {
  if (max == null) return n == 0 ? 'Select photos' : '$n selected';
  if (n == 0) return max == 1 ? 'Select a photo' : (min == max ? 'Select $max photos' : 'Select $min to $max photos');
  return max == 1 ? '1 selected' : '$n of $max selected';
}

/// [ids] added to [selected], or taken out when all of them are in it already.
Set<String> toggleAll(Set<String> selected, Set<String> ids) => selected.containsAll(ids) ? selected.difference(ids) : {...selected, ...ids};

/// Short labels for the action bar, where a long one would not fit under its icon.
String shortActionLabel(SelAction a) => switch (a.action) {
  'share' => 'Share',
  'album-add' => 'Add to',
  'album-remove' => 'Remove',
  'duo-save' => 'Save',
  'trash' => 'Delete',
  'delete' => 'Delete',
  'lock' => 'Lock',
  'unlock' => 'Unlock',
  _ => a.label,
};

class _TimelineViewState extends ConsumerState<TimelineView> with SingleTickerProviderStateMixin {
  final _scroll = ScrollController();
  final _barShown = ValueNotifier(true);
  // Bumped after a new layout, so the month pill (built before the grid lays
  // out) catches up without waiting for a scroll.
  final _layoutTick = ValueNotifier(0);
  double _barDrift = 0;
  int _zoom = defaultZoom;
  // Grid preferences (the ••• menu). Dates off by default: Google's month
  // grid, where a day with one photo does not leave a mostly empty row.
  bool _showDays = false;
  bool _features = true;
  ZoomLevel get _level => zoomLevels[_zoom].withPrefs(days: _showDays, features: _features);
  bool _navHidden = false;
  late final NavHidden _nav;
  late final _zoomFx = AnimationController(vsync: this, duration: Px.medium, value: 1);

  TimelineLayout? _layout;
  Object? _layoutKey;
  // The data the layout was built from. Compared by identity: `version`
  // restarts at 0 when the provider rebuilds, so it cannot key the memo alone.
  TimelineData? _layoutData;
  // Placeholder key -> item index, so a placeholder keeps its State (and its
  // fetch timer) when months above it load and indices shift.
  Map<String, int> _phIndex = const {};
  final _monthCache = MonthLayoutCache();
  List<ScrubMark> _marks = const [];
  int? _decodeH;
  double? _pendingFocal;

  Set<String> _selected = {};
  bool get _picking => widget.pick != null;
  bool get _selecting => _picking || _selected.isNotEmpty;
  bool _pickBusy = false;

  // Drag-select. Anchor and last hit are asset ids, not flat indices, because
  // months loading mid-drag (auto-scroll) shift every index.
  String? _dragAnchor;
  String? _dragLast;
  bool _dragAdd = true;
  Set<String> _dragBase = {};
  Offset? _dragPos;
  Timer? _autoScroll;
  double _autoV = 0;
  double _viewH = 0, _topPad = 0, _bottomPad = 0;

  // Pinch.
  final _pointers = <int, Offset>{};
  double? _pinchBase;
  double _panZoomBase = 1;
  DateTime _lastZoom = DateTime(0);

  TimelineController get _ctrl => ref.read(timelineProvider(widget.query).notifier);

  @override
  void initState() {
    super.initState();
    _nav = ref.read(navHiddenProvider.notifier);
    SharedPreferences.getInstance()
        .then((p) {
          if (!mounted) return;
          final z = p.getInt(_zoomPref)?.clamp(0, zoomLevels.length - 1);
          final days = p.getBool(_daysPref) ?? _showDays;
          final features = p.getBool(_featuresPref) ?? _features;
          if ((z != null && z != _zoom) || days != _showDays || features != _features) {
            setState(() {
              _zoom = z ?? _zoom;
              _showDays = days;
              _features = features;
            });
          }
        })
        .catchError((_) {});
  }

  @override
  void dispose() {
    if (_navHidden) {
      // Not during unmount itself: providers may not change mid-build.
      final nav = _nav, owner = this;
      Future.microtask(() {
        try {
          nav.set(owner, false);
        } catch (_) {}
      });
    }
    _autoScroll?.cancel();
    _zoomFx.dispose();
    _scroll.dispose();
    _barShown.dispose();
    _layoutTick.dispose();
    super.dispose();
  }

  // ---- Layout and anchoring ---------------------------------------------

  TimelineLayout _ensureLayout(TimelineData d, double width) {
    final key = (width, _zoom, _showDays, _features, _topPad, _bottomPad, widget.headerHeight);
    final cur = _layout;
    if (cur != null && key == _layoutKey && identical(d, _layoutData)) return cur;
    final next = TimelineLayout.build(
      buckets: d.buckets,
      months: d.months,
      width: width,
      zoom: _level,
      top: _topPad + widget.headerHeight,
      bottom: _bottomPad,
      gap: Px.gridGap,
      cache: _monthCache,
    );
    _layout = next;
    _layoutKey = key;
    _layoutData = d;
    _phIndex = {
      for (var i = 0; i < next.items.length; i++)
        if (next.items[i].kind == ItemKind.placeholder) 'ph-${next.items[i].month}': i,
    };
    _marks = _yearMarks(next);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _layoutTick.value++;
    });
    _dragLast = null; // Indices moved; let the next drag update re-apply.
    final focal = _pendingFocal ?? 0;
    _pendingFocal = null;
    if (cur != null && _scroll.hasClients) {
      final pos = _scroll.position;
      final a = anchorAt(cur, pos.pixels + focal);
      final target = a == null ? null : resolveAnchor(next, a);
      if (target != null) _correct(target - focal);
    }
    return next;
  }

  List<ScrubMark> _yearMarks(TimelineLayout l) {
    final marks = <ScrubMark>[];
    var lastYear = -1;
    for (var i = 0; i < l.monthKeys.length; i++) {
      final y = yearOf(l.monthKeys[i]);
      if (y != lastYear) {
        marks.add((offset: l.monthStart[i] - _topPad, label: '$y'));
        lastYear = y;
      }
    }
    return marks;
  }

  /// Moves the scroll position without a visible jump. A running fling is
  /// re-launched from the corrected spot with the same velocity.
  void _correct(double target) {
    final pos = _scroll.position;
    // The new extent is not applied yet, so clamp against the new layout's
    // total rather than the old maxScrollExtent.
    final l = _layout;
    final max = l == null || !pos.hasViewportDimension ? double.infinity : math.max(0.0, l.total - pos.viewportDimension);
    target = target.clamp(0.0, max);
    if ((target - pos.pixels).abs() < 0.5) return;
    // ignore: invalid_use_of_protected_member, invalid_use_of_visible_for_testing_member
    final act = pos.activity;
    pos.correctPixels(target);
    if (act is BallisticScrollActivity && pos is ScrollPositionWithSingleContext) {
      final v = act.velocity;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (_scroll.hasClients && identical(_scroll.position, pos)) pos.goBallistic(v);
      });
    }
  }

  // ---- Zoom ----------------------------------------------------------------

  void _stepZoom(int dir, {double? focalY}) {
    final z = (_zoom + dir).clamp(0, zoomLevels.length - 1);
    if (z == _zoom) return;
    _lastZoom = DateTime.now();
    HapticFeedback.selectionClick();
    setState(() {
      _zoom = z;
      _pendingFocal = focalY;
    });
    _zoomFx.forward(from: 0);
    SharedPreferences.getInstance().then((p) => p.setInt(_zoomPref, z)).catchError((_) => false);
  }

  void _setZoom(int z) {
    if (z != _zoom) _stepZoom(z - _zoom);
  }

  void _setGridPref({bool? days, bool? features}) {
    HapticFeedback.selectionClick();
    setState(() {
      _showDays = days ?? _showDays;
      _features = features ?? _features;
    });
    _zoomFx.forward(from: 0);
    SharedPreferences.getInstance()
        .then((p) async {
          if (days != null) await p.setBool(_daysPref, days);
          if (features != null) await p.setBool(_featuresPref, features);
        })
        .catchError((_) {});
  }

  bool get _zoomCooling => DateTime.now().difference(_lastZoom) < const Duration(milliseconds: 220);

  double _pinchDist() {
    final ps = _pointers.values.toList();
    return (ps[0] - ps[1]).distance;
  }

  void _onPointerDown(PointerDownEvent e) {
    _pointers[e.pointer] = e.localPosition;
    if (_pointers.length == 2) _pinchBase = _pinchDist();
  }

  void _onPointerMove(PointerMoveEvent e) {
    if (!_pointers.containsKey(e.pointer)) return;
    _pointers[e.pointer] = e.localPosition;
    final base = _pinchBase;
    if (_pointers.length != 2 || base == null || base < 1) return;
    final r = _pinchDist() / base;
    final focal = (_pointers.values.first.dy + _pointers.values.last.dy) / 2;
    if (r > 1.3) {
      _stepZoom(1, focalY: focal);
      _pinchBase = _pinchDist();
    } else if (r < 0.77) {
      _stepZoom(-1, focalY: focal);
      _pinchBase = _pinchDist();
    }
  }

  void _onPointerUp(PointerEvent e) {
    _pointers.remove(e.pointer);
    if (_pointers.length < 2) _pinchBase = null;
  }

  bool get _ctrlDown {
    final k = HardwareKeyboard.instance;
    return k.isControlPressed || k.isMetaPressed;
  }

  void _onPointerSignal(PointerSignalEvent e) {
    if (e is PointerScrollEvent && _ctrlDown) {
      GestureBinding.instance.pointerSignalResolver.register(e, (ev) {
        final s = ev as PointerScrollEvent;
        if (_zoomCooling || s.scrollDelta.dy == 0) return;
        _stepZoom(s.scrollDelta.dy < 0 ? 1 : -1, focalY: s.localPosition.dy);
      });
    } else if (e is PointerScaleEvent) {
      GestureBinding.instance.pointerSignalResolver.register(e, (ev) {
        final s = ev as PointerScaleEvent;
        if (_zoomCooling || s.scale == 1) return;
        _stepZoom(s.scale > 1 ? 1 : -1, focalY: s.localPosition.dy);
      });
    }
  }

  // ---- Selection -------------------------------------------------------------

  void _toggle(String id) {
    HapticFeedback.selectionClick();
    _select(_selected.contains(id) ? ({..._selected}..remove(id)) : {..._selected, id});
  }

  /// Sets the selection, held to the pick rules when picking.
  void _select(Set<String> next) {
    final (kept, note) = limitPick(_selected, next, max: _picking ? widget.pickMax : null, isVideo: _picking && widget.pickPhotosOnly ? _isVideo : null);
    setState(() => _selected = kept);
    if (note != null && note != _pickNoteShown) {
      _pickNoteShown = note;
      ScaffoldMessenger.maybeOf(context)
        ?..hideCurrentSnackBar()
        ..showSnackBar(SnackBar(content: Text(note)));
    }
    if (note == null) _pickNoteShown = null;
  }

  String? _pickNoteShown;

  bool _isVideo(String id) {
    final l = _layout;
    final i = l?.flatIndex[id];
    return i != null && l!.flat[i].type == 'video';
  }

  void _clearSelection() => setState(() => _selected = {});

  int? _hit(Offset local) {
    final l = _layout;
    // Mid zoom flourish the grid is drawn scaled, so positions would be off.
    if (l == null || !_scroll.hasClients || _zoomFx.isAnimating) return null;
    return l.assetAt(local.dx, local.dy + _scroll.offset, gap: Px.gridGap);
  }

  void _onLongPressStart(LongPressStartDetails d) {
    final g = _hit(d.localPosition);
    final l = _layout;
    if (g == null || l == null || g >= l.flat.length) return;
    HapticFeedback.mediumImpact();
    _dragAnchor = l.flat[g].id;
    _dragLast = null;
    _dragAdd = !_selected.contains(l.flat[g].id);
    _dragBase = {..._selected};
    _dragPos = d.localPosition;
    _barShown.value = true;
    _applyDrag(g);
    // With a single pick, a long press just picks that photo; no range drag.
    if (_picking && widget.pickMax == 1) _dragAnchor = null;
  }

  /// A day or month header tap. When picking with a cap, the pick may hold
  /// only part of [ids]; then the tap clears them instead of adding again.
  Set<String> _pickToggle(Set<String> ids) =>
      _picking && widget.pickMax != null && _selected.intersection(ids).isNotEmpty ? _selected.difference(ids) : toggleAll(_selected, ids);

  void _onLongPressMove(LongPressMoveUpdateDetails d) {
    if (_dragAnchor == null) return;
    _dragPos = d.localPosition;
    _updateDrag();
    _maybeAutoScroll();
  }

  void _onLongPressEnd() {
    _dragAnchor = null;
    _autoScroll?.cancel();
    _autoScroll = null;
  }

  void _updateDrag() {
    final p = _dragPos;
    if (p == null) return;
    final g = _hit(p);
    if (g != null) _applyDrag(g);
  }

  void _applyDrag(int g) {
    final l = _layout;
    final anchorId = _dragAnchor;
    if (l == null || anchorId == null || g >= l.flat.length) return;
    final gid = l.flat[g].id;
    if (gid == _dragLast) return;
    final a = l.flatIndex[anchorId];
    if (a == null) {
      // The anchor photo is gone (refresh, trash elsewhere): end the drag.
      _onLongPressEnd();
      return;
    }
    _dragLast = gid;
    final lo = math.min(a, g), hi = math.max(a, g);
    final range = {for (var i = lo; i <= hi; i++) l.flat[i].id};
    _select(_dragAdd ? {..._dragBase, ...range} : _dragBase.difference(range));
  }

  void _maybeAutoScroll() {
    final y = _dragPos?.dy;
    if (y == null) return;
    const edge = 80.0;
    final topEdge = _topPad + edge, bottomEdge = _viewH - _bottomPad - edge;
    var v = 0.0;
    if (y < topEdge) v = -((topEdge - y) / edge).clamp(0.0, 1.5) * 22;
    if (y > bottomEdge) v = ((y - bottomEdge) / edge).clamp(0.0, 1.5) * 22;
    _autoV = v;
    if (v == 0) {
      _autoScroll?.cancel();
      _autoScroll = null;
      return;
    }
    _autoScroll ??= Timer.periodic(const Duration(milliseconds: 16), (_) {
      if (!_scroll.hasClients) return;
      final p = _scroll.position;
      final t = (p.pixels + _autoV).clamp(p.minScrollExtent, p.maxScrollExtent);
      if (t != p.pixels) {
        p.jumpTo(t);
        _updateDrag();
      }
    });
  }

  void _toggleDay(TimelineLayout l, int dayItem) {
    final (from, to) = l.dayRange(dayItem);
    final ids = {for (var i = from; i < to; i++) ...l.items[i].assets.map((a) => a.id)};
    HapticFeedback.selectionClick();
    _select(_pickToggle(ids));
  }

  /// Month under the top controls (an index into monthKeys), 0 above the first.
  int _monthInView(TimelineLayout l) {
    if (l.monthKeys.isEmpty) return -1;
    final y = (_scroll.hasClients ? _scroll.offset : 0.0) + _topPad + 1;
    return l.monthAt(y).clamp(0, l.monthKeys.length - 1);
  }

  /// Every photo of month [m] is selected (and there is at least one).
  bool _monthSelected(TimelineLayout l, int m) {
    if (!_selecting || m < 0 || m >= l.monthKeys.length) return false;
    final assets = ref.read(timelineProvider(widget.query)).value?.months[l.monthKeys[m]];
    return assets != null && assets.isNotEmpty && assets.every((a) => _selected.contains(a.id));
  }

  /// Selects the whole month (loading it first when needed), or unselects it
  /// when it already is. Starts selection mode from the grid, like Google's.
  Future<void> _toggleMonth(String month) async {
    var assets = ref.read(timelineProvider(widget.query)).value?.months[month];
    if (assets == null) {
      try {
        await _ctrl.loadMonth(month);
      } catch (_) {}
      if (!mounted) return;
      assets = ref.read(timelineProvider(widget.query)).value?.months[month];
      if (assets == null) {
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text("Couldn't load this month. Try again.")));
        return;
      }
    }
    if (assets.isEmpty) return;
    final ids = monthSelectionIds(assets);
    HapticFeedback.selectionClick();
    _select(_pickToggle(ids));
  }

  Future<void> _run(SelAction a) async {
    var action = a.action;
    final ids = {..._selected};
    final l = _layout;
    switch (action) {
      case 'share':
        await showShareLinkSheet(context, assetIds: ids.toList());
        return;
      case 'album-add':
        final router = GoRouter.maybeOf(context);
        final album = await addToAlbum(
          context,
          ids,
          excludeAlbumId: widget.query.albumId,
          onView: router == null ? null : (a) => router.push('/albums/${a.id}'),
        );
        if (album != null && mounted) _clearSelection();
        return;
      case 'duo-save':
        _clearSelection();
        final messenger = ScaffoldMessenger.of(context);
        try {
          final r = await ref.read(apiProvider).postDuoSave(body: DuoSaveRequest(ids: ids.toList()));
          final n = r.saved.length;
          messenger.showSnackBar(SnackBar(content: Text(n == 0 ? 'Already in your library' : '${itemCount(n)} saved to your library'), persist: false));
        } catch (e) {
          messenger.showSnackBar(SnackBar(content: Text(ApiError.from(e).message)));
        }
        return;
      case 'album-remove':
        final id = widget.query.albumId;
        if (id == null) return;
        _clearSelection();
        final messenger = ScaffoldMessenger.of(context);
        final albums = ref.read(albumsProvider.notifier);
        try {
          final n = await albums.removeAssets(id, ids);
          messenger.showSnackBar(
            SnackBar(
              content: Text('${itemCount(n)} removed from album'),
              persist: false,
              action: SnackBarAction(label: 'Undo', onPressed: () => albums.addAssets(id, ids).catchError((_) => 0)),
            ),
          );
        } catch (e) {
          messenger.showSnackBar(SnackBar(content: Text(ApiError.from(e).message)));
        }
        return;
    }
    if (action == 'favorite' && l != null) {
      final picked = l.flat.where((x) => ids.contains(x.id));
      if (picked.isNotEmpty && picked.every((x) => x.isFavorite)) action = 'unfavorite';
    }
    if (action == 'delete') {
      if (!mounted) return;
      final ok = await confirmDeleteForever(context, ids.length);
      if (!ok) return;
    }
    _clearSelection();
    if (!mounted) return;
    final messenger = ScaffoldMessenger.of(context);
    try {
      final n = await _ctrl.bulk(ids, action);
      // Locking takes photos out of albums on the server, so counts and covers change.
      if (action == 'lock' || action == 'unlock') ref.read(albumsProvider.notifier).refresh().catchError((_) {});
      final undo = switch (action) {
        'trash' => 'restore',
        'archive' => 'unarchive',
        'favorite' => 'unfavorite',
        'lock' => 'unlock',
        _ => null,
      };
      messenger.showSnackBar(
        SnackBar(
          content: Text('$n ${n == 1 ? 'item' : 'items'} ${bulkVerb(action)}'),
          persist: false,
          action: undo == null ? null : SnackBarAction(label: 'Undo', onPressed: () => _ctrl.bulk(ids, undo).then((_) => _ctrl.refresh()).catchError((_) {})),
        ),
      );
    } catch (e) {
      messenger.showSnackBar(SnackBar(content: Text(ApiError.from(e).message)));
    }
  }

  void _open(TimelineAsset a) {
    if (_selecting) return _toggle(a.id);
    openViewer(context, query: widget.query, assetId: a.id, onShow: _ensureVisible);
  }

  /// Keeps the photo shown in the viewer on screen behind it, so closing the
  /// viewer flies the hero back into the right tile.
  void _ensureVisible(String id) {
    final l = _layout;
    final d = ref.read(timelineProvider(widget.query)).value;
    if (l == null || d == null || !_scroll.hasClients) return;
    // Find the month first (O(1) + log), then scan only that month's rows.
    final g = d.indexOf[id];
    final month = g == null ? null : d.monthOfIndex(g);
    final m = month == null ? null : l.monthIndex[month];
    if (m == null) return;
    for (var i = l.monthFirstItem[m]; i < l.items.length && l.items[i].monthIndex == m; i++) {
      final it = l.items[i];
      if (it.kind != ItemKind.row || !it.assets.any((a) => a.id == id)) continue;
      final top = l.starts[i], bottom = top + it.extent;
      final p = _scroll.position;
      if (top < p.pixels + _topPad || bottom > p.pixels + _viewH - _bottomPad) {
        p.jumpTo((top - (_viewH - it.extent) / 2).clamp(p.minScrollExtent, p.maxScrollExtent));
      }
      return;
    }
  }

  // ---- Build -------------------------------------------------------------------

  @override
  Widget build(BuildContext context) {
    final async = ref.watch(timelineProvider(widget.query));
    final media = MediaQuery.of(context);
    final wide = media.size.width >= 840;
    _topPad = media.padding.top + _barH;
    _bottomPad = media.padding.bottom + Px.s4;
    final actionBar = _selecting && !_picking;
    // Room for the action bar where no nav reserves it (pushed screens, tablets).
    if (actionBar) _bottomPad = math.max(_bottomPad, FloatingNavBar.bottomOffset(context) + _actionBarH + Px.s4);
    _syncNav(actionBar && TickerMode.valuesOf(context).enabled);
    if (widget.reselectTab != null) {
      ref.listen(tabReselectProvider, (_, next) {
        if (next.$1 == widget.reselectTab && _scroll.hasClients && !_selecting) {
          _scroll.animateTo(0, duration: const Duration(milliseconds: 420), curve: Px.emphasizedDecel);
        }
      });
    }

    final Widget body;
    if (async.hasValue) {
      final d = async.requireValue;
      body = d.buckets.isEmpty ? _empty(context) : _grid(context, d);
    } else if (async.hasError) {
      body = _error(context, async.error!);
    } else {
      body = TimelineSkeleton(top: _topPad, target: scaledTarget(zoomLevels[_zoom], media.size.width));
    }

    return PopScope(
      canPop: _selected.isEmpty || _picking,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) _clearSelection();
      },
      child: CallbackShortcuts(
        bindings: {
          const SingleActivator(LogicalKeyboardKey.escape): _clearSelection,
          const SingleActivator(LogicalKeyboardKey.equal, control: true): () => _stepZoom(1),
          const SingleActivator(LogicalKeyboardKey.minus, control: true): () => _stepZoom(-1),
        },
        child: Focus(
          autofocus: true,
          child: Stack(
            children: [
              // A picker shares tiles (and hero tags) with the Photos tab
              // under it; heroes off keeps them from flying on push.
              Positioned.fill(child: _picking ? HeroMode(enabled: false, child: body) : body),
              if (widget.floatingTop || _selecting) const Positioned(left: 0, right: 0, top: 0, child: _TopScrim()),
              Positioned(left: 0, right: 0, top: 0, child: _topBar(context, wide)),
              Positioned(left: 0, right: 0, bottom: 0, child: _actionBar(context, actionBar)),
            ],
          ),
        ),
      ),
    );
  }

  /// Hides the shell's nav while this timeline's action bar is up (and only
  /// while its tab is the one showing).
  void _syncNav(bool hide) {
    if (hide == _navHidden) return;
    _navHidden = hide;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted && _navHidden == hide) _nav.set(this, hide);
    });
  }

  Widget _grid(BuildContext context, TimelineData d) {
    return LayoutBuilder(
      builder: (context, box) {
        _viewH = box.maxHeight;
        final l = _ensureLayout(d, box.maxWidth);
        final marks = _marks;
        _decodeH = gridThumbDecodeHeight = thumbDecodeHeightFor(scaledTarget(zoomLevels[_zoom], box.maxWidth), MediaQuery.devicePixelRatioOf(context));

        final list = CustomScrollView(
          controller: _scroll,
          physics: const _ZoomAwarePhysics(),
          scrollCacheExtent: ScrollCacheExtent.pixels(1400),
          slivers: [
            SliverVariedExtentList.builder(
              itemCount: l.items.length,
              itemExtentBuilder: (i, _) => i < l.items.length ? l.items[i].extent : null,
              itemBuilder: (context, i) => _item(context, l, i, d),
              findChildIndexCallback: (key) => key is ValueKey<String> ? _phIndex[key.value] : null,
            ),
          ],
        );

        return Stack(
          children: [
            Positioned.fill(
              child: Listener(
                onPointerDown: _onPointerDown,
                onPointerMove: _onPointerMove,
                onPointerUp: _onPointerUp,
                onPointerCancel: _onPointerUp,
                onPointerSignal: _onPointerSignal,
                onPointerPanZoomStart: (_) => _panZoomBase = 1,
                onPointerPanZoomUpdate: (e) {
                  if (_zoomCooling) return;
                  final r = e.scale / _panZoomBase;
                  if (r > 1.25 || r < 0.8) {
                    _stepZoom(r > 1 ? 1 : -1, focalY: e.localPosition.dy);
                    _panZoomBase = e.scale;
                  }
                },
                child: GestureDetector(
                  onLongPressStart: _onLongPressStart,
                  onLongPressMoveUpdate: _onLongPressMove,
                  onLongPressEnd: (_) => _onLongPressEnd(),
                  onLongPressCancel: _onLongPressEnd,
                  child: NotificationListener<ScrollUpdateNotification>(
                    // Scroll deltas (not UserScrollNotification) so touch, mouse wheel and trackpad all
                    // hide the bar; a small dead zone keeps it from flickering on tiny reversals.
                    onNotification: (n) {
                      if (n.metrics.axis != Axis.vertical || widget.floatingTop) return false;
                      final d = n.scrollDelta ?? 0;
                      if (n.metrics.pixels <= _topPad) {
                        _barDrift = 0;
                        _barShown.value = true;
                        return false;
                      }
                      _barDrift = (d.sign == _barDrift.sign ? _barDrift : 0) + d;
                      if (_barDrift > 24 && !_selecting) {
                        _barShown.value = false;
                      } else if (_barDrift < -24) {
                        _barShown.value = true;
                      }
                      return false;
                    },
                    child: RefreshIndicator(
                      edgeOffset: _topPad,
                      onRefresh: () => _ctrl.refresh().catchError((_) {}),
                      // Driven by a controller, not a keyed tween: a key change
                      // would remount the Scrollable and reset it to offset 0.
                      child: AnimatedBuilder(
                        animation: _zoomFx,
                        builder: (context, child) {
                          final v = Px.emphasizedDecel.transform(_zoomFx.value);
                          return Opacity(
                            opacity: 0.55 + 0.45 * v,
                            child: Transform.scale(scale: 0.97 + 0.03 * v, child: child),
                          );
                        },
                        child: list,
                      ),
                    ),
                  ),
                ),
              ),
            ),
            Positioned.fill(
              child: TimelineScrubber(
                controller: _scroll,
                top: _topPad,
                bottom: _bottomPad,
                marks: marks,
                labelAt: (offset) {
                  final m = l.monthAt(offset + _topPad + widget.headerHeight);
                  if (l.monthKeys.isEmpty) return '';
                  return monthYear(l.monthKeys[m < 0 ? 0 : m]);
                },
              ),
            ),
          ],
        );
      },
    );
  }

  Widget _item(BuildContext context, TimelineLayout l, int i, TimelineData d) {
    final it = l.items[i];
    switch (it.kind) {
      case ItemKind.spacer:
        // The top spacer holds the title bar's room, and the header under it.
        if (i == 0 && widget.header != null) {
          return Padding(
            padding: EdgeInsets.only(top: _topPad),
            child: widget.header,
          );
        }
        return const SizedBox.shrink();
      case ItemKind.month:
        return MonthHeader(
          title: monthTitle(it.month),
          selecting: _selecting,
          allSelected: _monthSelected(l, it.monthIndex),
          onToggle: () => _toggleMonth(it.month),
        );
      case ItemKind.day:
        final (from, to) = l.dayRange(i);
        var all = _selecting;
        for (var k = from; all && k < to; k++) {
          all = l.items[k].assets.every((a) => _selected.contains(a.id));
        }
        return DayHeader(title: dayTitle(it.day!), selecting: _selecting, allSelected: all, onToggle: () => _toggleDay(l, i));
      case ItemKind.placeholder:
        return MonthPlaceholder(
          key: ValueKey('ph-${it.month}'),
          title: monthTitle(it.month),
          target: scaledTarget(zoomLevels[_zoom], MediaQuery.sizeOf(context).width),
          failed: d.failed.contains(it.month),
          onNeed: () => _ctrl.loadMonth(it.month),
        );
      case ItemKind.row:
        final row = it.row!;
        final rects = row.rects(Px.gridGap);
        final dpr = MediaQuery.devicePixelRatioOf(context);
        final children = <Widget>[];
        for (var k = 0; k < it.assets.length; k++) {
          final a = it.assets[k];
          final r = rects[k];
          final big = k == row.big;
          children.add(
            Positioned.fromRect(
              rect: r,
              child: TimelineTile(
                key: ValueKey(a.id),
                asset: a,
                heroTag: viewerHeroTag(widget.query, a.id),
                selecting: _selecting,
                selected: _selected.contains(a.id),
                small: r.height < 90,
                feature: big,
                // A 2x2 tile needs a sharper decode than the grid's usual one.
                decodeHeight: big ? thumbDecodeHeightFor(r.height, dpr) : _decodeH,
                onTap: () => _open(a),
              ),
            ),
          );
        }
        return Stack(clipBehavior: Clip.none, children: children);
    }
  }

  Widget _topBar(BuildContext context, bool wide) {
    final Widget content;
    if (_selecting) {
      content = _selectionTop(context);
    } else if (widget.floatingTop) {
      content = _floatingTop(context);
    } else {
      content = _classicBar(context, wide);
    }
    return AnimatedSwitcher(
      duration: Px.fast,
      switchInCurve: Px.emphasizedDecel,
      transitionBuilder: (c, a) => FadeTransition(
        opacity: a,
        child: SlideTransition(
          position: Tween(begin: const Offset(0, -0.15), end: Offset.zero).animate(a),
          child: c,
        ),
      ),
      child: content,
    );
  }

  /// Row of floating pills just under the status bar.
  Widget _pillRow(BuildContext context, {required Key key, required List<Widget> children, bool spread = false}) => Padding(
    key: key,
    padding: EdgeInsets.fromLTRB(Px.s2, MediaQuery.paddingOf(context).top + 5, Px.s2, 0),
    child: SizedBox(
      height: _btnH,
      child: Row(mainAxisAlignment: spread ? MainAxisAlignment.spaceBetween : MainAxisAlignment.start, children: children),
    ),
  );

  /// Photos, as in Google's app: only the month in view, centred, and the
  /// ••• grid menu (which also holds the account and backup status).
  Widget _floatingTop(BuildContext context) => _pillRow(
    context,
    key: const ValueKey('float'),
    children: [
      // Balances the ••• button so the month pill sits in the true centre.
      const SizedBox(width: _btnH + Px.s2),
      Expanded(child: Center(child: _monthPill(context))),
      const SizedBox(width: Px.s2),
      _GlassIconButton(key: const ValueKey('grid-menu'), icon: Icons.more_horiz_rounded, tooltip: 'Grid options', onTap: () => _showGridMenu(context)),
    ],
  );

  /// Selecting: close and count on the left; the month select-all (or the
  /// pick button) on the right. The actions live in the bar at the bottom.
  Widget _selectionTop(BuildContext context) {
    final c = GlassColors.of(context);
    final n = _selected.length;
    final p = widget.pick;
    return _pillRow(
      context,
      key: const ValueKey('sel'),
      spread: true,
      children: [
        Flexible(
          child: GlassSurface(
            radius: _btnH / 2,
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                _RoundIcon(
                  icon: Icons.close_rounded,
                  tooltip: _picking ? 'Cancel' : 'Clear selection',
                  onTap: _picking ? () => Navigator.maybePop(context) : _clearSelection,
                ),
                Flexible(
                  child: Padding(
                    padding: const EdgeInsets.only(right: Px.s4),
                    child: Text(
                      pickTitle(n, min: widget.pickMin, max: _picking ? widget.pickMax : null),
                      maxLines: 1,
                      softWrap: false,
                      overflow: TextOverflow.fade,
                      style: TextStyle(fontSize: 15, fontWeight: FontWeight.w400, color: c.text),
                    ),
                  ),
                ),
              ],
            ),
          ),
        ),
        const SizedBox(width: Px.s2),
        if (p != null)
          FilledButton(
            style: FilledButton.styleFrom(minimumSize: const Size(0, _btnH), tapTargetSize: MaterialTapTargetSize.shrinkWrap, shape: const StadiumBorder()),
            onPressed: n < math.max(1, widget.pickMin) || _pickBusy
                ? null
                : () async {
                    setState(() => _pickBusy = true);
                    try {
                      await p.onDone({..._selected});
                    } finally {
                      if (mounted) setState(() => _pickBusy = false);
                    }
                  },
            child: _pickBusy ? const SizedBox.square(dimension: 18, child: CircularProgressIndicator(strokeWidth: 2)) : Text(p.label),
          )
        else
          _monthPill(context),
      ],
    );
  }

  /// The month under the top controls. Tapping it selects every photo of
  /// that month (tap again to unselect them).
  Widget _monthPill(BuildContext context) {
    final c = GlassColors.of(context);
    return ListenableBuilder(
      listenable: Listenable.merge([_scroll, _layoutTick]),
      builder: (context, _) {
        final l = _layout;
        final m = l == null ? -1 : _monthInView(l);
        if (l == null || m < 0) return const SizedBox.shrink();
        final month = l.monthKeys[m];
        final title = monthTitle(month);
        final all = _monthSelected(l, m);
        return Semantics(
          button: true,
          label: title,
          hint: all ? 'Unselect all of $title' : 'Select all of $title',
          excludeSemantics: true,
          child: GlassSurface(
            key: const ValueKey('month-pill'),
            radius: _pillH / 2,
            child: Material(
              type: MaterialType.transparency,
              child: InkWell(
                customBorder: const StadiumBorder(),
                onTap: () => _toggleMonth(month),
                child: Container(
                  height: _pillH,
                  padding: EdgeInsets.fromLTRB(_selecting ? 8 : 19, 0, 19, 0),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      if (_selecting) ...[SelectCheck(selected: all, size: 20, onSurface: true), const SizedBox(width: Px.s2)],
                      Flexible(
                        child: MediaQuery.withClampedTextScaling(
                          maxScaleFactor: 1.3,
                          child: AnimatedSwitcher(
                            duration: Px.fast,
                            child: Text(
                              title,
                              key: ValueKey(title),
                              maxLines: 1,
                              softWrap: false,
                              overflow: TextOverflow.fade,
                              style: TextStyle(fontSize: 14, fontWeight: FontWeight.w400, color: c.text),
                            ),
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        );
      },
    );
  }

  /// Albums, trash and the other collections: a title bar that hides on scroll.
  Widget _classicBar(BuildContext context, bool wide) {
    final t = Theme.of(context).textTheme;
    final top = MediaQuery.paddingOf(context).top;
    final content = Row(
      children: [
        const SizedBox(width: Px.s2),
        ?widget.leading,
        if (widget.leading == null) const SizedBox(width: Px.s2),
        if (widget.showLogo && !wide) ...[const PxLogo(size: 26), const SizedBox(width: Px.s3)],
        Expanded(
          child: Text(
            widget.title,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: t.titleLarge?.copyWith(fontWeight: FontWeight.w700, letterSpacing: -0.3),
          ),
        ),
        if (wide) ...[
          IconButton(tooltip: 'Smaller (Ctrl -)', onPressed: _zoom > 0 ? () => _stepZoom(-1) : null, icon: const Icon(Icons.zoom_out_rounded)),
          IconButton(tooltip: 'Larger (Ctrl +)', onPressed: _zoom < zoomLevels.length - 1 ? () => _stepZoom(1) : null, icon: const Icon(Icons.zoom_in_rounded)),
        ],
        ...widget.actions,
        if (!wide && widget.leading == null) const AccountButton(),
        const SizedBox(width: Px.s3),
      ],
    );
    return ValueListenableBuilder<bool>(
      key: const ValueKey('title'),
      valueListenable: _barShown,
      builder: (context, shown, child) =>
          AnimatedSlide(offset: shown ? Offset.zero : const Offset(0, -1), duration: Px.medium, curve: Px.emphasized, child: child),
      child: GlassBar(
        top: false,
        child: Container(
          padding: EdgeInsets.only(top: top),
          height: top + _barH,
          child: content,
        ),
      ),
    );
  }

  /// Floating frosted bar of selection actions, where the nav normally sits.
  Widget _actionBar(BuildContext context, bool show) {
    final media = MediaQuery.of(context);
    final reduceMotion = media.disableAnimations;
    final acts = widget.selectionActions ?? selectionActionsFor(widget.query.view);
    final shown = acts.length > 5 ? acts.take(4).toList() : acts;
    final more = acts.length > 5 ? acts.skip(4).toList() : const <SelAction>[];
    final l = _layout;
    // The heart reads as "unfavorite" when every selected photo has one already.
    final allFav = show && l != null && _selected.isNotEmpty && _selected.every((id) => l.flatIndex[id] != null && l.flat[l.flatIndex[id]!].isFavorite);
    return IgnorePointer(
      ignoring: !show,
      child: AnimatedSlide(
        offset: show ? Offset.zero : const Offset(0, 1.4),
        duration: reduceMotion ? Duration.zero : Px.medium,
        curve: Px.emphasized,
        child: AnimatedOpacity(
          opacity: show ? 1 : 0,
          duration: reduceMotion ? Duration.zero : Px.fast,
          child: Padding(
            padding: EdgeInsets.only(bottom: FloatingNavBar.bottomOffset(context)),
            child: Center(
              heightFactor: 1,
              child: SizedBox(
                key: const ValueKey('action-bar'),
                width: math.min(media.size.width - 24, 560),
                height: _actionBarH,
                child: GlassSurface(
                  radius: _actionBarH / 2,
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 6),
                    child: Row(
                      children: [
                        for (final a in shown)
                          Expanded(
                            child: _ActionButton(
                              icon: a.action == 'favorite' && allFav ? Icons.favorite_rounded : a.icon,
                              label: a.action == 'favorite' && allFav ? 'Unfavorite' : shortActionLabel(a),
                              tooltip: a.label,
                              onTap: () => _run(a),
                            ),
                          ),
                        if (more.isNotEmpty)
                          Expanded(
                            child: _ActionButton(icon: Icons.more_horiz_rounded, label: 'More', tooltip: 'More', onTap: () => _moreActions(context, more)),
                          ),
                      ],
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  Future<void> _moreActions(BuildContext context, List<SelAction> more) async {
    final picked = await showModalBottomSheet<SelAction>(
      context: context,
      useRootNavigator: true,
      showDragHandle: true,
      builder: (c) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            for (final a in more) ListTile(leading: Icon(a.icon), title: Text(a.label), onTap: () => Navigator.pop(c, a)),
            const SizedBox(height: Px.s2),
          ],
        ),
      ),
    );
    if (picked != null && mounted) await _run(picked);
  }

  /// Google's "Personalize your grid" menu: dates, feature tiles, and the
  /// grid size (the same levels pinch-zoom steps through).
  Future<void> _showGridMenu(BuildContext context) {
    // Just under the ••• button it grows from (the row is top + 5, 40 tall).
    final top = MediaQuery.paddingOf(context).top + (widget.floatingTop ? 5 + _btnH + Px.s2 : _barH);
    return showGeneralDialog<void>(
      context: context,
      useRootNavigator: true,
      barrierDismissible: true,
      barrierLabel: 'Close grid options',
      barrierColor: Colors.black.withValues(alpha: 0.12),
      transitionDuration: Px.medium,
      transitionBuilder: (c, a, _, child) {
        final v = Px.emphasizedDecel.transform(a.value);
        return Opacity(
          opacity: v,
          child: Transform.scale(scale: 0.92 + 0.08 * v, alignment: Alignment.topRight, child: child),
        );
      },
      pageBuilder: (c, _, _) => Align(
        alignment: Alignment.topRight,
        child: Padding(
          padding: EdgeInsets.fromLTRB(Px.s3, top, Px.s3, math.max(MediaQuery.viewPaddingOf(c).bottom, Px.s3)),
          child: StatefulBuilder(
            // Rebuilt after each change so the menu mirrors the grid behind it.
            builder: (c, rebuild) => GridMenu(
              header: widget.floatingTop ? _MenuAccount(actions: widget.actions) : null,
              zoom: _zoom,
              showDays: _showDays,
              features: _features,
              onZoom: (z) {
                _setZoom(z);
                rebuild(() {});
              },
              onShowDays: (v) {
                _setGridPref(days: v);
                rebuild(() {});
              },
              onFeatures: (v) {
                _setGridPref(features: v);
                rebuild(() {});
              },
            ),
          ),
        ),
      ),
    );
  }

  Widget _empty(BuildContext context) {
    return RefreshIndicator(
      edgeOffset: _topPad,
      onRefresh: () => _ctrl.refresh().catchError((_) {}),
      child: CustomScrollView(
        physics: const AlwaysScrollableScrollPhysics(),
        slivers: [
          if (widget.keepHeaderWhenEmpty && widget.header != null)
            SliverToBoxAdapter(
              child: Padding(
                padding: EdgeInsets.only(top: _topPad),
                child: SizedBox(height: widget.headerHeight, child: widget.header),
              ),
            ),
          SliverFillRemaining(
            hasScrollBody: false,
            child: EmptyState(icon: widget.emptyIcon, title: widget.emptyTitle, message: widget.emptyMessage, action: widget.emptyAction),
          ),
        ],
      ),
    );
  }

  Widget _error(BuildContext context, Object e) => EmptyState(
    icon: Icons.cloud_off_rounded,
    title: "Couldn't load your photos",
    message: ApiError.from(e).message,
    action: FilledButton.tonalIcon(
      onPressed: () => ref.invalidate(timelineProvider(widget.query)),
      icon: const Icon(Icons.refresh_rounded),
      label: const Text('Try again'),
    ),
  );
}

/// Lets ctrl+wheel reach the zoom handler instead of scrolling the grid.
class _ZoomAwarePhysics extends ScrollPhysics {
  const _ZoomAwarePhysics({super.parent});

  @override
  _ZoomAwarePhysics applyTo(ScrollPhysics? ancestor) => _ZoomAwarePhysics(parent: buildParent(ancestor));

  @override
  bool shouldAcceptUserOffset(ScrollMetrics position) {
    final k = HardwareKeyboard.instance;
    if (k.isControlPressed || k.isMetaPressed) return false;
    return super.shouldAcceptUserOffset(position);
  }
}

/// Google's fade under the status bar: dark behind the clock, gone by the
/// top of the pills, so the pills themselves sit on the photos.
class _TopScrim extends StatelessWidget {
  const _TopScrim();

  @override
  Widget build(BuildContext context) {
    final surface = Theme.of(context).colorScheme.surface;
    return IgnorePointer(
      child: Container(
        height: MediaQuery.paddingOf(context).top + 8,
        decoration: BoxDecoration(
          gradient: LinearGradient(
            begin: Alignment.topCenter,
            end: Alignment.bottomCenter,
            colors: [surface.withValues(alpha: 0.8), surface.withValues(alpha: 0.5), surface.withValues(alpha: 0)],
            stops: const [0, 0.5, 1],
          ),
        ),
      ),
    );
  }
}

/// Plain round icon button (inside a glass pill).
class _RoundIcon extends StatelessWidget {
  const _RoundIcon({required this.icon, required this.tooltip, required this.onTap});
  final IconData icon;
  final String tooltip;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) => Tooltip(
    message: tooltip,
    child: Material(
      type: MaterialType.transparency,
      child: InkResponse(
        radius: _btnH / 2,
        onTap: onTap,
        child: SizedBox.square(
          dimension: _btnH,
          child: Icon(icon, size: 20, color: GlassColors.of(context).text),
        ),
      ),
    ),
  );
}

/// A round glass button of its own (the ••• grid menu).
class _GlassIconButton extends StatelessWidget {
  const _GlassIconButton({super.key, required this.icon, required this.tooltip, required this.onTap});
  final IconData icon;
  final String tooltip;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) => SizedBox.square(
    dimension: _btnH,
    child: GlassSurface(
      radius: _btnH / 2,
      child: _RoundIcon(
        icon: icon,
        tooltip: tooltip,
        onTap: () {
          HapticFeedback.selectionClick();
          onTap();
        },
      ),
    ),
  );
}

/// Icon over a short label, one slot of the selection action bar.
class _ActionButton extends StatelessWidget {
  const _ActionButton({required this.icon, required this.label, required this.tooltip, required this.onTap});
  final IconData icon;
  final String label;
  final String tooltip;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final c = GlassColors.of(context);
    return Tooltip(
      message: tooltip,
      child: Material(
        type: MaterialType.transparency,
        child: InkWell(
          customBorder: const StadiumBorder(),
          onTap: () {
            HapticFeedback.selectionClick();
            onTap();
          },
          child: MediaQuery.withClampedTextScaling(
            maxScaleFactor: 1.15,
            child: Column(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                Icon(icon, size: 22, color: c.text),
                const SizedBox(height: 3),
                Text(
                  label,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontSize: 12, fontWeight: FontWeight.w400, color: c.text),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// The account and backup rows at the top of the Photos ••• menu, which on
/// Google's layout has no avatar pill of its own.
class _MenuAccount extends ConsumerWidget {
  const _MenuAccount({required this.actions});
  final List<Widget> actions;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final user = ref.watch(authProvider.select((a) => a.value?.user));
    final scheme = Theme.of(context).colorScheme;
    final name = user?.name.trim() ?? '';
    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        ListTile(
          dense: true,
          contentPadding: const EdgeInsets.symmetric(horizontal: Px.s4),
          leading: const ExcludeSemantics(child: IgnorePointer(child: AccountButton())),
          title: Text(
            name.isEmpty ? 'Account' : name,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w500),
          ),
          subtitle: Text('Account and settings', style: TextStyle(fontSize: 12.5, color: scheme.onSurfaceVariant)),
          onTap: () => showAccountSheet(context),
        ),
        if (actions.isNotEmpty)
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: Px.s3),
            child: Align(
              alignment: Alignment.centerLeft,
              child: FittedBox(
                fit: BoxFit.scaleDown,
                child: Row(mainAxisSize: MainAxisSize.min, children: actions),
              ),
            ),
          ),
      ],
    );
  }
}

/// The frosted "Personalize your grid" card behind the ••• button.
class GridMenu extends StatelessWidget {
  const GridMenu({
    super.key,
    this.header,
    required this.zoom,
    required this.showDays,
    required this.features,
    required this.onZoom,
    required this.onShowDays,
    required this.onFeatures,
  });

  /// Shown above the grid options (the account and backup rows on Photos).
  final Widget? header;
  final int zoom;
  final bool showDays;
  final bool features;
  final ValueChanged<int> onZoom;
  final ValueChanged<bool> onShowDays;
  final ValueChanged<bool> onFeatures;

  static const _icons = [Icons.calendar_view_month_rounded, Icons.view_comfy_rounded, Icons.grid_view_rounded, Icons.view_module_rounded];

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final level = zoomLevels[zoom];
    final head = TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: scheme.onSurfaceVariant, letterSpacing: 0.1);
    Widget toggle(String title, String sub, bool value, bool enabled, ValueChanged<bool> on) => SwitchListTile(
      dense: true,
      contentPadding: const EdgeInsets.symmetric(horizontal: Px.s4),
      title: Text(title, style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w600)),
      subtitle: Text(enabled ? sub : 'Not in this layout', style: TextStyle(fontSize: 12.5, color: scheme.onSurfaceVariant)),
      value: value && enabled,
      onChanged: enabled ? on : null,
    );
    return SizedBox(
      width: 300,
      child: GlassSurface(
        radius: Px.rLg,
        child: Material(
          type: MaterialType.transparency,
          // Scrolls in landscape or with very large text instead of overflowing.
          child: SingleChildScrollView(
            padding: const EdgeInsets.symmetric(vertical: Px.s3),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                if (header != null) ...[header!, Divider(height: Px.s5, indent: Px.s4, endIndent: Px.s4, color: scheme.outlineVariant.withValues(alpha: 0.4))],
                Padding(
                  padding: const EdgeInsets.fromLTRB(Px.s4, Px.s1, Px.s4, Px.s1),
                  child: Text('Personalize your grid', style: head),
                ),
                toggle('Show dates', 'A header for every day', showDays, level.days, onShowDays),
                toggle('Feature photos', 'Videos and favorites show bigger', features, level.features, onFeatures),
                Divider(height: Px.s5, indent: Px.s4, endIndent: Px.s4, color: scheme.outlineVariant.withValues(alpha: 0.4)),
                Padding(
                  padding: const EdgeInsets.fromLTRB(Px.s4, 0, Px.s4, Px.s1),
                  child: Text('Layout', style: head),
                ),
                // Biggest tiles first, like Google's Day / Week / Month.
                for (var z = zoomLevels.length - 1; z >= 0; z--)
                  ListTile(
                    dense: true,
                    contentPadding: const EdgeInsets.symmetric(horizontal: Px.s4),
                    leading: Icon(_icons[z % _icons.length], size: 22, color: z == zoom ? scheme.primary : scheme.onSurfaceVariant),
                    title: Text(
                      zoomLevels[z].label,
                      style: TextStyle(fontSize: 15, fontWeight: z == zoom ? FontWeight.w700 : FontWeight.w500, color: z == zoom ? scheme.primary : null),
                    ),
                    trailing: z == zoom ? Icon(Icons.check_rounded, color: scheme.primary) : null,
                    selected: z == zoom,
                    onTap: () => onZoom(z),
                  ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
