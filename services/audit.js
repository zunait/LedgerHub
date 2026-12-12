/**
 * Persists an immutable audit trail entry for financial and membership mutations.
 */
function recordAuditLog(
  db,
  { actorUserId = null, entityType, entityId, action, before = null, after = null, req = null }
) {
  const requestId = req?.requestId || null;
  const ipAddress = req ? req.ip || req.socket?.remoteAddress || '' : '';

  db.prepare(
    `INSERT INTO audit_logs
       (actor_user_id, entity_type, entity_id, action, before_json, after_json, request_id, ip_address)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    actorUserId,
    entityType,
    Number(entityId),
    action,
    before !== null && before !== undefined ? JSON.stringify(before) : null,
    after !== null && after !== undefined ? JSON.stringify(after) : null,
    requestId,
    String(ipAddress).slice(0, 64)
  );
}

module.exports = {
  recordAuditLog,
};
