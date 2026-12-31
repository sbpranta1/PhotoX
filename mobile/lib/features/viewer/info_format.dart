/// Text for the Info sheet, kept apart from the widgets so it can be tested.
library;

import '../../core/format.dart';

/// "Dec 30" (with the year when it is not this year) and
/// "Today, 8:38 PM GMT-08:00", like Google Photos.
(String, String) infoDate(DateTime d, double? tzOffsetMin, {DateTime? now}) {
  final n = now ?? DateTime.now();
  final title = '${shortMonths[d.month - 1]} ${d.day}${d.year == n.year ? '' : ', ${d.year}'}';
  final today = DateTime(n.year, n.month, n.day);
  final diff = today.difference(DateTime(d.year, d.month, d.day)).inDays;
  const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  final rel = diff == 0 ? 'Today' : diff == 1 ? 'Yesterday' : weekdays[d.weekday - 1];
  final tz = tzOffsetMin == null ? '' : ' ${gmtOffset(tzOffsetMin.toInt())}';
  return (title, '$rel, ${clock(d)}$tz');
}

/// "GMT-08:00".
String gmtOffset(int minutes) {
  final a = minutes.abs();
  return 'GMT${minutes >= 0 ? '+' : '-'}${(a ~/ 60).toString().padLeft(2, '0')}:${(a % 60).toString().padLeft(2, '0')}';
}

/// "Apple iPhone 16 Pro"; the make is left out when the model already starts with it.
String cameraName(String? make, String? model) {
  final mk = make?.trim() ?? '', md = model?.trim() ?? '';
  if (mk.isNotEmpty && md.toLowerCase().startsWith(mk.toLowerCase())) return md;
  return [mk, md].where((s) => s.isNotEmpty).join(' ');
}

String _trim(double v, int digits) {
  var s = v.toStringAsFixed(digits);
  if (s.contains('.')) s = s.replaceFirst(RegExp(r'\.?0+$'), '');
  return s;
}

/// "ƒ/1.78  1/30  6.765mm  ISO1000".
String exposureLine({double? fNumber, String? exposureTime, double? focalLength, double? iso}) => [
  if (fNumber != null) 'ƒ/${_trim(fNumber, 2)}',
  if (exposureTime != null && exposureTime.isNotEmpty) exposureTime.contains('/') ? exposureTime : '${exposureTime}s',
  if (focalLength != null) '${_trim(focalLength, 3)}mm',
  if (iso != null) 'ISO${iso.toInt()}',
].join('  ');

/// "24.5MP".
String megapixelsShort(double w, double h) => '${_trim(w * h / 1e6, 1)}MP';

String itemCount(int n) => '$n item${n == 1 ? '' : 's'}';

/// "Dec 29 – 30", "Nov 2 – Dec 30", "Dec 30, 2025 – Jan 2, 2026" (album date span).
String? dateRange(String? start, String? end, {DateTime? now}) {
  final a = start == null ? null : DateTime.tryParse(start);
  final b = end == null ? null : DateTime.tryParse(end);
  if (a == null || b == null) return null;
  final n = now ?? DateTime.now();
  final years = a.year != b.year || b.year != n.year;
  String md(DateTime d) => '${shortMonths[d.month - 1]} ${d.day}';
  String full(DateTime d) => years ? '${md(d)}, ${d.year}' : md(d);
  if (a.year == b.year && a.month == b.month && a.day == b.day) return full(a);
  if (!years && a.month == b.month) return '${md(a)} – ${b.day}';
  return '${full(a)} – ${full(b)}';
}
