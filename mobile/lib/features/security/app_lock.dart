import 'dart:ui' show ImageFilter;

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/logo.dart';
import 'biometrics.dart';

/// Wraps the whole app (MaterialApp.router's builder) with a lock screen.
///
/// Three things hide the library: a cold start while the lock is on, coming
/// back from the background after the chosen delay, and every moment the app is
/// not in the foreground. That last one is what iOS snapshots for the app
/// switcher, because the inactive state arrives before the screenshot is taken;
/// on Android the same guarantee comes from the window itself (SecureWindow),
/// since a cover drawn here can lose the race.
class AppLock extends ConsumerStatefulWidget {
  const AppLock({super.key, required this.child});
  final Widget child;

  @override
  ConsumerState<AppLock> createState() => _AppLockState();

  /// How many [suspendWhile] calls are still running.
  static int _held = 0;

  /// System UI the app opened itself is gone by now, but the resumed event is
  /// still on its way; a short window keeps it from counting as leaving.
  static DateTime? _settling;

  /// True while a prompt the app itself opened has the foreground, or just gave
  /// it back.
  static bool get suspended => _held > 0 || (_settling != null && DateTime.now().isBefore(_settling!));

  /// Runs [action] without its trip to the background relocking the app.
  ///
  /// The share sheet, a picker and the system biometric prompt all background
  /// the app, and with 'Require after: Immediately' coming back would ask for
  /// another unlock for something the user had just asked for. An app that is
  /// put away for real still locks: the window below is only long enough for
  /// the resumed event that follows the prompt.
  static Future<T> suspendWhile<T>(Future<T> Function() action) async {
    _held++;
    try {
      return await action();
    } finally {
      _held--;
      if (_held == 0) _settling = DateTime.now().add(const Duration(seconds: 5));
    }
  }

  /// Visible for tests: no prompt is outstanding.
  @visibleForTesting
  static void resetSuspension() {
    _held = 0;
    _settling = null;
  }
}

class _AppLockState extends ConsumerState<AppLock> with WidgetsBindingObserver {
  /// Locked until the settings say otherwise: an app that has not read its
  /// preferences yet must not show photos.
  bool _locked = true;
  bool _obscured = false;
  bool _busy = false;
  bool _settled = false;
  DateTime? _leftAt;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  AppLockSettings? get _settings => ref.read(appLockProvider).value;

  @override
  void didChangeAppLifecycleState(AppLifecycleState lifecycle) {
    final active = _settings?.active ?? false;
    switch (lifecycle) {
      case AppLifecycleState.inactive:
      case AppLifecycleState.hidden:
      case AppLifecycleState.paused:
        if (!active || _locked) return;
        _leftAt ??= DateTime.now();
        setState(() => _obscured = true);
      case AppLifecycleState.resumed:
        final left = _leftAt;
        _leftAt = null;
        // A prompt this app opened (share sheet, picker, biometrics) is not the
        // user putting the app away, so it never asks for another unlock.
        final tooLong = left != null && !AppLock.suspended && DateTime.now().difference(left).inSeconds >= (_settings?.graceSeconds ?? 0);
        if (AppLock._held == 0) AppLock._settling = null;
        setState(() {
          _obscured = false;
          if (active && tooLong) _locked = true;
        });
        if (_locked && active) _prompt();
      case AppLifecycleState.detached:
        return;
    }
  }

  /// Asks straight away, so the usual case is one glance at the phone.
  Future<void> _prompt() async {
    if (_busy) return;
    setState(() => _busy = true);
    final ok = await ref.read(biometricAuthProvider).authenticate('Unlock PhotoX');
    if (!mounted) return;
    setState(() {
      _busy = false;
      if (ok) _locked = false;
    });
  }

  Future<void> _signOut() async {
    final auth = ref.read(authProvider.notifier);
    setState(() => _locked = false);
    await auth.signOut();
  }

  @override
  Widget build(BuildContext context) {
    final settings = ref.watch(appLockProvider);
    // First read of the preferences: unlock unless the lock is really on.
    if (!_settled && settings.hasValue) {
      _settled = true;
      final active = settings.requireValue.active;
      _locked = active;
      if (active) WidgetsBinding.instance.addPostFrameCallback((_) => _prompt());
    }
    final cover = _locked || _obscured;
    return Stack(
      children: [
        // The overlay only swallows taps; without this a screen reader would
        // still read out, and act on, the library behind it.
        ExcludeSemantics(excluding: cover, child: widget.child),
        if (cover)
          Positioned.fill(
            child: _LockOverlay(
              // The switcher snapshot needs no buttons, only cover.
              showUnlock: _locked && _settled,
              busy: _busy,
              label: settings.value?.label ?? 'device unlock',
              onUnlock: _prompt,
              onSignOut: _signOut,
            ),
          ),
      ],
    );
  }
}

class _LockOverlay extends StatelessWidget {
  const _LockOverlay({required this.showUnlock, required this.busy, required this.label, required this.onUnlock, required this.onSignOut});
  final bool showUnlock;
  final bool busy;
  final String label;
  final VoidCallback onUnlock;
  final Future<void> Function() onSignOut;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final text = Theme.of(context).textTheme;
    return BackdropFilter(
      filter: ImageFilter.blur(sigmaX: 32, sigmaY: 32),
      child: Material(
        color: scheme.surface.withValues(alpha: 0.92),
        child: Center(
          child: Padding(
            padding: const EdgeInsets.all(Px.s6),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                const PxLogo(size: 56),
                const SizedBox(height: Px.s5),
                Text('PhotoX is locked', style: text.titleLarge),
                const SizedBox(height: Px.s2),
                Text(
                  'Unlock with $label to see your photos.',
                  textAlign: TextAlign.center,
                  style: text.bodyMedium?.copyWith(color: scheme.onSurfaceVariant),
                ),
                const SizedBox(height: Px.s6),
                if (!showUnlock)
                  const SizedBox.square(dimension: 24, child: CircularProgressIndicator(strokeWidth: 2))
                else ...[
                  FilledButton.icon(onPressed: busy ? null : onUnlock, icon: const Icon(Icons.lock_open_rounded), label: const Text('Unlock')),
                  const SizedBox(height: Px.s2),
                  TextButton(onPressed: busy ? null : () => onSignOut(), child: const Text('Sign out')),
                ],
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// The app-lock controls for the account sheet. Nothing is shown on a device
/// that has no biometric and no passcode to ask for.
class AppLockTile extends ConsumerWidget {
  const AppLockTile({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final settings = ref.watch(appLockProvider).value;
    if (settings == null || !settings.available) return const SizedBox.shrink();
    final notifier = ref.read(appLockProvider.notifier);
    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        SwitchListTile(
          secondary: const Icon(Icons.fingerprint_rounded),
          title: Text('Lock with ${settings.label}'),
          subtitle: const Text('Ask before showing the library'),
          value: settings.enabled,
          onChanged: (on) => notifier.setEnabled(on),
        ),
        if (settings.enabled)
          ListTile(
            leading: const Icon(Icons.timer_outlined),
            title: const Text('Require after'),
            subtitle: Text(lockDelays[settings.graceSeconds] ?? lockDelays[0]!),
            trailing: PopupMenuButton<int>(
              initialValue: settings.graceSeconds,
              onSelected: notifier.setGraceSeconds,
              itemBuilder: (context) => [for (final e in lockDelays.entries) PopupMenuItem(value: e.key, child: Text(e.value))],
            ),
          ),
      ],
    );
  }
}
