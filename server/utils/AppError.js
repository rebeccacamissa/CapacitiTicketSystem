'use strict';

class AppError extends Error {
  /**
   * @param {number} status  HTTP status
   * @param {string} code    Stable machine-readable error code
   * @param {string} message Human-readable message
   * @param {object} [details]
   */
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const badRequest = (msg, details) => new AppError(400, 'VALIDATION_ERROR', msg, details);
const unauthorized = (msg = 'Authentication required') => new AppError(401, 'UNAUTHENTICATED', msg);
const forbidden = (msg = 'You do not have permission to do that') => new AppError(403, 'FORBIDDEN', msg);
const notFound = (msg = 'Not found') => new AppError(404, 'NOT_FOUND', msg);
const conflict = (code, msg, details) => new AppError(409, code, msg, details);

/**
 * Map SQLite RAISE(ABORT, 'CODE: message') errors from our triggers to API errors.
 * This is how DB-level enforcement surfaces to clients.
 */
const DB_ERROR_CODES = {
  ILLEGAL_TRANSITION: 409,
  ASSIGNEE_REQUIRED: 409,
  RESOLUTION_REQUIRED: 409,
  AUDIT_REQUIRED: 409,
  INVALID_ASSIGNEE: 409,
  AUDIT_LOG_IMMUTABLE: 409,
  STAGE_ALREADY_SET: 409,
  STAGE_UNCHANGED: 409,
  STAGE_STALE: 409,
  STAGE_SKIP: 409,
  STAGE_DIRECTION: 409,
  STAGE_AUDIT_REQUIRED: 409,
  STAGE_ROLLBACK_NOT_AUTHORISED: 403,
  STAGE_OVERRIDE_ADMIN_ONLY: 403,
  STAGE_REASON_REQUIRED: 400,
  SIGNOFF_REQUIRED: 409,
  SIGNOFF_STAGE: 409,
  SIGNOFF_NOT_AUTHORISED: 403,
  STAGE_NOT_AUTHORISED: 403,
  SCORECARD_NOT_AUTHORISED: 403,
  SCORECARD_CANDIDATE: 400,
  SCORECARD_CRITERION: 400,
  SCORECARD_SCORE: 400,
  SCORECARD_SCORES: 400,
  SCORECARD_TICKET: 400,
  SCORECARD_MILESTONE: 400,
  SCORECARD_IMMUTABLE: 409,
  SCORECARD_ACTOR_REQUIRED: 409,
};

function fromDbError(err) {
  const msg = String(err && err.message);
  const match = msg.match(/\b([A-Z_]+): (.+)$/m);
  if (match && DB_ERROR_CODES[match[1]]) {
    return new AppError(DB_ERROR_CODES[match[1]], `DB_${match[1]}`, match[2], {
      enforcedBy: 'database-trigger',
    });
  }
  // Postgres SQLSTATE codes
  if (err?.code === '23505') return conflict('DUPLICATE', 'That record already exists');
  if (err?.code === '23503') return badRequest('A referenced record does not exist');
  if (err?.code === '23514' || err?.code === '23502') return badRequest('A field failed database validation');
  if (err?.code === '22P02' || err?.code === '22007' || err?.code === '22008') return badRequest('A value has the wrong format');
  return null;
}

module.exports = { AppError, badRequest, unauthorized, forbidden, notFound, conflict, fromDbError };
