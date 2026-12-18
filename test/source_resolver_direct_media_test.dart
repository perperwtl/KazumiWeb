import 'package:flutter_test/flutter_test.dart';
import 'package:kazumi_web/core/source_resolver.dart';
import 'package:kazumi_web/plugins/plugins.dart';
import 'package:kazumi_web/services/video_source/video_source_service.dart';

void main() {
  test('direct MP4 resolves without a platform WebView', () async {
    final resolver = SourceResolver();
    final plugin = Plugin.fromJson(<String, dynamic>{});
    final source = await resolver.resolve(
      plugin: plugin,
      episodeUrl: 'https://example.com/episode.mp4',
    ).timeout(const Duration(seconds: 1));
    expect(source.url, 'https://example.com/episode.mp4');
    expect(source.type, VideoSourceType.online);
    await resolver.dispose();
  });
  test('signed HLS URL preserves query and case', () async {
    final resolver = SourceResolver();
    final plugin = Plugin.fromJson(<String, dynamic>{});
    const url = 'https://example.com/episode.M3U8?token=example';
    final source = await resolver.resolve(plugin: plugin, episodeUrl: url)
        .timeout(const Duration(seconds: 1));
    expect(source.url, url);
    await resolver.dispose();
  });
}
