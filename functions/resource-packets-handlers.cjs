'use strict';

const { createResourcePacketsService, PacketError } = require('./resource-packets-core.cjs');

function buildQueryInput(data) {
  if (data.view === 'family') {
    const teamId = typeof data.teamId === 'string' ? data.teamId.trim() : '';
    const playerId = typeof data.playerId === 'string' ? data.playerId.trim() : '';
    if (!teamId || !playerId) {
      throw new PacketError('invalid-argument', 'A team and player are required for family packet reads.');
    }
    const sanitized = {
      view: 'family',
      teamId,
      playerId
    };
    if (data.assignmentId !== undefined && data.assignmentId !== null && data.assignmentId !== '') {
      sanitized.assignmentId = data.assignmentId;
    }
    if (data.cursors !== undefined && data.cursors !== null && typeof data.cursors === 'object' && !Array.isArray(data.cursors)) {
      sanitized.cursors = {
        ...(Object.hasOwn(data.cursors, 'tasks') ? { tasks: data.cursors.tasks } : {})
      };
    }
    return sanitized;
  }
  return data;
}

function createResourcePacketHandlers({ functions, db, auth, enabled, service: injectedService = null }) {
  const service = injectedService || createResourcePacketsService({ db, auth, enabled });
  return Object.fromEntries(['command', 'query'].map((method) => [method, functions.https.onCall(async (data, context) => {
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new functions.https.HttpsError('invalid-argument', 'A packet request is required.');
    }
    try {
      const payload = method === 'query' ? buildQueryInput(data) : data;
      return await service[method](payload, context);
    } catch (error) {
      if (error instanceof PacketError) throw new functions.https.HttpsError(error.code, error.message);
      // Never return private documents, account details or provider errors.
      throw new functions.https.HttpsError('internal', 'The packet could not be loaded or saved. Retry with the same request.');
    }
  })]));
}

module.exports = { buildQueryInput, createResourcePacketHandlers };
