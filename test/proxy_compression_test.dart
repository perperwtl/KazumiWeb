import 'dart:convert';
import 'dart:io';
import 'package:flutter_test/flutter_test.dart';
import 'package:shelf/shelf.dart';
import 'package:kazumi_web/proxy/proxy_session_store.dart';
import 'package:kazumi_web/proxy/video_proxy_handler.dart';

void main() {
  for (final encoding in ['gzip', 'deflate', 'identity']) {
    test('rewrites a $encoding upstream HLS playlist', () async {
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      final client = HttpClient();
      addTearDown(() async {
        client.close(force: true);
        await server.close(force: true);
      });
      const playlist =
          '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:10\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:6.0,\n0000.ts\n#EXT-X-ENDLIST\n';
      server.listen((request) async {
        request.response.headers
            .set('content-type', 'application/vnd.apple.mpegurl');
        List<int> bytes = utf8.encode(playlist);
        if (encoding == 'gzip') bytes = gzip.encode(bytes);
        if (encoding == 'deflate') bytes = zlib.encode(bytes);
        if (encoding != 'identity')
          request.response.headers.set('content-encoding', encoding);
        request.response.add(bytes);
        await request.response.close();
      });
      final origin = 'http://127.0.0.1:${server.port}/playlist.m3u8';
      final store = ProxySessionStore();
      final token = store.register(ProxySession(
          originalUrl: origin,
          referer: '',
          userAgent: '',
          pluginName: 'test',
          createdAt: DateTime.now()));
      final handler =
          VideoProxyHandler(sessionStore: store, httpClient: client);
      final response = await handler.handle(
          Request('GET', Uri.parse('http://localhost/proxy/$token')), token);
      final body = await response.readAsString();
      expect(response.statusCode, 200);
      expect(body, contains('#EXT-X-TARGETDURATION:10'));
      final child = body
          .split('\n')
          .firstWhere((line) => line.isNotEmpty && !line.startsWith('#'));
      final encoded = child.split('/').last;
      expect(utf8.decode(base64Url.decode(encoded)),
          'http://127.0.0.1:${server.port}/0000.ts');
    });
  }
}
