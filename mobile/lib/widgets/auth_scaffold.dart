import 'package:material_ui/material_ui.dart';

import '../core/theme.dart';
import 'aurora.dart';
import 'logo.dart';

/// Shared frame for connect / sign-in / unlock: centered column, capped
/// width on tablets and desktop, keyboard-safe scrolling, and an entrance
/// animation (fade + small rise) on first build.
class AuthScaffold extends StatelessWidget {
  const AuthScaffold({super.key, required this.title, this.subtitle, required this.children, this.leading, this.icon, this.onLogoLongPress});

  final String title;
  final String? subtitle;
  final List<Widget> children;
  final Widget? leading;
  final Widget? icon;

  /// Hidden "advanced" gesture on the logo (the server address switch).
  final VoidCallback? onLogoLongPress;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final scheme = Theme.of(context).colorScheme;
    return Scaffold(
      backgroundColor: Colors.transparent,
      body: AuroraBackground(
        child: SafeArea(
          child: Stack(
            children: [
              Center(
                child: SingleChildScrollView(
                  keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
                  padding: const EdgeInsets.symmetric(horizontal: Px.s6, vertical: Px.s8),
                  child: ConstrainedBox(
                    constraints: const BoxConstraints(maxWidth: 420),
                    child: EntranceMotion(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Align(
                            alignment: Alignment.centerLeft,
                            child: GestureDetector(
                              onLongPress: onLogoLongPress,
                              child: icon ?? const Hero(tag: 'px-logo', child: PxLogo(size: 56)),
                            ),
                          ),
                          const SizedBox(height: Px.s6),
                          Text(title, style: t.headlineMedium),
                          if (subtitle != null) ...[
                            const SizedBox(height: Px.s2),
                            Text(subtitle!, style: t.bodyLarge?.copyWith(color: scheme.onSurfaceVariant, height: 1.45)),
                          ],
                          const SizedBox(height: Px.s8),
                          ...children,
                        ],
                      ),
                    ),
                  ),
                ),
              ),
              if (leading != null) Positioned(left: Px.s2, top: Px.s2, child: leading!),
            ],
          ),
        ),
      ),
    );
  }
}

/// Fade and rise once when first shown. Respects reduced motion.
class EntranceMotion extends StatefulWidget {
  const EntranceMotion({super.key, required this.child, this.delay = Duration.zero, this.offset = 24});
  final Widget child;
  final Duration delay;
  final double offset;

  @override
  State<EntranceMotion> createState() => _EntranceMotionState();
}

class _EntranceMotionState extends State<EntranceMotion> with SingleTickerProviderStateMixin {
  late final AnimationController _c = AnimationController(vsync: this, duration: Px.slow);
  late final Animation<double> _a = CurvedAnimation(parent: _c, curve: Px.emphasizedDecel);

  @override
  void initState() {
    super.initState();
    Future.delayed(widget.delay, () {
      if (mounted) _c.forward();
    });
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (MediaQuery.disableAnimationsOf(context)) _c.value = 1;
  }

  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => AnimatedBuilder(
    animation: _a,
    builder: (context, child) => Opacity(
      opacity: _a.value,
      child: Transform.translate(offset: Offset(0, widget.offset * (1 - _a.value)), child: child),
    ),
    child: widget.child,
  );
}

/// A filled button that swaps its label for a spinner while [busy].
class BusyButton extends StatelessWidget {
  const BusyButton({super.key, required this.label, required this.onPressed, this.busy = false, this.icon});
  final String label;
  final VoidCallback? onPressed;
  final bool busy;
  final IconData? icon;

  @override
  Widget build(BuildContext context) {
    final fg = Theme.of(context).colorScheme.onPrimary;
    return FilledButton(
      onPressed: busy ? null : onPressed,
      child: AnimatedSwitcher(
        duration: Px.fast,
        child: busy
            ? SizedBox.square(
                key: const ValueKey('busy'),
                dimension: 22,
                child: CircularProgressIndicator(strokeWidth: 2.4, color: fg),
              )
            : Row(
                key: const ValueKey('label'),
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(label),
                  if (icon != null) ...[const SizedBox(width: Px.s2), Icon(icon, size: 20)],
                ],
              ),
      ),
    );
  }
}

/// Inline error that slides open and closed instead of jumping the layout.
class ErrorBanner extends StatelessWidget {
  const ErrorBanner(this.message, {super.key});
  final String? message;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return AnimatedSize(
      duration: Px.medium,
      curve: Px.emphasized,
      alignment: Alignment.topCenter,
      child: message == null
          ? const SizedBox(width: double.infinity)
          : Padding(
              padding: const EdgeInsets.only(bottom: Px.s4),
              child: Semantics(
                liveRegion: true,
                child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: Px.s4, vertical: Px.s3),
                  decoration: BoxDecoration(color: scheme.errorContainer.withValues(alpha: 0.85), borderRadius: BorderRadius.circular(Px.rMd)),
                  child: Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Icon(Icons.error_outline_rounded, color: scheme.onErrorContainer, size: 20),
                      const SizedBox(width: Px.s3),
                      Expanded(
                        child: Text(message!, style: TextStyle(color: scheme.onErrorContainer, height: 1.35)),
                      ),
                    ],
                  ),
                ),
              ),
            ),
    );
  }
}
