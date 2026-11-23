const crypto = require('crypto');
const db = require('./db');

const TOKEN_SECRET = process.env.JWT_SECRET || process.env.TOKEN_SECRET || 'guardian-parental-control-jwt-secret-key-2026';
const TOKEN_EXPIRY_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

function base64UrlEncode(str) {
  return Buffer.from(str)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function base64UrlDecode(str) {
  let base64 = str.replace(/-/g, '+').replace(/_/g, '/');
  while (base64.length % 4) {
    base64 += '=';
  }
  return Buffer.from(base64, 'base64').toString('utf8');
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(password, salt, 100000, 64, 'sha512').toString('hex');
  return { salt, hash };
}

function verifyPassword(password, salt, hash) {
  try {
    const derived = crypto.pbkdf2Sync(password, salt, 100000, 64, 'sha512').toString('hex');
    const a = Buffer.from(derived, 'hex');
    const b = Buffer.from(hash, 'hex');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch (err) {
    return false;
  }
}

function generateToken(payload) {
  const data = {
    ...payload,
    exp: Date.now() + TOKEN_EXPIRY_MS
  };
  const encodedPayload = base64UrlEncode(JSON.stringify(data));
  const signature = crypto.createHmac('sha256', TOKEN_SECRET).update(encodedPayload).digest('hex');
  return `${encodedPayload}.${signature}`;
}

function verifyToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.trim().split('.');
  if (parts.length !== 2) return null;

  const [encodedPayload, signature] = parts;
  const expectedSig = crypto.createHmac('sha256', TOKEN_SECRET).update(encodedPayload).digest('hex');

  const a = Buffer.from(signature);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }

  try {
    const decoded = JSON.parse(base64UrlDecode(encodedPayload));
    if (!decoded.exp || decoded.exp < Date.now()) {
      return null;
    }
    return decoded;
  } catch (err) {
    return null;
  }
}

function extractToken(req) {
  const authHeader = req.headers['authorization'];
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.substring(7).trim();
  }
  if (req.headers['x-device-token']) {
    return req.headers['x-device-token'].trim();
  }
  if (req.headers['x-auth-token']) {
    return req.headers['x-auth-token'].trim();
  }
  if (req.query && req.query.token) {
    return String(req.query.token).trim();
  }
  return null;
}

function requireParentAuth(req, res, next) {
  const token = extractToken(req);
  if (!token) {
    return res.status(401).json({
      success: false,
      error: 'Unauthorized: Parent authentication token required'
    });
  }

  const payload = verifyToken(token);
  if (!payload || !payload.parentId) {
    return res.status(401).json({
      success: false,
      error: 'Unauthorized: Invalid or expired parent token'
    });
  }

  req.parent = {
    id: payload.parentId,
    email: payload.email,
    name: payload.name
  };
  next();
}

async function requireChildAuth(req, res, next) {
  try {
    const deviceId = req.params.id;
    if (!deviceId) {
      return res.status(400).json({ success: false, error: 'Device ID is required' });
    }

    const token = extractToken(req);
    if (!token) {
      return res.status(401).json({
        success: false,
        error: 'Unauthorized: Device token required'
      });
    }

    const dev = await db.getDeviceById(deviceId);
    if (!dev) {
      return res.status(404).json({ success: false, error: 'Device not found' });
    }

    if (!dev.deviceToken || dev.deviceToken !== token) {
      return res.status(401).json({
        success: false,
        error: 'Unauthorized: Invalid device token'
      });
    }

    req.device = dev;
    next();
  } catch (err) {
    return res.status(500).json({ success: false, error: 'Internal server error' });
  }
}

async function requireDeviceOrParentAuth(req, res, next) {
  try {
    const deviceId = req.params.id;
    if (!deviceId) {
      return res.status(400).json({ success: false, error: 'Device ID is required' });
    }

    const token = extractToken(req);
    if (!token) {
      return res.status(401).json({
        success: false,
        error: 'Unauthorized: Authentication token required'
      });
    }

    const dev = await db.getDeviceById(deviceId);
    if (!dev) {
      return res.status(404).json({ success: false, error: 'Device not found' });
    }

    // Check 1: Valid Child Device Token
    if (dev.deviceToken && dev.deviceToken === token) {
      req.device = dev;
      return next();
    }

    // Check 2: Valid Parent Token for the device owner
    const parentPayload = verifyToken(token);
    if (parentPayload && parentPayload.parentId && parentPayload.parentId === dev.parentId) {
      req.parent = {
        id: parentPayload.parentId,
        email: parentPayload.email,
        name: parentPayload.name
      };
      req.device = dev;
      return next();
    }

    return res.status(401).json({
      success: false,
      error: 'Unauthorized: Invalid token for this device'
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: 'Internal server error' });
  }
}

module.exports = {
  hashPassword,
  verifyPassword,
  generateToken,
  verifyToken,
  extractToken,
  requireParentAuth,
  requireChildAuth,
  requireDeviceOrParentAuth
};
