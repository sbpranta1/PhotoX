import 'package:video_player/video_player.dart';

import '../../api/client.g.dart';

/// Where a video plays from: the untouched original, or the HLS stream the
/// server converts on the fly (only while someone is watching).
class VideoSource {
  const VideoSource({required this.uri, required this.hls, this.streamUri});
  final Uri uri;
  final bool hls;

  /// The HLS fallback, when the server can convert this video.
  final Uri? streamUri;

  VideoPlayerController controller(Map<String, String> headers, {VideoPlayerOptions? options}) => VideoPlayerController.networkUrl(
        uri,
        formatHint: hls ? VideoFormat.hls : null,
        httpHeaders: headers,
        videoPlayerOptions: options,
      );

  VideoSource? get fallback => !hls && streamUri != null ? VideoSource(uri: streamUri!, hls: true) : null;
}

/// Asks the server how to play [id]. The original wins unless the admin wants
/// every viewer on the converted stream; a failed or stalled original falls back to it.
/// If the lookup fails (older server, offline cache) the original is used.
Future<VideoSource> resolveVideo(PhotoxApi api, String id) async {
  final original = api.getAssetsByIdVideoUrl(id);
  try {
    final p = await api.getAssetsByIdPlayback(id);
    final stream = p.stream.available && p.urls.hls != null ? api.getAssetsByIdStreamMasterM3u8Url(id) : null;
    // "Not compatible" means not every device plays it; most phones decode HEVC and 10-bit in hardware.
    // So try the original and let the caller fall back to the stream if it won't open or stalls.
    if (stream != null && p.preferStream) return VideoSource(uri: stream, hls: true);
    return VideoSource(uri: original, hls: false, streamUri: stream);
  } catch (_) {
    return VideoSource(uri: original, hls: false);
  }
}
