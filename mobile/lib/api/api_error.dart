import 'package:dio/dio.dart';

/// A server or network failure turned into something a person can read.
class ApiError implements Exception {
  const ApiError(this.code, this.message, {this.status, this.retryAfter});

  /// Server error code (e.g. `INVALID_CREDENTIALS`, `VAULT_SEALED`) or a local one
  /// (`OFFLINE`, `TIMEOUT`, `TLS`, `CANCELLED`, `UNKNOWN`).
  final String code;
  final String message;
  final int? status;
  final Duration? retryAfter;

  bool get isUnauthorized => status == 401;
  bool get isVaultSealed => code == 'VAULT_SEALED';
  bool get isOffline => code == 'OFFLINE' || code == 'TIMEOUT';

  @override
  String toString() => message;

  static ApiError from(Object error) {
    if (error is ApiError) return error;
    if (error is! DioException) return ApiError('UNKNOWN', error.toString());
    switch (error.type) {
      case DioExceptionType.cancel:
        return const ApiError('CANCELLED', 'Cancelled');
      case DioExceptionType.connectionTimeout:
      case DioExceptionType.sendTimeout:
      case DioExceptionType.receiveTimeout:
      case DioExceptionType.transformTimeout:
        return const ApiError('TIMEOUT', 'The server took too long to answer. Check your connection.');
      case DioExceptionType.badCertificate:
        return const ApiError('TLS', 'The server certificate is not trusted.');
      case DioExceptionType.connectionError:
        // dart:io types are not available on web, so match by name.
        final inner = '${error.error}';
        if (inner.contains('HandshakeException') || inner.contains('TlsException') || inner.contains('CERTIFICATE')) {
          return const ApiError('TLS', 'Secure connection failed. Is this the right address?');
        }
        return const ApiError('OFFLINE', 'Cannot reach the server. Check the address and your connection.');
      case DioExceptionType.badResponse:
      case DioExceptionType.unknown:
        break;
    }
    final res = error.response;
    final status = res?.statusCode;
    final retry = int.tryParse(res?.headers.value('retry-after') ?? '');
    final data = res?.data;
    if (data is Map && data['error'] is Map) {
      final e = data['error'] as Map;
      return ApiError(
        '${e['code'] ?? 'ERROR'}',
        '${e['message'] ?? 'Something went wrong'}',
        status: status,
        retryAfter: retry == null ? null : Duration(seconds: retry),
      );
    }
    if (status == null) {
      return ApiError('OFFLINE', 'Cannot reach the server (${error.message ?? 'no response'}).');
    }
    return ApiError(
      'HTTP_$status',
      switch (status) {
        401 => 'Your session has ended. Please sign in again.',
        403 => 'You do not have access to that.',
        404 => 'Not found. This may not be a PhotoX server.',
        413 => 'That file is too large for the server.',
        429 => 'Too many attempts. Wait a moment and try again.',
        >= 500 => 'The server had a problem ($status). Try again shortly.',
        _ => 'Request failed ($status).',
      },
      status: status,
      retryAfter: retry == null ? null : Duration(seconds: retry),
    );
  }
}
