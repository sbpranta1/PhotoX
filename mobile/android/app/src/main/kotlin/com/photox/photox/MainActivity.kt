package com.photox.photox

import android.os.Build
import android.view.WindowManager
import io.flutter.embedding.android.FlutterFragmentActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

// local_auth shows the biometric prompt as a fragment, which needs a FragmentActivity host.
class MainActivity : FlutterFragmentActivity() {
  // Mirrors the app-lock setting; Dart sets it at startup and whenever it is toggled.
  private var lockEnabled = false

  override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
    super.configureFlutterEngine(flutterEngine)
    MethodChannel(flutterEngine.dartExecutor.binaryMessenger, CHANNEL).setMethodCallHandler { call, result ->
      when (call.method) {
        "setEnabled" -> {
          setLockEnabled(call.arguments as? Boolean ?: false)
          result.success(null)
        }
        else -> result.notImplemented()
      }
    }
  }

  /**
   * Keeps photos out of the app-switcher snapshot without a race: a cover drawn from Dart's
   * lifecycle callback can arrive after the system has taken the screenshot, the window cannot.
   * API 33+ turns the snapshot off outright; older releases need FLAG_SECURE, which is set in
   * onPause and cleared in onResume so the user's own screenshots keep working in the foreground.
   */
  private fun setLockEnabled(on: Boolean) {
    lockEnabled = on
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      setRecentsScreenshotEnabled(!on)
    } else if (!on) {
      window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
    }
  }

  override fun onPause() {
    if (lockEnabled && Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
      window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    }
    super.onPause()
  }

  override fun onResume() {
    super.onResume()
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
      window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
    }
  }

  private companion object {
    const val CHANNEL = "photox/secure_window"
  }
}
