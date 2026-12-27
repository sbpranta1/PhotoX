import 'package:material_ui/material_ui.dart';

import '../widgets/logo.dart';

/// Shown for the few milliseconds it takes to read the keychain.
class SplashScreen extends StatelessWidget {
  const SplashScreen({super.key});

  @override
  Widget build(BuildContext context) => const Scaffold(
    body: Center(
      child: Hero(tag: 'px-logo', child: PxLogo(size: 72)),
    ),
  );
}
