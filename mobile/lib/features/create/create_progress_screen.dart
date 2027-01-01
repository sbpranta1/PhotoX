import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../api/api_error.dart';
import '../../api/client.g.dart';
import '../../api/models.g.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../search/search_controller.dart' show refreshMainTimeline;
import '../viewer/viewer_screen.dart';
import 'create_api.dart';

/// Queues a creation on the server and returns its job id.
typedef StartCreation = Future<int> Function(PhotoxApi api);

/// Shows [CreateProgressScreen] over everything, replacing the screen that
/// set the creation up when [replace] is true.
Future<void> runCreation(
  BuildContext context, {
  required String noun,
  required IconData icon,
  required List<Color> colors,
  required StartCreation start,
  bool replace = false,
}) {
  final nav = Navigator.of(context, rootNavigator: true);
  final route = MaterialPageRoute<void>(
    fullscreenDialog: true,
    builder: (_) => CreateProgressScreen(noun: noun, icon: icon, colors: colors, start: start),
  );
  return replace ? nav.pushReplacement(route) : nav.push(route);
}

/// "Making your collage": starts the job, follows it, then opens the result.
/// Rendering happens on the server, so leaving this screen doesn't stop it;
/// the creation lands in Photos either way.
class CreateProgressScreen extends ConsumerStatefulWidget {
  const CreateProgressScreen({
    super.key,
    required this.noun,
    required this.icon,
    required this.colors,
    required this.start,
    this.pollEvery = const Duration(seconds: 1),
    this.openResult = true,
  });

  /// "collage", "highlight video", ...
  final String noun;
  final IconData icon;
  final List<Color> colors;
  final StartCreation start;
  final Duration pollEvery;

  /// Opens the viewer on the result when done (tests turn it off).
  final bool openResult;

  @override
  ConsumerState<CreateProgressScreen> createState() => _CreateProgressScreenState();
}

class _CreateProgressScreenState extends ConsumerState<CreateProgressScreen> {
  int? _jobId;
  CreateJob? _job;
  String? _error;
  int _misses = 0;
  Timer? _timer;
  bool _finished = false;

  @override
  void initState() {
    super.initState();
    _begin();
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  Future<void> _begin() async {
    setState(() {
      _error = null;
      _job = null;
      _jobId = null;
      _misses = 0;
    });
    try {
      final id = await widget.start(ref.read(apiProvider));
      if (!mounted) return;
      setState(() => _jobId = id);
      _schedule();
    } catch (e) {
      if (mounted) setState(() => _error = ApiError.from(e).message);
    }
  }

  void _schedule() {
    _timer?.cancel();
    _timer = Timer(widget.pollEvery, _poll);
  }

  Future<void> _poll() async {
    final id = _jobId;
    if (id == null || !mounted) return;
    try {
      final job = await ref.read(apiProvider).getCreateJobsById('$id');
      if (!mounted) return;
      setState(() {
        _job = job;
        _misses = 0;
      });
      if (job.status == 'done') {
        final id = job.resultAssetId;
        if (id != null) {
          await _done(id);
        } else {
          setState(() => _error = "Couldn't make your ${widget.noun}");
        }
        return;
      }
      if (job.status == 'failed') return setState(() => _error = job.error ?? "Couldn't make your ${widget.noun}");
    } catch (e) {
      if (!mounted) return;
      // A dropped connection shouldn't end it: the job keeps going on the server.
      setState(() => _misses++);
    }
    _schedule();
  }

  Future<void> _done(String assetId) async {
    if (_finished) return;
    _finished = true;
    final container = ProviderScope.containerOf(context, listen: false);
    unawaited(refreshMainTimeline(container));
    if (!widget.openResult) return;
    try {
      final d = await ref.read(apiProvider).getAssetsById(assetId);
      container.read(creationResultProvider(assetId).notifier).show(timelineAssetOf(d));
    } catch (_) {
      // Saved anyway; it shows up in Photos after the refresh.
      if (mounted) Navigator.of(context).pop();
      return;
    }
    if (!mounted) return;
    final nav = Navigator.of(context, rootNavigator: true);
    nav.pop();
    unawaited(openViewerFor(nav.context, source: creationViewerSource(assetId), assetId: assetId));
  }

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final scheme = Theme.of(context).colorScheme;
    final job = _job;
    final failed = _error != null;
    final done = job?.status == 'done';
    final phase = failed
        ? _error!
        : _misses >= 3
        ? 'Reconnecting to your server…'
        : done
        ? 'Saved to your photos'
        : job == null || job.status == 'queued'
        ? (_jobId == null ? 'Starting…' : 'Waiting its turn…')
        : job.phase ?? 'Working on it…';
    final fraction = job == null || job.status == 'queued' ? null : job.fraction.clamp(0.0, 1.0);
    return Scaffold(
      appBar: AppBar(
        leading: IconButton(tooltip: 'Close', onPressed: () => Navigator.maybePop(context), icon: const Icon(Icons.close_rounded)),
      ),
      body: SafeArea(
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 420),
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: Px.s6),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Container(
                    width: 96,
                    height: 96,
                    decoration: BoxDecoration(
                      gradient: LinearGradient(
                        begin: Alignment.topLeft,
                        end: Alignment.bottomRight,
                        colors: failed ? [scheme.error, scheme.error] : widget.colors,
                      ),
                      borderRadius: BorderRadius.circular(28),
                    ),
                    child: Icon(failed ? Icons.error_outline_rounded : widget.icon, size: 44, color: failed ? scheme.onError : Colors.white),
                  ),
                  const SizedBox(height: Px.s6),
                  Text(
                    failed ? "Couldn't make your ${widget.noun}" : (done ? 'Your ${widget.noun} is ready' : 'Making your ${widget.noun}'),
                    textAlign: TextAlign.center,
                    style: t.headlineSmall,
                  ),
                  const SizedBox(height: Px.s2),
                  Text(
                    phase,
                    key: const ValueKey('create-phase'),
                    textAlign: TextAlign.center,
                    style: t.bodyLarge?.copyWith(color: failed ? scheme.error : scheme.onSurfaceVariant),
                  ),
                  const SizedBox(height: Px.s6),
                  if (!failed)
                    ClipRRect(
                      borderRadius: BorderRadius.circular(99),
                      child: LinearProgressIndicator(value: done ? 1 : fraction, minHeight: 6),
                    ),
                  if (!failed && !done) ...[
                    const SizedBox(height: Px.s4),
                    Text(
                      'Your server does the work, so you can close this. It will show up in Photos when it is done.',
                      textAlign: TextAlign.center,
                      style: t.bodySmall?.copyWith(color: scheme.onSurfaceVariant),
                    ),
                  ],
                  if (failed) ...[
                    FilledButton.icon(onPressed: _begin, icon: const Icon(Icons.refresh_rounded), label: const Text('Try again')),
                    const SizedBox(height: Px.s2),
                    TextButton(onPressed: () => Navigator.maybePop(context), child: const Text('Close')),
                  ],
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
