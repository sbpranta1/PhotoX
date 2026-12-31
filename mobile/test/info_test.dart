import 'package:flutter_test/flutter_test.dart';
import 'package:photox/features/viewer/info_format.dart';

void main() {
  final now = DateTime(2026, 12, 30, 21);

  test('date reads like Google Photos', () {
    expect(infoDate(DateTime(2026, 12, 30, 20, 38), -480, now: now), ('Dec 30', 'Today, 8:38 PM GMT-08:00'));
    expect(infoDate(DateTime(2026, 12, 29, 9, 5), null, now: now), ('Dec 29', 'Yesterday, 9:05 AM'));
    expect(infoDate(DateTime(2025, 7, 4, 12), 330, now: now), ('Jul 4, 2025', 'Fri, 12:00 PM GMT+05:30'));
  });

  test('camera and exposure', () {
    expect(cameraName('Apple', 'iPhone 16 Pro'), 'Apple iPhone 16 Pro');
    expect(cameraName('Canon', 'Canon EOS R5'), 'Canon EOS R5');
    expect(exposureLine(fNumber: 1.7799999713897705, exposureTime: '1/30', focalLength: 6.764999866485596, iso: 1000), 'ƒ/1.78  1/30  6.765mm  ISO1000');
    expect(exposureLine(fNumber: 8, exposureTime: '2', focalLength: 50, iso: null), 'ƒ/8  2s  50mm');
    expect(megapixelsShort(4284, 5712), '24.5MP');
  });

  test('album date span', () {
    expect(dateRange('2026-12-29T10:00:00', '2026-12-30T20:38:00', now: now), 'Dec 29 – 30');
    expect(dateRange('2026-11-02T10:00:00', '2026-12-30T20:38:00', now: now), 'Nov 2 – Dec 30');
    expect(dateRange('2025-12-30T10:00:00', '2026-01-02T08:00:00', now: now), 'Dec 30, 2025 – Jan 2, 2026');
    expect(dateRange('2026-12-30T10:00:00', '2026-12-30T11:00:00', now: now), 'Dec 30');
    expect(dateRange(null, '2026-12-30T11:00:00', now: now), isNull);
    expect(itemCount(1), '1 item');
    expect(itemCount(4), '4 items');
  });
}
