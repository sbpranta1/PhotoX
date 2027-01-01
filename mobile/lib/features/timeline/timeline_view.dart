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
import '../../core/theme.dart';
import '../../widgets/logo.dart';
import '../../widgets/px_image.dart';
import '../albums/album_picker.dart';
import '../albums/albums_controller.dart';
import '../home/home_shell.dart';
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

/// Selection actions for a view. Narrow screens show the first three as
/// icons and the rest in a "More" menu, so the order is the priority.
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
    this.header,
    this.headerHeight = 0,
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

  /// Scrolls above the first month (the memories carousel on Photos). Its
  /// height has to be known up front, like every other row in the grid.
  final Widget? header;
  final double headerHeight;

  @override
  ConsumerState<TimelineView> createState() => _TimelineViewState();
}

const _barH = 60.0;
const _zoomPref = 'px.zoom';

class _TimelineViewState extends ConsumerState<TimelineView> with SingleTickerProviderStateMixin {
  final _scroll = ScrollController();
  final _barShown = ValueNotifier(true);
  double _barDrift = 0;
  int _zoom = defaultZoom;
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
    SharedPreferences.getInstance()
        .then((p) {
          final z = p.getInt(_zoomPref);
          if (z != null && mounted && z != _zoom) setState(() => _zoom = z.clamp(0, zoomLevels.length - 1));
        })
        .catchError((_) {});
  }

  @override
  void dispose() {
    _autoScroll?.cancel();
    _zoomFx.dispose();
    _scroll.dispose();
    _barShown.dispose();
    super.dispose();
  }

  // ---- Layout and anchoring ---------------------------------------------

  TimelineLayout _ensureLayout(TimelineData d, double width) {
    final key = (width, _zoom, _topPad, _bottomPad, widget.headerHeight);
    final cur = _layout;
    if (cur != null && key == _layoutKey && identical(d, _layoutData)) return cur;
    final next = TimelineLayout.build(
      buckets: d.buckets,
      months: d.months,
      width: width,
      zoom: zoomLevels[_zoom],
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
    setState(() => _selected = _selected.contains(id) ? ({..._selected}..remove(id)) : {..._selected, id});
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
  }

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
    setState(() => _selected = _dragAdd ? {..._dragBase, ...range} : _dragBase.difference(range));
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
    setState(() => _selected = _selected.containsAll(ids) ? _selected.difference(ids) : {..._selected, ...ids});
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
              Positioned(left: 0, right: 0, top: 0, child: _topBar(context, wide)),
            ],
          ),
        ),
      ),
    );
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
                      if (n.metrics.axis != Axis.vertical) return false;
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
        return MonthHeader(title: monthTitle(it.month));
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
    final scheme = Theme.of(context).colorScheme;
    final t = Theme.of(context).textTheme;
    final top = MediaQuery.paddingOf(context).top;
    final Widget content;
    final acts = widget.selectionActions ?? selectionActionsFor(widget.query.view);
    final fit = wide ? acts.length : (acts.length > 4 ? 3 : acts.length);
    final shown = acts.take(fit).toList(), more = acts.skip(fit).toList();
    if (_picking) {
      final p = widget.pick!;
      content = Row(
        key: const ValueKey('pick'),
        children: [
          const SizedBox(width: Px.s1),
          IconButton(tooltip: 'Cancel', onPressed: () => Navigator.maybePop(context), icon: const Icon(Icons.close_rounded)),
          const SizedBox(width: Px.s1),
          Expanded(
            child: Text(_selected.isEmpty ? 'Select photos' : '${_selected.length} selected', style: t.titleLarge?.copyWith(fontWeight: FontWeight.w600)),
          ),
          FilledButton(
            onPressed: _selected.isEmpty || _pickBusy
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
          ),
          const SizedBox(width: Px.s3),
        ],
      );
    } else if (_selecting) {
      content = Row(
        key: const ValueKey('sel'),
        children: [
          const SizedBox(width: Px.s1),
          IconButton(tooltip: 'Clear selection', onPressed: _clearSelection, icon: const Icon(Icons.close_rounded)),
          const SizedBox(width: Px.s1),
          Expanded(
            child: Text('${_selected.length} selected', style: t.titleLarge?.copyWith(fontWeight: FontWeight.w600)),
          ),
          for (final a in shown) IconButton(tooltip: a.label, onPressed: () => _run(a), icon: Icon(a.icon)),
          if (more.isNotEmpty)
            PopupMenuButton<SelAction>(
              tooltip: 'More',
              icon: const Icon(Icons.more_vert_rounded),
              onSelected: _run,
              itemBuilder: (_) => [
                for (final a in more)
                  PopupMenuItem(
                    value: a,
                    child: Row(
                      children: [
                        Icon(a.icon, size: 20),
                        const SizedBox(width: Px.s3),
                        Text(a.label),
                      ],
                    ),
                  ),
              ],
            ),
          const SizedBox(width: Px.s2),
        ],
      );
    } else {
      content = Row(
        key: const ValueKey('title'),
        children: [
          const SizedBox(width: Px.s2),
          ?widget.leading,
          if (widget.leading == null) const SizedBox(width: Px.s2),
          if (widget.showLogo && !wide) ...[const PxLogo(size: 26), const SizedBox(width: Px.s3)],
          Expanded(
            child: Text(widget.title, style: t.titleLarge?.copyWith(fontWeight: FontWeight.w700, letterSpacing: -0.3)),
          ),
          if (wide) ...[
            IconButton(tooltip: 'Smaller (Ctrl -)', onPressed: _zoom > 0 ? () => _stepZoom(-1) : null, icon: const Icon(Icons.zoom_out_rounded)),
            IconButton(
              tooltip: 'Larger (Ctrl +)',
              onPressed: _zoom < zoomLevels.length - 1 ? () => _stepZoom(1) : null,
              icon: const Icon(Icons.zoom_in_rounded),
            ),
          ],
          ...widget.actions,
          if (!wide && widget.leading == null) const AccountButton(),
          const SizedBox(width: Px.s3),
        ],
      );
    }
    return ValueListenableBuilder<bool>(
      valueListenable: _barShown,
      builder: (context, shown, child) =>
          AnimatedSlide(offset: shown || _selecting ? Offset.zero : const Offset(0, -1), duration: Px.medium, curve: Px.emphasized, child: child),
      child: GlassBar(
        top: false,
        child: AnimatedContainer(
          duration: Px.fast,
          color: _selecting ? scheme.primaryContainer.withValues(alpha: 0.35) : Colors.transparent,
          padding: EdgeInsets.only(top: top),
          height: top + _barH,
          child: AnimatedSwitcher(duration: Px.fast, child: content),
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
