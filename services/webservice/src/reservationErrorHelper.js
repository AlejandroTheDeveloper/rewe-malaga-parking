/**
 * Strict 409 conflict detection, HTTP error normalization, and reservation
 * execution guardrails for REWE ParkingTA.
 *
 * Ensures capacity conflicts (409 / PARKING_FULL / RESERVATION_OVERLAP /
 * SLOT_TYPE_UNAVAILABLE) are never swallowed into fake PB-AUTO / PB-VIS slots.
 */

const STRICT_CONFLICT_CODES = Object.freeze([
  'PARKING_FULL',
  'RESERVATION_OVERLAP',
  'SLOT_TYPE_UNAVAILABLE',
]);

const DEFAULT_CONFLICT_MESSAGES = Object.freeze({
  PARKING_FULL: 'No parking spots are currently available at Málaga TechPark PTA.',
  RESERVATION_OVERLAP: 'This vehicle or time window overlaps an existing parking reservation.',
  SLOT_TYPE_UNAVAILABLE: 'No parking bays of the requested vehicle type are currently available.',
});

/**
 * Extracts a structured conflict code from an error object if present.
 * @param {unknown} err
 * @returns {string | undefined}
 */
function extractErrorCode(err) {
  if (!err || typeof err !== 'object') return undefined;
  return err.details?.code || err.details?.details?.code || err.code;
}

/**
 * Returns true if the error represents a strict parking conflict (HTTP 409 or
 * known conflict domain code).
 * @param {unknown} err
 * @returns {boolean}
 */
function isStrictConflictError(err) {
  if (!err || typeof err !== 'object') return false;
  if (err.status === 409 || err.statusCode === 409) return true;
  const code = extractErrorCode(err);
  return typeof code === 'string' && STRICT_CONFLICT_CODES.includes(code);
}

/**
 * Normalizes any conflict error into a standard HTTP 409 Error with `.status`,
 * `.code`, and `.details`.
 * @param {unknown} err
 * @returns {Error & { status: number, statusCode: number, code: string, details: Record<string, unknown> }}
 */
function buildConflictHttpError(err) {
  const rawCode = extractErrorCode(err);
  const code =
    typeof rawCode === 'string' && STRICT_CONFLICT_CODES.includes(rawCode)
      ? rawCode
      : typeof rawCode === 'string' && rawCode
        ? rawCode
        : 'PARKING_FULL';

  const rawMessage =
    err && typeof err === 'object' && typeof err.message === 'string' ? err.message.trim() : '';
  const message =
    rawMessage || DEFAULT_CONFLICT_MESSAGES[code] || DEFAULT_CONFLICT_MESSAGES.PARKING_FULL;

  const conflictErr = new Error(message);
  conflictErr.name = 'ConflictError';
  conflictErr.status = 409;
  conflictErr.statusCode = 409;
  conflictErr.code = code;

  const existingDetails =
    err && typeof err === 'object' && err.details && typeof err.details === 'object'
      ? err.details
      : {};
  conflictErr.details = {
    ...existingDetails,
    code,
  };

  return conflictErr;
}

/**
 * Checks status capacity before attempting a reservation and throws a strict
 * HTTP 409 PARKING_FULL error if available slots are <= 0.
 * @param {Record<string, any> | null | undefined} status
 * @param {{ isReaderMode?: boolean }} [options]
 */
function assertCapacityAvailable(status, { isReaderMode = false } = {}) {
  if (!status || typeof status !== 'object') return;

  const available =
    typeof status.availableSlots === 'number'
      ? status.availableSlots
      : typeof status.availableSpots === 'number'
        ? status.availableSpots
        : null;

  if (available !== null && available <= 0) {
    throw buildConflictHttpError({
      code: 'PARKING_FULL',
      message: 'Parking is currently full (0 spots available). Cannot confirm reservation.',
      details: {
        code: 'PARKING_FULL',
        availableSlots: available,
        isReaderMode: Boolean(isReaderMode),
      },
    });
  }
}

/**
 * Determines whether an error indicates the reader service is unreachable at
 * the network/transport layer (e.g. ECONNREFUSED in local mock mode).
 * @param {unknown} err
 * @returns {boolean}
 */
function isReaderUnreachableError(err) {
  if (!err || typeof err !== 'object') return false;
  if (typeof err.status === 'number' || typeof err.statusCode === 'number') {
    return false;
  }
  const code = err.code || err.cause?.code;
  const networkCodes = [
    'ECONNREFUSED',
    'ENOTFOUND',
    'ECONNRESET',
    'ETIMEDOUT',
    'EHOSTUNREACH',
    'UND_ERR_CONNECT_TIMEOUT',
  ];
  if (typeof code === 'string' && networkCodes.includes(code)) return true;

  const msg = typeof err.message === 'string' ? err.message : '';
  return (
    err.name === 'FetchError' ||
    msg.includes('ECONNREFUSED') ||
    msg.includes('fetch failed')
  );
}

/**
 * Executes a reservation via parkingReader with strict 409 and reader-mode
 * guardrails. Only invokes fallbackSave when the reader is unreachable (or in
 * mock mode) AND currentStatus has availableSpots > 0.
 *
 * @param {object} params
 * @param {object} params.parkingReader
 * @param {object} params.payload
 * @param {string} [params.siteId]
 * @param {object} [params.currentStatus]
 * @param {Function} [params.fallbackSave]
 */
async function executeStrictReservation({
  parkingReader,
  payload,
  siteId,
  currentStatus,
  fallbackSave,
}) {
  const isReaderMode = process.env.PARKING_MODE === 'reader';
  assertCapacityAvailable(currentStatus, { isReaderMode });

  try {
    if (parkingReader && typeof parkingReader.createReservation === 'function') {
      return await parkingReader.createReservation(payload, siteId);
    }
    const mockErr = new Error('ParkingReader client unavailable');
    mockErr.code = 'ECONNREFUSED';
    throw mockErr;
  } catch (err) {
    if (isStrictConflictError(err)) {
      throw buildConflictHttpError(err);
    }

    const httpStatus = err?.status || err?.statusCode;
    if (isReaderMode && typeof httpStatus === 'number' && httpStatus >= 400 && httpStatus < 500) {
      throw err;
    }

    const canAttemptFallback = isReaderUnreachableError(err) || !isReaderMode;
    if (!canAttemptFallback) {
      throw err;
    }

    const availableSpots =
      typeof currentStatus?.availableSpots === 'number'
        ? currentStatus.availableSpots
        : typeof currentStatus?.availableSlots === 'number'
          ? currentStatus.availableSlots
          : 0;

    if (availableSpots <= 0) {
      throw buildConflictHttpError({
        code: 'PARKING_FULL',
        message: 'Parking is currently full (0 spots available). Fallback reservation blocked.',
        details: {
          code: 'PARKING_FULL',
          availableSpots,
          isReaderMode,
        },
      });
    }

    if (typeof fallbackSave === 'function') {
      return await fallbackSave();
    }

    throw err;
  }
}

module.exports = {
  STRICT_CONFLICT_CODES,
  isStrictConflictError,
  buildConflictHttpError,
  assertCapacityAvailable,
  isReaderUnreachableError,
  executeStrictReservation,
};
