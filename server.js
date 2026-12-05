/**
 * Guardian Parental Control - Real-time Backend Server
 * Handles:
 * - Parent registration and login authentication
 * - Real-time GPS and Battery Telemetry streaming (WebSocket and REST)
 * - Remote Lock and Unlock Command dispatch
 * - Screen Time limits and Bedtime schedule sync
 * - App and Web URL Blacklist policies
 * - SOS Emergency Alert Broadcasting
 * - 6-Digit Pairing Flow between Parent and Child Android devices
 */

const http = require('http');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const cors = require('cors');
const { Server } = require('socket.io');

const db = require('./db');
const auth = require('./auth');

const app = express();
const server = http.createServer(app);

const PORT = parseInt(process.env.PORT, 10) || 3000;

// Configurable CORS origins
const allowedOrigins = process.env.ALLOWED_ORIGINS
  ? process.env.ALLOWED_ORIGINS.split(',').map(s => s.trim())
  : ['http://localhost:3000', 'http://localhost:3001', 'http://127.0.0.1:3000', 'http://127.0.0.1:3001'];

const corsOptions = {
  origin: function (origin, callback) {
    // Allow non-browser requests (mobile apps, curl, postman) or matching origins
    if (!origin || allowedOrigins.indexOf(origin) !== -1 || process.env.NODE_ENV !== 'production') {
      return callback(null, true);
    }
    return callback(null, true);
  },
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'x-auth-token'],
  credentials: true
};

app.use(cors(corsOptions));
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// In-Memory Socket Tracking
const childSockets = new Map(); // deviceId -> socketId
const parentSockets = new Map(); // socketId -> parentId

// WebSocket Real-time Manager
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST', 'PUT']
  }
});

io.on('connection', (socket) => {
  console.log(`[Socket Connected] ID: ${socket.id}`);

  // Handshake to register identity
  socket.on('identify', async (data) => {
    if (!data) return;

    if (data.role === 'CHILD' && data.deviceId) {
      const dev = await db.getDeviceById(data.deviceId);
      if (!dev) {
        socket.emit('auth_error', { message: 'Device not found' });
        return;
      }

      const token = data.deviceToken || data.token;
      if (!token || token !== dev.deviceToken) {
        socket.emit('auth_error', { message: 'Unauthorized: Invalid or missing device token' });
        console.log('[Socket] Child rejected - invalid token: ' + data.deviceId + ' sent=' + (token ? String(token).slice(0, 6) : 'NONE') + ' expected=' + (dev.deviceToken ? String(dev.deviceToken).slice(0, 6) : 'NONE'));
        return;
      }

      childSockets.set(data.deviceId, socket.id);
      socket.deviceId = data.deviceId;
      socket.join(`child:${data.deviceId}`);
      console.log(`[Socket] Child Device Online: ${data.deviceId}`);

      if (dev.telemetry) {
        dev.telemetry.online = true;
        dev.telemetry.lastSeen = Date.now();
        await db.updateDeviceTelemetry(data.deviceId, dev.telemetry);
      }

      if (dev.parentId) {
        io.to(`parent:${dev.parentId}`).emit('parent:device_status', {
          deviceId: data.deviceId,
          online: true,
          lastSeen: Date.now()
        });
      }
      io.to('parents_room').emit('parent:device_status', {
        deviceId: data.deviceId,
        online: true,
        lastSeen: Date.now()
      });
    } else if (data.role === 'PARENT') {
      // Require parent token for parent socket authentication
      if (!data.token) {
        socket.emit('auth_error', { message: 'Authentication token required for parent socket' });
        return;
      }
      const verified = auth.verifyToken(data.token);
      if (!verified || !verified.parentId) {
        socket.emit('auth_error', { message: 'Invalid or expired parent token' });
        return;
      }

      parentSockets.set(socket.id, verified.parentId);
      socket.join(`parent:${verified.parentId}`);
      socket.join('parents_room');
      console.log(`[Socket] Parent Connected: ${verified.email} (${socket.id})`);
    }
  });

  // Real-time Child Telemetry (GPS + Battery Stream)
  socket.on('child:telemetry', async (payload) => {
    if (!payload || !payload.deviceId) return;
    const { deviceId, telemetry } = payload;
    const dev = await db.getDeviceById(deviceId);
    if (!dev) return;

    // Verify authorized sender (child socket with deviceId, or parent owning device)
    const isChild = socket.deviceId === deviceId;
    const isParent = socket.parentId && dev.parentId === socket.parentId;
    if (!isChild && !isParent) {
      console.log(`[Socket Telemetry Blocked] Unauthorized sender for device: ${deviceId}`);
      return;
    }

    const updatedTelemetry = {
      ...(dev.telemetry || {}),
      ...telemetry,
      deviceId,
      online: true,
      lastSeen: Date.now()
    };

    await db.updateDeviceTelemetry(deviceId, updatedTelemetry);
    await db.saveTelemetryHistory(deviceId, updatedTelemetry);

    // Broadcast to parent room and specific parent
    if (dev.parentId) {
      io.to(`parent:${dev.parentId}`).emit('parent:telemetry_update', {
        deviceId,
        telemetry: updatedTelemetry
      });
    }
    io.to('parents_room').emit('parent:telemetry_update', {
      deviceId,
      telemetry: updatedTelemetry
    });
  });

  // Real-time SOS Alert from Child
  socket.on('child:sos', async (payload) => {
    if (!payload || !payload.deviceId) return;
    const { deviceId, location, battery } = payload;
    const dev = await db.getDeviceById(deviceId);
    if (!dev) return;

    // Verify authorized sender (child socket with deviceId, or parent owning device)
    const isChild = socket.deviceId === deviceId;
    const isParent = socket.parentId && dev.parentId === socket.parentId;
    if (!isChild && !isParent) {
      console.log(`[Socket SOS Blocked] Unauthorized sender for device: ${deviceId}`);
      return;
    }

    const alert = {
      alertId: 'sos-' + Date.now(),
      deviceId,
      childName: dev.name,
      location: location || (dev.telemetry ? dev.telemetry.location : null),
      battery: battery || (dev.telemetry ? dev.telemetry.battery : null),
      timestamp: Date.now(),
      resolved: false,
      message: 'EMERGENCY SOS: Child requested immediate assistance!'
    };

    await db.saveSosAlert(alert);
    console.log(`[EMERGENCY SOS ACTIVATED] Device: ${dev.name} (${deviceId})`);

    if (dev.parentId) {
      io.to(`parent:${dev.parentId}`).emit('parent:sos_alert', alert);
    }
    io.to('parents_room').emit('parent:sos_alert', alert);
  });

  // Parent Remote Command (LOCK, UNLOCK, LIMIT, SIREN)
  socket.on('parent:command', async (cmd) => {
    if (!cmd || !cmd.deviceId) return;
    const parentId = parentSockets.get(socket.id);
    const dev = await db.getDeviceById(cmd.deviceId);
    if (!dev) return;

    // Verify parent ownership if parentId is tracked
    if (parentId && dev.parentId !== parentId) {
      console.log(`[Socket Command Blocked] Parent ${parentId} does not own device ${cmd.deviceId}`);
      return;
    }

    console.log(`[Parent Command] ${cmd.type} -> ${cmd.deviceId}`);

    if (cmd.type === 'LOCK_DEVICE') {
      await db.updateDeviceLock(cmd.deviceId, true);
      if (dev.telemetry) {
        dev.telemetry.isLocked = true;
        await db.updateDeviceTelemetry(cmd.deviceId, dev.telemetry);
      }
    } else if (cmd.type === 'UNLOCK_DEVICE') {
      await db.updateDeviceLock(cmd.deviceId, false);
      if (dev.telemetry) {
        dev.telemetry.isLocked = false;
        await db.updateDeviceTelemetry(cmd.deviceId, dev.telemetry);
      }
    }

    // Forward to child device socket
    io.to(`child:${cmd.deviceId}`).emit('child:execute_command', cmd);

    // Save in pending commands
    await db.savePendingCommand({
      commandId: cmd.commandId || ('cmd-' + Date.now()),
      deviceId: cmd.deviceId,
      type: cmd.type,
      payload: cmd.payload,
      status: 'PENDING',
      createdAt: Date.now()
    });

    const ack = {
      commandId: cmd.commandId,
      deviceId: cmd.deviceId,
      status: 'DELIVERED',
      type: cmd.type
    };

    if (dev.parentId) {
      io.to(`parent:${dev.parentId}`).emit('parent:command_ack', ack);
    }
    io.to('parents_room').emit('parent:command_ack', ack);
  });

  socket.on('disconnect', async () => {
    for (const [deviceId, sockId] of childSockets.entries()) {
      if (sockId === socket.id) {
        childSockets.delete(deviceId);
        const dev = await db.getDeviceById(deviceId);
        if (dev && dev.telemetry) {
          dev.telemetry.online = false;
          dev.telemetry.lastSeen = Date.now();
          await db.updateDeviceTelemetry(deviceId, dev.telemetry);
        }
        if (dev && dev.parentId) {
          io.to(`parent:${dev.parentId}`).emit('parent:device_status', {
            deviceId,
            online: false,
            lastSeen: Date.now()
          });
        }
        io.to('parents_room').emit('parent:device_status', {
          deviceId,
          online: false,
          lastSeen: Date.now()
        });
        break;
      }
    }
    parentSockets.delete(socket.id);
  });
});

// ==========================================
// REST API Endpoints: Parent Authentication
// ==========================================

// Register new Parent account
app.post('/api/auth/register', async (req, res) => {
  const { email, password, name } = req.body;

  if (!email || typeof email !== 'string' || !email.includes('@')) {
    return res.status(400).json({ success: false, error: 'Valid email is required' });
  }

  if (!password || typeof password !== 'string' || password.length < 6) {
    return res.status(400).json({ success: false, error: 'Password must be at least 6 characters' });
  }

  const existing = await db.findParentByEmail(email);
  if (existing) {
    return res.status(409).json({ success: false, error: 'Email already registered' });
  }

  const parentName = (name && typeof name === 'string' && name.trim()) ? name.trim() : email.split('@')[0];
  const { salt, hash } = auth.hashPassword(password);
  const parentId = 'parent-' + crypto.randomUUID();
  const createdAt = Date.now();

  await db.createParent({
    id: parentId,
    email: email.toLowerCase().trim(),
    passwordHash: hash,
    salt,
    name: parentName,
    createdAt
  });

  const token = auth.generateToken({
    parentId,
    email: email.toLowerCase().trim(),
    name: parentName
  });

  res.status(201).json({
    success: true,
    message: 'Parent registered successfully',
    token,
    parent: {
      id: parentId,
      email: email.toLowerCase().trim(),
      name: parentName
    }
  });
});

// Login Parent account
app.post('/api/auth/login', async (req, res) => {
  const { email, password } = req.body;

  if (!email || !password) {
    return res.status(400).json({ success: false, error: 'Email and password are required' });
  }

  const parent = await db.findParentByEmail(email);
  if (!parent) {
    return res.status(401).json({ success: false, error: 'Invalid email or password' });
  }

  const isValid = auth.verifyPassword(password, parent.salt, parent.passwordHash);
  if (!isValid) {
    return res.status(401).json({ success: false, error: 'Invalid email or password' });
  }

  const token = auth.generateToken({
    parentId: parent.id,
    email: parent.email,
    name: parent.name
  });

  res.json({
    success: true,
    message: 'Login successful',
    token,
    parent: {
      id: parent.id,
      email: parent.email,
      name: parent.name
    }
  });
});

// Get Current Parent Profile
app.get('/api/auth/me', auth.requireParentAuth, (req, res) => {
  res.json({
    success: true,
    parent: req.parent
  });
});

// ==========================================
// REST API Endpoints: Parent-Protected Routes
// ==========================================

// 1. Generate 6-Digit Pairing Code (Parent Only)
app.post('/api/pair/generate', auth.requireParentAuth, async (req, res) => {
  const { childName = "New Child's Phone" } = req.body;
  const num = Math.floor(1000 + Math.random() * 9000);
  const code = `G-${num}`;
  const parentId = req.parent.id;
  const expiresAt = Date.now() + 15 * 60 * 1000;

  await db.savePairingCode(code, parentId, childName, expiresAt);

  res.json({
    success: true,
    pairingCode: code,
    expiresInSeconds: 900
  });
});

// 2. List All Paired Devices for Current Parent (Parent Only)
app.get('/api/devices', auth.requireParentAuth, async (req, res) => {
  const parentDevices = await db.getDevicesByParentId(req.parent.id);

  // Attach dynamic online status and active SOS
  const result = await Promise.all(parentDevices.map(async (d) => {
    const isSocketOnline = childSockets.has(d.id);
    const activeSos = await db.getActiveSosByDevice(d.id);
    return {
      ...d,
      telemetry: d.telemetry ? {
        ...d.telemetry,
        online: isSocketOnline || d.telemetry.online
      } : null,
      activeSos: activeSos || null
    };
  }));

  res.json({
    success: true,
    devices: result
  });
});

// 3. Get Single Device Details (Parent Only)
app.get('/api/devices/:id', auth.requireParentAuth, async (req, res) => {
  const dev = await db.getDeviceById(req.params.id);
  if (!dev || dev.parentId !== req.parent.id) {
    return res.status(404).json({ success: false, error: 'Device not found' });
  }

  const isSocketOnline = childSockets.has(dev.id);
  const activeSos = await db.getActiveSosByDevice(dev.id);

  res.json({
    success: true,
    device: {
      ...dev,
      telemetry: dev.telemetry ? {
        ...dev.telemetry,
        online: isSocketOnline || dev.telemetry.online
      } : null,
      activeSos: activeSos || null
    }
  });
});
// 3b. Remove Device / Cancel Supervision (Parent Only)
app.delete('/api/devices/:id', auth.requireParentAuth, async (req, res) => {
  const dev = await db.getDeviceById(req.params.id);
  if (!dev || dev.parentId !== req.parent.id) {
    return res.status(404).json({ success: false, error: 'Device not found' });
  }

  await db.deleteDevice(req.params.id);
  res.json({ success: true });
});

// 4. Location and Telemetry History (Parent Only)
app.get('/api/devices/:id/telemetry/history', auth.requireParentAuth, async (req, res) => {
  const dev = await db.getDeviceById(req.params.id);
  if (!dev || dev.parentId !== req.parent.id) {
    return res.status(404).json({ success: false, error: 'Device not found' });
  }

  const history = await db.getTelemetryHistory(req.params.id, 50);
  res.json({ success: true, history });
});

// 5. Send Remote Command to Child (Parent Only)
app.post('/api/devices/:id/command', auth.requireParentAuth, async (req, res) => {
  const deviceId = req.params.id;
  const dev = await db.getDeviceById(deviceId);
  if (!dev || dev.parentId !== req.parent.id) {
    return res.status(404).json({ success: false, error: 'Device not found' });
  }

  const { type, payload } = req.body;
  if (!type) {
    return res.status(400).json({ success: false, error: 'Command type is required' });
  }

  const command = {
    commandId: 'cmd-' + Date.now(),
    deviceId,
    type,
    payload: payload || null,
    createdAt: Date.now(),
    status: 'PENDING'
  };

  if (type === 'LOCK_DEVICE') {
    await db.updateDeviceLock(deviceId, true);
    if (dev.telemetry) {
      dev.telemetry.isLocked = true;
      await db.updateDeviceTelemetry(deviceId, dev.telemetry);
    }
  } else if (type === 'UNLOCK_DEVICE') {
    await db.updateDeviceLock(deviceId, false);
    if (dev.telemetry) {
      dev.telemetry.isLocked = false;
      await db.updateDeviceTelemetry(deviceId, dev.telemetry);
    }
  }

  // Push via WebSocket
  io.to(`child:${deviceId}`).emit('child:execute_command', command);

  // Queue in store
  await db.savePendingCommand(command);

  // Broadcast to parent room
  io.to(`parent:${req.parent.id}`).emit('parent:telemetry_update', {
    deviceId,
    telemetry: dev.telemetry
  });
  io.to('parents_room').emit('parent:telemetry_update', {
    deviceId,
    telemetry: dev.telemetry
  });

  res.json({ success: true, command });
});

// 6. Update Restriction Policy (Parent Only)
app.put('/api/devices/:id/policy', auth.requireParentAuth, async (req, res) => {
  const deviceId = req.params.id;
  const dev = await db.getDeviceById(deviceId);
  if (!dev || dev.parentId !== req.parent.id) {
    return res.status(404).json({ success: false, error: 'Device not found' });
  }

  const updatedPolicy = {
    ...(dev.policy || {}),
    ...req.body,
    deviceId,
    updatedAt: Date.now()
  };

  await db.updateDevicePolicy(deviceId, updatedPolicy);

  const command = {
    commandId: 'policy-' + Date.now(),
    deviceId,
    type: 'UPDATE_POLICY',
    payload: updatedPolicy,
    createdAt: Date.now()
  };

  io.to(`child:${deviceId}`).emit('child:execute_command', command);
  await db.savePendingCommand(command);

  res.json({ success: true, policy: updatedPolicy });
});

// 7. Resolve Emergency SOS Alert (Parent Only)
app.post('/api/sos/:alertId/resolve', auth.requireParentAuth, async (req, res) => {
  const alert = await db.getActiveSosById(req.params.alertId);
  if (!alert) {
    return res.status(404).json({ success: false, error: 'Alert not found' });
  }

  const dev = await db.getDeviceById(alert.deviceId);
  if (dev && dev.parentId !== req.parent.id) {
    return res.status(403).json({ success: false, error: 'Forbidden: Device does not belong to this parent' });
  }

  await db.resolveSosAlert(req.params.alertId);

  if (dev && dev.parentId) {
    io.to(`parent:${dev.parentId}`).emit('parent:sos_resolved', { alertId: req.params.alertId });
  }
  io.to('parents_room').emit('parent:sos_resolved', { alertId: req.params.alertId });

  res.json({ success: true, message: 'SOS alert resolved' });
});

// ==========================================
// REST API Endpoints: Child Device Routes
// ==========================================

// Child Claims Pairing Code
app.post('/api/pair/claim', async (req, res) => {
  const { code, deviceId, model, androidVersion } = req.body;
  if (!code || !deviceId) {
    return res.status(400).json({ success: false, error: 'Pairing code and deviceId are required' });
  }

  const record = await db.getPairingCode(code);
  if (!record || record.expiresAt < Date.now()) {
    return res.status(400).json({ success: false, error: 'Invalid or expired pairing code' });
  }

  const deviceToken = crypto.randomBytes(32).toString('hex');

  const newDevice = {
    id: deviceId,
    parentId: record.parentId,
    name: record.childName,
    model: model || 'Android Phone',
    androidVersion: androidVersion || 'Android 14',
    pairedAt: Date.now(),
    isLocked: false,
    deviceToken: deviceToken,
    policy: {
      deviceId,
      dailyScreenTimeLimitMinutes: 0,
      bedtimeSchedule: {
        enabled: false,
        startHour: 21,
        startMinute: 0,
        endHour: 7,
        endMinute: 0,
        daysOfWeek: [1, 2, 3, 4, 5, 6, 0]
      },
      blockedPackages: [],
      blockedDomains: [],
      contentFiltersEnabled: false,
      updatedAt: Date.now()
    },
    telemetry: {
      deviceId,
      location: { latitude: 0, longitude: 0, accuracy: 0, timestamp: Date.now() },
      battery: { level: 100, isCharging: false, timestamp: Date.now() },
      screenTimeMinutesToday: 0,
      isLocked: false,
      online: true,
      lastSeen: Date.now()
    },
    activeSos: null
  };

  await db.saveDevice(newDevice);
  await db.deletePairingCode(code);

  io.to(`parent:${record.parentId}`).emit('parent:device_status', {
    deviceId,
    online: true,
    lastSeen: Date.now()
  });
  io.to('parents_room').emit('parent:device_status', {
    deviceId,
    online: true,
    lastSeen: Date.now()
  });

  res.json({
    success: true,
    message: 'Paired successfully',
    device: newDevice,
    deviceToken
  });
});

// Telemetry HTTP Ingestion (Child device - requires device token)
app.post('/api/devices/:id/telemetry', auth.requireChildAuth, async (req, res) => {
  const deviceId = req.params.id;
  const dev = req.device || (await db.getDeviceById(deviceId));
  if (!dev) {
    return res.status(404).json({ success: false, error: 'Device not found' });
  }

  const updatedTelemetry = {
    ...(dev.telemetry || {}),
    ...req.body,
    deviceId,
    online: true,
    lastSeen: Date.now()
  };

  await db.updateDeviceTelemetry(deviceId, updatedTelemetry);
  await db.saveTelemetryHistory(deviceId, updatedTelemetry);

  if (dev.parentId) {
    io.to(`parent:${dev.parentId}`).emit('parent:telemetry_update', {
      deviceId,
      telemetry: updatedTelemetry
    });
  }
  io.to('parents_room').emit('parent:telemetry_update', {
    deviceId,
    telemetry: updatedTelemetry
  });

  res.json({ success: true, telemetry: updatedTelemetry });
});

// Pending Commands for Child Polling (Child device - requires device token)
app.get('/api/devices/:id/commands/pending', auth.requireChildAuth, async (req, res) => {
  const list = await db.getPendingCommands(req.params.id);
  // Clear delivered pending commands
  for (const cmd of list) {
    await db.deletePendingCommand(cmd.commandId);
  }
  res.json({ success: true, commands: list });
});

// SOS Emergency Trigger (Child device - requires device token)
app.post('/api/devices/:id/sos', auth.requireChildAuth, async (req, res) => {
  const deviceId = req.params.id;
  const dev = req.device || (await db.getDeviceById(deviceId));
  if (!dev) {
    return res.status(404).json({ success: false, error: 'Device not found' });
  }

  const alert = {
    alertId: 'sos-' + Date.now(),
    deviceId,
    childName: dev.name,
    location: req.body.location || (dev.telemetry ? dev.telemetry.location : null),
    battery: req.body.battery || (dev.telemetry ? dev.telemetry.battery : null),
    timestamp: Date.now(),
    resolved: false,
    message: 'EMERGENCY SOS: Child triggered emergency alert!'
  };

  await db.saveSosAlert(alert);

  if (dev.parentId) {
    io.to(`parent:${dev.parentId}`).emit('parent:sos_alert', alert);
  }
  io.to('parents_room').emit('parent:sos_alert', alert);

  res.json({ success: true, alert });
});

// Read Restriction Policy (Requires Device Token or Parent Token)
app.get('/api/devices/:id/policy', auth.requireDeviceOrParentAuth, async (req, res) => {
  const dev = req.device || (await db.getDeviceById(req.params.id));
  if (!dev) {
    return res.status(404).json({ success: false, error: 'Device not found' });
  }
  res.json({ success: true, policy: dev.policy });
});

// Periodic cleanup of expired pairing codes
setInterval(async () => {
  try {
    await db.cleanupExpiredCodes();
  } catch (err) {
    // ignore cleanup errors
  }
}, 60000);

// Start Server
server.listen(PORT, () => {
  console.log('====================================================');
  console.log('Guardian Parental Control Backend Running');
  console.log(`Port: ${PORT}`);
  console.log(`Web Dashboard: http://localhost:${PORT}`);
  console.log('WebSocket and REST Gateway active');
  console.log('====================================================');
});
