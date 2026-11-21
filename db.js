const path = require('path');
const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');

const dataDir = path.join(__dirname, 'data');
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

const dbPath = process.env.DATABASE_PATH || path.join(dataDir, 'guardian.db');
const db = new DatabaseSync(dbPath);

db.exec(`
  CREATE TABLE IF NOT EXISTS parents (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    salt TEXT NOT NULL,
    name TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS devices (
    id TEXT PRIMARY KEY,
    parent_id TEXT NOT NULL,
    name TEXT NOT NULL,
    model TEXT,
    android_version TEXT,
    paired_at INTEGER NOT NULL,
    is_locked INTEGER NOT NULL DEFAULT 0,
    policy_json TEXT NOT NULL,
    telemetry_json TEXT,
    device_token TEXT
  );

  CREATE TABLE IF NOT EXISTS pending_codes (
    code TEXT PRIMARY KEY,
    parent_id TEXT NOT NULL,
    child_name TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS telemetry_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id TEXT NOT NULL,
    telemetry_json TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS pending_commands (
    command_id TEXT PRIMARY KEY,
    device_id TEXT NOT NULL,
    type TEXT NOT NULL,
    payload_json TEXT,
    status TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS active_sos (
    alert_id TEXT PRIMARY KEY,
    device_id TEXT NOT NULL,
    alert_json TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    resolved INTEGER NOT NULL DEFAULT 0
  );
`);

function formatDevice(row) {
  if (!row) return null;
  let policy = {};
  let telemetry = null;
  try {
    policy = JSON.parse(row.policy_json);
  } catch (e) {
    policy = {};
  }
  try {
    if (row.telemetry_json) {
      telemetry = JSON.parse(row.telemetry_json);
    }
  } catch (e) {
    telemetry = null;
  }
  return {
    id: row.id,
    parentId: row.parent_id,
    name: row.name,
    model: row.model,
    androidVersion: row.android_version,
    pairedAt: row.paired_at,
    isLocked: row.is_locked === 1,
    deviceToken: row.device_token || null,
    policy: policy,
    telemetry: telemetry,
    activeSos: null
  };
}

const dbOps = {
  createParent(parent) {
    const stmt = db.prepare(`
      INSERT INTO parents (id, email, password_hash, salt, name, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    stmt.run(parent.id, parent.email.toLowerCase().trim(), parent.passwordHash, parent.salt, parent.name.trim(), parent.createdAt);
    return parent;
  },

  findParentByEmail(email) {
    if (!email) return null;
    const stmt = db.prepare(`SELECT * FROM parents WHERE LOWER(email) = LOWER(?)`);
    const row = stmt.get(email.trim());
    if (!row) return null;
    return {
      id: row.id,
      email: row.email,
      passwordHash: row.password_hash,
      salt: row.salt,
      name: row.name,
      createdAt: row.created_at
    };
  },

  findParentById(id) {
    if (!id) return null;
    const stmt = db.prepare(`SELECT * FROM parents WHERE id = ?`);
    const row = stmt.get(id);
    if (!row) return null;
    return {
      id: row.id,
      email: row.email,
      name: row.name,
      createdAt: row.created_at
    };
  },

  getDevicesByParentId(parentId) {
    const stmt = db.prepare(`SELECT * FROM devices WHERE parent_id = ?`);
    const rows = stmt.all(parentId);
    return rows.map(formatDevice);
  },

  getAllDevices() {
    const stmt = db.prepare(`SELECT * FROM devices`);
    const rows = stmt.all();
    return rows.map(formatDevice);
  },

  getDeviceById(id) {
    const stmt = db.prepare(`SELECT * FROM devices WHERE id = ?`);
    const row = stmt.get(id);
    return formatDevice(row);
  },

  saveDevice(device) {
    const stmt = db.prepare(`
      INSERT OR REPLACE INTO devices (id, parent_id, name, model, android_version, paired_at, is_locked, policy_json, telemetry_json, device_token)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const isLockedInt = device.isLocked ? 1 : 0;
    const policyStr = JSON.stringify(device.policy || {});
    const telemetryStr = device.telemetry ? JSON.stringify(device.telemetry) : null;
    stmt.run(
      device.id,
      device.parentId,
      device.name,
      device.model || '',
      device.androidVersion || '',
      device.pairedAt || Date.now(),
      isLockedInt,
      policyStr,
      telemetryStr,
      device.deviceToken || null
    );
  },

  updateDeviceLock(deviceId, isLocked) {
    const stmt = db.prepare(`UPDATE devices SET is_locked = ? WHERE id = ?`);
    stmt.run(isLocked ? 1 : 0, deviceId);
  },

  updateDevicePolicy(deviceId, policy) {
    const stmt = db.prepare(`UPDATE devices SET policy_json = ? WHERE id = ?`);
    stmt.run(JSON.stringify(policy), deviceId);
  },

  updateDeviceTelemetry(deviceId, telemetry) {
    const stmt = db.prepare(`UPDATE devices SET telemetry_json = ? WHERE id = ?`);
    stmt.run(JSON.stringify(telemetry), deviceId);
  },

  savePairingCode(code, parentId, childName, expiresAt) {
    const stmt = db.prepare(`
      INSERT OR REPLACE INTO pending_codes (code, parent_id, child_name, expires_at)
      VALUES (?, ?, ?, ?)
    `);
    stmt.run(code, parentId, childName, expiresAt);
  },

  getPairingCode(code) {
    const stmt = db.prepare(`SELECT * FROM pending_codes WHERE code = ?`);
    const row = stmt.get(code);
    if (!row) return null;
    return {
      code: row.code,
      parentId: row.parent_id,
      childName: row.child_name,
      expiresAt: row.expires_at
    };
  },

  deletePairingCode(code) {
    const stmt = db.prepare(`DELETE FROM pending_codes WHERE code = ?`);
    stmt.run(code);
  },

  cleanupExpiredCodes() {
    const stmt = db.prepare(`DELETE FROM pending_codes WHERE expires_at < ?`);
    stmt.run(Date.now());
  },

  saveTelemetryHistory(deviceId, telemetry) {
    const stmt = db.prepare(`
      INSERT INTO telemetry_history (device_id, telemetry_json, created_at)
      VALUES (?, ?, ?)
    `);
    stmt.run(deviceId, JSON.stringify(telemetry), Date.now());
  },

  getTelemetryHistory(deviceId, limit = 50) {
    const stmt = db.prepare(`
      SELECT telemetry_json FROM telemetry_history
      WHERE device_id = ?
      ORDER BY id DESC
      LIMIT ?
    `);
    const rows = stmt.all(deviceId, limit);
    return rows.reverse().map(r => {
      try {
        return JSON.parse(r.telemetry_json);
      } catch (e) {
        return null;
      }
    }).filter(Boolean);
  },

  savePendingCommand(command) {
    const stmt = db.prepare(`
      INSERT OR REPLACE INTO pending_commands (command_id, device_id, type, payload_json, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    stmt.run(
      command.commandId,
      command.deviceId,
      command.type,
      command.payload ? JSON.stringify(command.payload) : null,
      command.status || 'PENDING',
      command.createdAt || Date.now()
    );
  },

  getPendingCommands(deviceId) {
    const stmt = db.prepare(`
      SELECT * FROM pending_commands
      WHERE device_id = ? AND status = 'PENDING'
      ORDER BY created_at ASC
    `);
    const rows = stmt.all(deviceId);
    return rows.map(r => {
      let payload = null;
      try {
        if (r.payload_json) payload = JSON.parse(r.payload_json);
      } catch (e) {
        payload = null;
      }
      return {
        commandId: r.command_id,
        deviceId: r.device_id,
        type: r.type,
        payload: payload,
        status: r.status,
        createdAt: r.created_at
      };
    });
  },

  deletePendingCommand(commandId) {
    const stmt = db.prepare(`DELETE FROM pending_commands WHERE command_id = ?`);
    stmt.run(commandId);
  },

  saveSosAlert(alert) {
    const stmt = db.prepare(`
      INSERT OR REPLACE INTO active_sos (alert_id, device_id, alert_json, created_at, resolved)
      VALUES (?, ?, ?, ?, ?)
    `);
    stmt.run(alert.alertId, alert.deviceId, JSON.stringify(alert), alert.timestamp || Date.now(), alert.resolved ? 1 : 0);
  },

  getActiveSosByDevice(deviceId) {
    const stmt = db.prepare(`
      SELECT alert_json FROM active_sos
      WHERE device_id = ? AND resolved = 0
      ORDER BY created_at DESC
      LIMIT 1
    `);
    const row = stmt.get(deviceId);
    if (!row) return null;
    try {
      return JSON.parse(row.alert_json);
    } catch (e) {
      return null;
    }
  },

  getActiveSosById(alertId) {
    const stmt = db.prepare(`SELECT * FROM active_sos WHERE alert_id = ?`);
    const row = stmt.get(alertId);
    if (!row) return null;
    try {
      return JSON.parse(row.alert_json);
    } catch (e) {
      return null;
    }
  },

  resolveSosAlert(alertId) {
    const stmt = db.prepare(`UPDATE active_sos SET resolved = 1 WHERE alert_id = ?`);
    stmt.run(alertId);
  }
};

module.exports = dbOps;
