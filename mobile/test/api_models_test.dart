import 'package:flutter_test/flutter_test.dart';
import 'package:photox/api/models.g.dart';

void main() {
  // A real GET /api/assets/{id} response for an unedited photo. `edits` is a $ref to a component
  // typed ["object","null"]; the generator once treated it as required and the Info sheet crashed.
  final detail = <String, dynamic>{
    'id': '0505c27b-5588-4848-b94c-62ceeae78e3d',
    'ownerId': '1650b270-60b4-4fe0-b706-b30536bd1237',
    'type': 'image',
    'status': 'ready',
    'originalFilename': 'IMG_1000.png',
    'mimeType': 'image/png',
    'sizeBytes': 9540,
    'width': 600,
    'height': 400,
    'originalWidth': 600,
    'originalHeight': 400,
    'isLocked': false,
    'edits': null,
    'editedAt': null,
    'durationMs': null,
    'takenAt': '2026-12-26T10:00:00',
    'tzOffsetMin': -480,
    'latitude': null,
    'longitude': null,
    'city': null,
    'state': null,
    'country': null,
    'cameraMake': null,
    'cameraModel': null,
    'lensModel': null,
    'fNumber': null,
    'exposureTime': null,
    'iso': null,
    'focalLength': null,
    'description': null,
    'thumbhash': 'V0oKJZqJdnd7iHdwiHd4eXl+gPdn',
    'isFavorite': false,
    'isArchived': false,
    'deletedAt': null,
    'createdAt': '2026-12-27T08:29:12.802Z',
    'hasEncodedVideo': false,
    'albums': <dynamic>[],
    'owned': true,
    'ownerName': 'Chillout',
    'fromPartner': false,
  };

  test('AssetDetail decodes a photo without edits', () {
    final a = AssetDetail.fromJson(detail);
    expect(a.edits, isNull);
    expect(a.width, 600);
    expect(a.toJson()['edits'], isNull);
  });

  test('AssetDetail decodes edits when present', () {
    final a = AssetDetail.fromJson({
      ...detail,
      'edits': {'rotate': 90, 'flipH': false},
    });
    expect(a.edits, isNotNull);
  });
}
