import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../api/api_error.dart';
import '../../api/client.g.dart';
import '../../api/models.g.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../security/app_lock.dart';
import '../security/biometrics.dart';
import '../timeline/timeline_controller.dart';
import '../timeline/timeline_view.dart';
import 'collections.dart';

final lockedQuery = viewQuery('locked');

/// Opens the Locked folder: sets a PIN the first time, asks for it after,
/// then shows the folder. The server keeps it open for a short while.
Future<void> openLocked(BuildContext context) async {
  final container = ProviderScope.containerOf(context, listen: false);
  final api = container.read(apiProvider);
  final messenger = ScaffoldMessenger.of(context);
  final router = GoRouter.of(context);
  try {
    final s = await api.getLockedStatus();
    if (!context.mounted) return;
    if (!s.canUnlock) {
      messenger.showSnackBar(const SnackBar(content: Text('Sign in with your account to open the Locked folder.')));
      return;
    }
    if (!s.unlocked) {
      if (await unlockLockedWithBiometrics(container, api)) {
        router.push('/collections/locked');
        return;
      }
      if (!context.mounted) return;
      final pin = await showDialog<String>(
        context: context,
        barrierDismissible: false,
        builder: (_) => PinDialog(api: api, setup: !s.hasPin, pinStore: container.read(lockedPinStoreProvider)),
      );
      if (pin == null) return;
      if (context.mounted) await offerBiometricUnlock(context, pin);
    }
    router.push('/collections/locked');
  } catch (e) {
    messenger.showSnackBar(SnackBar(content: Text(ApiError.from(e).message)));
  }
}

/// Opens the folder with the saved PIN after a successful device unlock.
///
/// The PIN is only on this device, in the keychain, and is dropped as soon as
/// the server refuses it: that means it was changed somewhere else, so the
/// dialog takes over again.
Future<bool> unlockLockedWithBiometrics(ProviderContainer container, PhotoxApi api) async {
  final lock = await container.read(appLockProvider.future);
  if (!lock.active) return false;
  final store = container.read(lockedPinStoreProvider);
  final pin = await store.read();
  if (pin == null) return false;
  // The system prompt backgrounds the app, which must not count as leaving it.
  if (!await AppLock.suspendWhile(() => container.read(biometricAuthProvider).authenticate('Unlock the Locked folder'))) return false;
  try {
    await api.postLockedUnlock(body: UnlockRequest(pin: pin));
    return true;
  } catch (e) {
    final err = ApiError.from(e);
    // Wrong PIN or no PIN at all; a network failure leaves it saved.
    if (err.status == 403 || err.status == 400) await store.clear();
    return false;
  }
}

/// After the PIN was typed once, offers to use the device unlock next time.
Future<void> offerBiometricUnlock(BuildContext context, String pin) async {
  final container = ProviderScope.containerOf(context, listen: false);
  final lock = await container.read(appLockProvider.future);
  final store = container.read(lockedPinStoreProvider);
  if (!lock.active || await store.read() != null) return;
  if (!context.mounted) return;
  final yes = await showDialog<bool>(
    context: context,
    builder: (context) => AlertDialog(
      icon: const Icon(Icons.fingerprint_rounded),
      title: Text('Use ${lock.label} next time?'),
      content: Text(
        'Your PIN stays on this device only, in the ${defaultTargetPlatform == TargetPlatform.iOS ? 'Keychain' : 'Android keystore'}, and opens the folder after ${lock.label}.',
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Not now')),
        FilledButton(onPressed: () => Navigator.pop(context, true), child: Text('Use ${lock.label}')),
      ],
    ),
  );
  if (yes == true) await store.save(pin);
}

/// Valid PIN: 4 to 12 digits (server rule).
bool validPin(String s) => RegExp(r'^\d{4,12}$').hasMatch(s);

class PinDialog extends StatefulWidget {
  const PinDialog({super.key, required this.api, required this.setup, this.pinStore});
  final PhotoxApi api;

  /// No PIN yet: choose one (and confirm with the account password).
  final bool setup;

  /// Where a saved PIN lives, so setting a new one can drop the old one.
  final LockedPinStore? pinStore;

  @override
  State<PinDialog> createState() => _PinDialogState();
}

class _PinDialogState extends State<PinDialog> {
  final _pin = TextEditingController();
  final _again = TextEditingController();
  final _password = TextEditingController();
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _pin.dispose();
    _again.dispose();
    _password.dispose();
    super.dispose();
  }

  bool get _ready => validPin(_pin.text) && (!widget.setup || _again.text == _pin.text);

  Future<void> _go() async {
    if (!_ready || _busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      if (widget.setup) {
        await widget.api.postLockedPin(
          body: SetPinRequest(pin: _pin.text, password: _password.text.isEmpty ? null : _password.text),
        );
        // A new PIN makes any saved one wrong, everywhere.
        await widget.pinStore?.clear();
      }
      await widget.api.postLockedUnlock(body: UnlockRequest(pin: _pin.text));
      if (mounted) Navigator.pop(context, _pin.text);
    } catch (e) {
      if (mounted) {
        setState(() {
          _error = ApiError.from(e).message;
          _busy = false;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final digits = [FilteringTextInputFormatter.digitsOnly, LengthLimitingTextInputFormatter(12)];
    final mismatch = widget.setup && _again.text.isNotEmpty && _again.text != _pin.text;
    return AlertDialog(
      icon: const Icon(Icons.lock_rounded),
      title: Text(widget.setup ? 'Set up Locked folder' : 'Locked folder'),
      content: SizedBox(
        width: 340,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              widget.setup
                  ? 'Choose a PIN of 4 to 12 digits. Locked photos are hidden from Photos, albums, search and memories.'
                  : 'Enter your PIN to open it.',
            ),
            const SizedBox(height: Px.s4),
            TextField(
              controller: _pin,
              autofocus: true,
              obscureText: true,
              keyboardType: TextInputType.number,
              inputFormatters: digits,
              enabled: !_busy,
              decoration: const InputDecoration(labelText: 'PIN'),
              onChanged: (_) => setState(() {}),
              onSubmitted: (_) => _go(),
            ),
            if (widget.setup) ...[
              const SizedBox(height: Px.s3),
              TextField(
                controller: _again,
                obscureText: true,
                keyboardType: TextInputType.number,
                inputFormatters: digits,
                enabled: !_busy,
                decoration: InputDecoration(labelText: 'PIN again', errorText: mismatch ? "PINs don't match" : null),
                onChanged: (_) => setState(() {}),
              ),
              const SizedBox(height: Px.s3),
              TextField(
                controller: _password,
                obscureText: true,
                enabled: !_busy,
                decoration: const InputDecoration(labelText: 'Account password', helperText: 'Leave empty if you only use Google sign-in', helperMaxLines: 2),
                onSubmitted: (_) => _go(),
              ),
            ],
            if (_error != null) ...[const SizedBox(height: Px.s3), Text(_error!, style: TextStyle(color: Theme.of(context).colorScheme.error))],
          ],
        ),
      ),
      actions: [
        TextButton(onPressed: _busy ? null : () => Navigator.pop(context), child: const Text('Cancel')),
        FilledButton(
          onPressed: _ready && !_busy ? _go : null,
          child: _busy ? const SizedBox.square(dimension: 18, child: CircularProgressIndicator(strokeWidth: 2)) : Text(widget.setup ? 'Set PIN' : 'Open'),
        ),
      ],
    );
  }
}

/// The open Locked folder. Leaving it locks the folder again and drops
/// the loaded photos from memory.
class LockedScreen extends ConsumerStatefulWidget {
  const LockedScreen({super.key});

  @override
  ConsumerState<LockedScreen> createState() => _LockedScreenState();
}

class _LockedScreenState extends ConsumerState<LockedScreen> {
  // Captured while mounted: dispose may not use ref or look up ancestors.
  PhotoxApi? _api;
  ProviderContainer? _container;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _container = ProviderScope.containerOf(context, listen: false);
    _api = ref.read(apiProvider);
  }

  @override
  void dispose() {
    final api = _api, c = _container;
    if (api != null) unawaited(api.postLockedLock().then((_) {}, onError: (_) {}));
    // Not during unmount: providers cannot change mid-frame.
    if (c != null) Future.microtask(() => c.invalidate(timelineProvider(lockedQuery)));
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return TimelineView(
      query: lockedQuery,
      title: 'Locked',
      leading: backButton(context),
      emptyIcon: Icons.lock_outline_rounded,
      emptyTitle: 'Nothing locked',
      emptyMessage: 'Select photos in Photos and pick Move to Locked. They stay hidden behind your PIN.',
      actions: [
        IconButton(tooltip: 'Lock now', onPressed: () => context.canPop() ? context.pop() : context.go('/collections'), icon: const Icon(Icons.lock_rounded)),
      ],
    );
  }
}
