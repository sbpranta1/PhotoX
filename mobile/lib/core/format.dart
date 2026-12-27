/// Small, dependency-free date and size formatting (English for now; the
/// strings live here so localization later is one file).
library;

const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const shortMonths = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const _weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const _weekdaysLong = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

(int, int) _ym(String ym) {
  final y = ym.length >= 4 ? int.tryParse(ym.substring(0, 4)) : null;
  final m = ym.length >= 7 ? int.tryParse(ym.substring(5, 7)) : null;
  return (y ?? 1970, (m ?? 1).clamp(1, 12));
}

/// "March" for this year, "March 2023" otherwise.
String monthTitle(String ym, {DateTime? now}) {
  final (y, m) = _ym(ym);
  return y == (now ?? DateTime.now()).year ? monthNames[m - 1] : '${monthNames[m - 1]} $y';
}

/// Always "March 2023" (scrubber bubble).
String monthYear(String ym) {
  final (y, m) = _ym(ym);
  return '${monthNames[m - 1]} $y';
}

int yearOf(String ym) => _ym(ym).$1;

/// "Today", "Yesterday", "Sat, Mar 9" or "Sat, Mar 9, 2023".
String dayTitle(DateTime d, {DateTime? now}) {
  final n = now ?? DateTime.now();
  final today = DateTime(n.year, n.month, n.day);
  final diff = today.difference(DateTime(d.year, d.month, d.day)).inDays;
  if (diff == 0) return 'Today';
  if (diff == 1) return 'Yesterday';
  final base = '${_weekdays[d.weekday - 1]}, ${shortMonths[d.month - 1]} ${d.day}';
  return d.year == n.year ? base : '$base, ${d.year}';
}

String clock(DateTime d) {
  final h = d.hour % 12 == 0 ? 12 : d.hour % 12;
  return '$h:${d.minute.toString().padLeft(2, '0')} ${d.hour < 12 ? 'AM' : 'PM'}';
}

/// "Saturday, March 9, 2024" and "3:42 PM".
(String, String) fullDate(DateTime d) => ('${_weekdaysLong[d.weekday - 1]}, ${monthNames[d.month - 1]} ${d.day}, ${d.year}', clock(d));

/// "Mar 9, 2024".
String shortDate(DateTime d) => '${shortMonths[d.month - 1]} ${d.day}, ${d.year}';

/// "0:07", "12:30", "1:02:03".
String duration(double ms) {
  final s = (ms / 1000).round();
  final h = s ~/ 3600, m = (s % 3600) ~/ 60, sec = s % 60;
  final ss = sec.toString().padLeft(2, '0');
  return h > 0 ? '$h:${m.toString().padLeft(2, '0')}:$ss' : '$m:$ss';
}

String bytes(double b) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  var v = b;
  var i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return '${v.toStringAsFixed(v >= 100 || i == 0 ? 0 : 1)} ${units[i]}';
}

String megapixels(double w, double h) {
  final mp = w * h / 1e6;
  return mp >= 1 ? '${mp.toStringAsFixed(mp >= 10 ? 0 : 1)} MP' : '${w.toInt()} x ${h.toInt()}';
}

/// Lens name without what the Info sheet already shows: the camera model and a trailing
/// "6.765mm f/1.78" ("iPhone 16 Pro back triple camera 6.765mm f/1.78" -> "Back triple camera").
String? lensLabel(String? lens, String? model) {
  if (lens == null) return null;
  var s = lens.trim();
  if (model != null && model.isNotEmpty && s.toLowerCase().startsWith(model.toLowerCase())) s = s.substring(model.length).trim();
  s = s.replaceAll(RegExp(r'\s+\d+(\.\d+)?\s*mm(\s+f/\d+(\.\d+)?)?$', caseSensitive: false), '').trim();
  if (s.isEmpty) return null;
  return s[0].toUpperCase() + s.substring(1);
}
