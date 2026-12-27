import 'package:flutter_test/flutter_test.dart';
import 'package:photox/features/viewer/video_controls.dart';
import 'package:video_player/video_player.dart';

void main() {
  group('video end detection', () {
    const len = Duration(seconds: 10);
    VideoPlayerValue v({required Duration pos, bool playing = false, bool ready = true}) =>
        VideoPlayerValue(duration: len, position: pos, isPlaying: playing, isInitialized: ready);

    test('at the end and stopped is ended', () => expect(isVideoEnded(v(pos: len)), isTrue));
    test('a hair before the end counts (players stop a frame short)', () => expect(isVideoEnded(v(pos: len - const Duration(milliseconds: 100))), isTrue));
    test('paused in the middle is not ended', () => expect(isVideoEnded(v(pos: const Duration(seconds: 4))), isFalse));
    test('still playing is not ended', () => expect(isVideoEnded(v(pos: len, playing: true)), isFalse));
    test('not ready is not ended', () => expect(isVideoEnded(v(pos: len, ready: false)), isFalse));
    test('unknown length is not ended', () => expect(isVideoEnded(const VideoPlayerValue(duration: Duration.zero, isInitialized: true)), isFalse));
  });
}
