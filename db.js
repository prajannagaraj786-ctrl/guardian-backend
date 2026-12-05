const admin = require('firebase-admin');

let serviceAccount = null;
const serviceAccountEnv = process.env.FIREBASE_SERVICE_ACCOUNT;

if (serviceAccountEnv) {
  try {
    serviceAccount = typeof serviceAccountEnv === 'string'
      ? JSON.parse(serviceAccountEnv)
      : serviceAccountEnv;
  } catch (err) {
    console.error('Failed to parse FIREBASE_SERVICE_ACCOUNT JSON string:', err.message);
  }
}

if (!admin.apps.length) {
  if (serviceAccount) {
    if (serviceAccount.private_key && typeof serviceAccount.private_key === 'string') {
      serviceAccount.private_key = serviceAccount.private_key.replace(/\\n/g, '\n');
    }
    admin.initializeApp({
      credential: admin.credential.cert(serviceAccount)
    });
  } else {
    try {
      admin.initializeApp();
    } catch (err) {
      console.warn('Firebase initialized without explicit credentials:', err.message);
    }
  }
}

const firestore = admin.firestore();
try {
  firestore.settings({ ignoreUndefinedProperties: true });
} catch (e) {
  // Ignore settings error if already initialized
}

function formatDevice(docData) {
  if (!docData) return null;
  return {
    id: docData.id,
    parentId: docData.parentId || docData.parent_id,
    name: docData.name,
    model: docData.model || '',
    androidVersion: docData.androidVersion || docData.android_version || '',
    pairedAt: docData.pairedAt || docData.paired_at || 0,
    isLocked: Boolean(docData.isLocked || docData.is_locked),
    deviceToken: docData.deviceToken || docData.device_token || null,
    policy: docData.policy || {},
    telemetry: docData.telemetry || null,
    activeSos: null
  };
}

const dbOps = {
  async createParent(parent) {
    const data = {
      id: parent.id,
      email: parent.email.toLowerCase().trim(),
      passwordHash: parent.passwordHash,
      salt: parent.salt,
      name: parent.name.trim(),
      createdAt: parent.createdAt
    };
    await firestore.collection('parents').doc(parent.id).set(data);
    return parent;
  },

  async findParentByEmail(email) {
    if (!email) return null;
    const cleanEmail = email.toLowerCase().trim();
    const snapshot = await firestore.collection('parents')
      .where('email', '==', cleanEmail)
      .limit(1)
      .get();
    if (snapshot.empty) return null;
    const doc = snapshot.docs[0];
    const data = doc.data();
    return {
      id: data.id || doc.id,
      email: data.email,
      passwordHash: data.passwordHash || data.password_hash,
      salt: data.salt,
      name: data.name,
      createdAt: data.createdAt || data.created_at
    };
  },

  async findParentById(id) {
    if (!id) return null;
    const doc = await firestore.collection('parents').doc(id).get();
    if (!doc.exists) return null;
    const data = doc.data();
    return {
      id: data.id || doc.id,
      email: data.email,
      name: data.name,
      createdAt: data.createdAt || data.created_at
    };
  },

  async getDevicesByParentId(parentId) {
    const snapshot = await firestore.collection('devices')
      .where('parentId', '==', parentId)
      .get();
    const results = [];
    snapshot.forEach(doc => {
      results.push(formatDevice(doc.data()));
    });
    return results;
  },

  async getAllDevices() {
    const snapshot = await firestore.collection('devices').get();
    const results = [];
    snapshot.forEach(doc => {
      results.push(formatDevice(doc.data()));
    });
    return results;
  },

  async getDeviceById(id) {
    if (!id) return null;
    const doc = await firestore.collection('devices').doc(id).get();
    if (!doc.exists) return null;
    return formatDevice(doc.data());
  },

  async saveDevice(device) {
    const isLocked = Boolean(device.isLocked);
    const policy = device.policy || {};
    const telemetry = device.telemetry || null;
    const deviceData = {
      id: device.id,
      parentId: device.parentId,
      name: device.name,
      model: device.model || '',
      androidVersion: device.androidVersion || '',
      pairedAt: device.pairedAt || Date.now(),
      isLocked,
      deviceToken: device.deviceToken || null,
      policy,
      telemetry
    };
    await firestore.collection('devices').doc(device.id).set(deviceData, { merge: true });
    await firestore.collection('policies').doc(device.id).set({
      deviceId: device.id,
      ...policy,
      updatedAt: Date.now()
    }, { merge: true });
    if (telemetry) {
      await firestore.collection('telemetry').doc(device.id).set({
        deviceId: device.id,
        ...telemetry,
        updatedAt: Date.now()
      }, { merge: true });
    }
  },

  async updateDeviceLock(deviceId, isLocked) {
    await firestore.collection('devices').doc(deviceId).set({
      isLocked: Boolean(isLocked)
    }, { merge: true });
  },

  async updateDevicePolicy(deviceId, policy) {
    await firestore.collection('devices').doc(deviceId).set({
      policy
    }, { merge: true });
    await firestore.collection('policies').doc(deviceId).set({
      deviceId,
      ...policy,
      updatedAt: Date.now()
    }, { merge: true });
  },

  async updateDeviceTelemetry(deviceId, telemetry) {
    await firestore.collection('devices').doc(deviceId).set({
      telemetry
    }, { merge: true });
    await firestore.collection('telemetry').doc(deviceId).set({
      deviceId,
      ...telemetry,
      updatedAt: Date.now()
    }, { merge: true });
  },
    async deleteDevice(deviceId) {
    if (!deviceId) return;
    await firestore.collection('devices').doc(deviceId).delete();
    await firestore.collection('policies').doc(deviceId).delete();
    await firestore.collection('telemetry').doc(deviceId).delete();
  },

  async savePairingCode(code, parentId, childName, expiresAt) {
    const data = {
      code,
      parentId,
      childName,
      expiresAt
    };
    await firestore.collection('pairing_codes').doc(code).set(data);
  },

  async getPairingCode(code) {
    if (!code) return null;
    const doc = await firestore.collection('pairing_codes').doc(code).get();
    if (!doc.exists) return null;
    const data = doc.data();
    return {
      code: data.code,
      parentId: data.parentId,
      childName: data.childName,
      expiresAt: data.expiresAt
    };
  },

  async deletePairingCode(code) {
    if (!code) return;
    await firestore.collection('pairing_codes').doc(code).delete();
  },

  async cleanupExpiredCodes() {
    const snapshot = await firestore.collection('pairing_codes')
      .where('expiresAt', '<', Date.now())
      .get();
    if (snapshot.empty) return;
    const batch = firestore.batch();
    snapshot.forEach(doc => batch.delete(doc.ref));
    await batch.commit();
  },

  async saveTelemetryHistory(deviceId, telemetry) {
    const record = {
      deviceId,
      telemetry,
      createdAt: Date.now()
    };
    await firestore.collection('telemetry').add(record);
  },

  async getTelemetryHistory(deviceId, limit = 50) {
    const snapshot = await firestore.collection('telemetry')
      .where('deviceId', '==', deviceId)
      .get();
    const list = [];
    snapshot.forEach(doc => {
      const data = doc.data();
      if (data && data.telemetry) {
        list.push({
          telemetry: data.telemetry,
          createdAt: data.createdAt || 0
        });
      }
    });
    list.sort((a, b) => b.createdAt - a.createdAt);
    const sliced = list.slice(0, limit);
    sliced.reverse();
    return sliced.map(item => item.telemetry);
  },

  async savePendingCommand(command) {
    const data = {
      commandId: command.commandId,
      deviceId: command.deviceId,
      type: command.type,
      payload: command.payload || null,
      status: command.status || 'PENDING',
      createdAt: command.createdAt || Date.now()
    };
    await firestore.collection('pending_commands').doc(command.commandId).set(data);
  },

  async getPendingCommands(deviceId) {
    const snapshot = await firestore.collection('pending_commands')
      .where('deviceId', '==', deviceId)
      .where('status', '==', 'PENDING')
      .get();
    const list = [];
    snapshot.forEach(doc => {
      const data = doc.data();
      list.push({
        commandId: data.commandId,
        deviceId: data.deviceId,
        type: data.type,
        payload: data.payload || null,
        status: data.status,
        createdAt: data.createdAt
      });
    });
    list.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    return list;
  },

  async deletePendingCommand(commandId) {
    if (!commandId) return;
    await firestore.collection('pending_commands').doc(commandId).delete();
  },

  async saveSosAlert(alert) {
    const data = {
      alertId: alert.alertId,
      deviceId: alert.deviceId,
      childName: alert.childName,
      location: alert.location || null,
      battery: alert.battery || null,
      timestamp: alert.timestamp || Date.now(),
      resolved: Boolean(alert.resolved),
      message: alert.message || '',
      createdAt: alert.timestamp || Date.now()
    };
    await firestore.collection('sos_alerts').doc(alert.alertId).set(data, { merge: true });
  },

  async getActiveSosByDevice(deviceId) {
    const snapshot = await firestore.collection('sos_alerts')
      .where('deviceId', '==', deviceId)
      .where('resolved', '==', false)
      .get();
    if (snapshot.empty) return null;
    const list = [];
    snapshot.forEach(doc => {
      list.push(doc.data());
    });
    list.sort((a, b) => (b.createdAt || b.timestamp || 0) - (a.createdAt || a.timestamp || 0));
    return list[0] || null;
  },

  async getActiveSosById(alertId) {
    if (!alertId) return null;
    const doc = await firestore.collection('sos_alerts').doc(alertId).get();
    if (!doc.exists) return null;
    return doc.data();
  },

  async resolveSosAlert(alertId) {
    if (!alertId) return;
    await firestore.collection('sos_alerts').doc(alertId).set({
      resolved: true
    }, { merge: true });
  }
};

module.exports = dbOps;
