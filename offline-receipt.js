'use strict';
const { createHash } = require('node:crypto');

function draftReceiptHash({ year, grade, section, subject, dept, subjectId, term, policyVersion, revision, activity }) {
  const payload = [year, grade, section, subject, dept, subjectId ?? null, Number(term),
    policyVersion ?? null, revision, activity];
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function receiptProof(schoolId, accountId, operationId, operationType, receiptId, outcome, payloadSha256) {
  return { schoolId: String(schoolId), accountId: String(accountId), operationId, operationType,
    receiptId, outcome, payloadSha256 };
}

module.exports = { draftReceiptHash, receiptProof };
