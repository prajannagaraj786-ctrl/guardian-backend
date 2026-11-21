/**
 * Guardian Parental Control - Parent Dashboard Client Logic
 */

let map = null;
let childMarker = null;
let accuracyCircle = null;
let breadcrumbPath = null;
let socket = null;

let parentToken = localStorage.getItem('guardian_parent_token') || null;
let currentParent = null;
let currentDeviceId = null;
let currentDevice = null;
let locationHistoryPoints = [];
let currentAlertId = null;
let isRegisterMode = false;

// App names dictionary for package names
const APP_NAMES = {
  'com.zhiliaoapp.musically': 'TikTok',
  'com.google.android.youtube': 'YouTube',
  'com.roblox.client': 'Roblox',
  'com.instagram.android': 'Instagram',
  'com.discord': 'Discord',
  'com.mojang.minecraftpe': 'Minecraft',
  'com.snapchat.android': 'Snapchat'
};

// Authenticated fetch wrapper
async function authFetch(url, options = {}) {
  options.headers = options.headers || {};
  if (parentToken) {
    options.headers['Authorization'] = `Bearer ${parentToken}`;
  }
  const res = await fetch(url, options);
  if (res.status === 401 && parentToken) {
    console.warn('[Auth] Token expired or invalid');
    logoutParent();
  }
  return res;
}

document.addEventListener('DOMContentLoaded', () => {
  initMap();
  initSocket();
  setupUIEventListeners();
  initAuthUI();
  checkAuth();
});

// ==========================================
// Authentication UI and Flow
// ==========================================
function initAuthUI() {
  const btnAuthAction = document.getElementById('btnAuthAction');
  const btnCloseAuthModal = document.getElementById('btnCloseAuthModal');
  const authToggleLink = document.getElementById('authToggleLink');
  const btnSubmitAuth = document.getElementById('btnSubmitAuth');

  if (btnAuthAction) {
    btnAuthAction.addEventListener('click', () => {
      if (parentToken) {
        logoutParent();
      } else {
        openAuthModal(false);
      }
    });
  }

  if (btnCloseAuthModal) {
    btnCloseAuthModal.addEventListener('click', closeAuthModal);
  }

  if (authToggleLink) {
    authToggleLink.addEventListener('click', (e) => {
      e.preventDefault();
      openAuthModal(!isRegisterMode);
    });
  }

  if (btnSubmitAuth) {
    btnSubmitAuth.addEventListener('click', submitAuth);
  }
}

async function checkAuth() {
  if (!parentToken) {
    updateAuthDisplay(null);
    return;
  }

  try {
    const res = await authFetch('/api/auth/me');
    const data = await res.json();
    if (data.success && data.parent) {
      currentParent = data.parent;
      updateAuthDisplay(currentParent);
      if (socket && socket.connected) {
        socket.emit('identify', { role: 'PARENT', token: parentToken });
      }
      refreshDeviceList();
    } else {
      logoutParent();
    }
  } catch (err) {
    console.error('Failed to verify parent authentication', err);
    logoutParent();
  }
}

function updateAuthDisplay(parent) {
  const nameDisplay = document.getElementById('parentNameDisplay');
  const btnAction = document.getElementById('btnAuthAction');

  if (parent) {
    if (nameDisplay) nameDisplay.textContent = `Logged in: ${parent.name || parent.email}`;
    if (btnAction) {
      btnAction.textContent = 'Logout';
      btnAction.className = 'btn btn-secondary';
    }
  } else {
    if (nameDisplay) nameDisplay.textContent = 'Not logged in';
    if (btnAction) {
      btnAction.textContent = 'Login / Register';
      btnAction.className = 'btn btn-primary';
    }
  }
}

function openAuthModal(registerMode = false) {
  isRegisterMode = registerMode;
  const modal = document.getElementById('authModal');
  const title = document.getElementById('authModalTitle');
  const nameGroup = document.getElementById('nameFieldGroup');
  const submitBtn = document.getElementById('btnSubmitAuth');
  const togglePrompt = document.getElementById('authTogglePrompt');
  const toggleLink = document.getElementById('authToggleLink');
  const errDiv = document.getElementById('authErrorMsg');

  if (errDiv) {
    errDiv.textContent = '';
    errDiv.style.display = 'none';
  }

  if (registerMode) {
    if (title) title.textContent = 'Parent Registration';
    if (nameGroup) nameGroup.classList.remove('hidden');
    if (submitBtn) submitBtn.textContent = 'Register';
    if (togglePrompt) togglePrompt.textContent = 'Already have an account?';
    if (toggleLink) toggleLink.textContent = 'Login here';
  } else {
    if (title) title.textContent = 'Parent Login';
    if (nameGroup) nameGroup.classList.add('hidden');
    if (submitBtn) submitBtn.textContent = 'Login';
    if (togglePrompt) togglePrompt.textContent = "Don't have an account?";
    if (toggleLink) toggleLink.textContent = 'Register here';
  }

  if (modal) modal.classList.remove('hidden');
}

function closeAuthModal() {
  const modal = document.getElementById('authModal');
  if (modal) modal.classList.add('hidden');
}

async function submitAuth() {
  const emailInput = document.getElementById('authEmailInput');
  const passInput = document.getElementById('authPasswordInput');
  const nameInput = document.getElementById('authNameInput');
  const errDiv = document.getElementById('authErrorMsg');

  const email = emailInput ? emailInput.value.trim() : '';
  const password = passInput ? passInput.value.trim() : '';
  const name = nameInput ? nameInput.value.trim() : '';

  if (!email || !password) {
    if (errDiv) {
      errDiv.textContent = 'Email and password are required';
      errDiv.style.display = 'block';
    }
    return;
  }

  const endpoint = isRegisterMode ? '/api/auth/register' : '/api/auth/login';
  const payload = isRegisterMode ? { email, password, name } : { email, password };

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();

    if (!res.ok || !data.success) {
      if (errDiv) {
        errDiv.textContent = data.error || 'Authentication failed';
        errDiv.style.display = 'block';
      }
      return;
    }

    parentToken = data.token;
    localStorage.setItem('guardian_parent_token', parentToken);
    currentParent = data.parent;
    updateAuthDisplay(currentParent);
    closeAuthModal();

    if (socket && socket.connected) {
      socket.emit('identify', { role: 'PARENT', token: parentToken });
    }

    refreshDeviceList();
  } catch (err) {
    if (errDiv) {
      errDiv.textContent = 'Network error connecting to backend';
      errDiv.style.display = 'block';
    }
  }
}

function logoutParent() {
  parentToken = null;
  currentParent = null;
  localStorage.removeItem('guardian_parent_token');
  updateAuthDisplay(null);
  currentDeviceId = null;
  currentDevice = null;
  const select = document.getElementById('deviceSelect');
  if (select) select.innerHTML = '<option value="">No paired devices</option>';
  clearDeviceUI();
}

// ==========================================
// Map Initialization
// ==========================================
function initMap() {
  map = L.map('map').setView([37.774929, -122.419416], 15);

  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: 'OpenStreetMap'
  }).addTo(map);

  const childIcon = L.divIcon({
    className: 'custom-child-marker',
    html: '<div style="background-color: #3b82f6; width: 22px; height: 22px; border-radius: 50%; border: 3px solid white; box-shadow: 0 0 10px rgba(59,130,246,0.8); display:flex; align-items:center; justify-content:center; color:white; font-size:10px;"><i class="fa-solid fa-child"></i></div>',
    iconSize: [22, 22],
    iconAnchor: [11, 11]
  });

  childMarker = L.marker([37.774929, -122.419416], { icon: childIcon }).addTo(map);
  accuracyCircle = L.circle([37.774929, -122.419416], {
    radius: 15,
    color: '#3b82f6',
    fillColor: '#3b82f6',
    fillOpacity: 0.15,
    weight: 1
  }).addTo(map);

  breadcrumbPath = L.polyline([], {
    color: '#3b82f6',
    dashArray: '5, 10',
    weight: 3,
    opacity: 0.6
  }).addTo(map);
}

// ==========================================
// WebSocket Real-time Connection
// ==========================================
function initSocket() {
  const badge = document.getElementById('connectionBadge');

  if (typeof io !== 'undefined') {
    try {
      socket = io({
        reconnectionAttempts: 5,
        timeout: 3000
      });

      socket.on('connect', () => {
        console.log('[Socket] Connected to server, registering as PARENT');
        if (parentToken) {
          socket.emit('identify', { role: 'PARENT', token: parentToken });
        }
        if (badge) badge.classList.add('online');
      });

      socket.on('disconnect', () => {
        if (badge) badge.classList.remove('online');
      });

      // Real-time Telemetry Updates (GPS + Battery)
      socket.on('parent:telemetry_update', (data) => {
        if (data.deviceId === currentDeviceId) {
          updateTelemetryUI(data.telemetry);
        }
      });

      // Device Status updates (Online / Offline)
      socket.on('parent:device_status', (data) => {
        refreshDeviceList();
      });

      // Emergency SOS Alert
      socket.on('parent:sos_alert', (alert) => {
        console.log('[SOS Alert Received]', alert);
        showSosBanner(alert);
      });

      // SOS Resolved
      socket.on('parent:sos_resolved', () => {
        hideSosBanner();
      });

      // Command Acknowledgement
      socket.on('parent:command_ack', (data) => {
        console.log('[Command Acknowledged]', data);
      });
      return;
    } catch (e) {
      console.warn('Socket.IO initialization error:', e);
    }
  }
}

// ==========================================
// Data Fetching and Sync
// ==========================================
async function loadDeviceDetails(deviceId) {
  if (!deviceId) {
    clearDeviceUI();
    return;
  }
  try {
    const res = await authFetch(`/api/devices/${deviceId}`);
    const data = await res.json();
    if (data.success && data.device) {
      currentDevice = data.device;
      renderDeviceUI(currentDevice);
      loadTelemetryHistory(deviceId);
    }
  } catch (err) {
    console.error('Failed to load device details:', err);
  }
}

async function loadTelemetryHistory(deviceId) {
  if (!deviceId) return;
  try {
    const res = await authFetch(`/api/devices/${deviceId}/telemetry/history`);
    const data = await res.json();
    if (data.success && data.history && data.history.length > 0) {
      locationHistoryPoints = data.history
        .filter(h => h.location && h.location.latitude)
        .map(h => [h.location.latitude, h.location.longitude]);
      breadcrumbPath.setLatLngs(locationHistoryPoints);
    }
  } catch (err) {
    console.error('Failed to load history:', err);
  }
}

async function refreshDeviceList() {
  if (!parentToken) return;
  const select = document.getElementById('deviceSelect');
  if (!select) return;

  try {
    const res = await authFetch('/api/devices');
    const data = await res.json();

    if (!data.devices || data.devices.length === 0) {
      select.innerHTML = '<option value="">No paired devices</option>';
      currentDeviceId = null;
      currentDevice = null;
      clearDeviceUI();
      return;
    }

    const selected = select.value || currentDeviceId;
    select.innerHTML = '';
    data.devices.forEach(d => {
      const opt = document.createElement('option');
      opt.value = d.id;
      const online = d.telemetry && d.telemetry.online;
      opt.textContent = d.name + ' (' + (online ? 'Online' : 'Offline') + ')';
      select.appendChild(opt);
    });

    if (data.devices.some(d => d.id === selected)) {
      select.value = selected;
      currentDeviceId = selected;
    } else {
      select.value = data.devices[0].id;
      currentDeviceId = data.devices[0].id;
    }

    loadDeviceDetails(currentDeviceId);
  } catch (e) {
    console.warn('Device list refresh failed', e);
  }
}

// ==========================================
// UI Rendering
// ==========================================
function clearDeviceUI() {
  document.getElementById('accuracyText').textContent = '-';
  document.getElementById('speedText').textContent = '-';
  document.getElementById('batteryText').textContent = '-';
  document.getElementById('screenTimeUsedText').textContent = '0m used';
  document.getElementById('screenTimeRemainingText').textContent = 'No limit';
}

function renderDeviceUI(device) {
  if (device.telemetry) {
    updateTelemetryUI(device.telemetry);
  }

  updateLockStateUI(device.isLocked);

  if (device.policy) {
    renderPolicyUI(device.policy);
  }

  if (device.activeSos) {
    showSosBanner(device.activeSos);
  } else {
    hideSosBanner();
  }
}

function updateTelemetryUI(telemetry) {
  if (!telemetry) return;
  const { location, battery, screenTimeMinutesToday } = telemetry;

  if (location && location.latitude && location.longitude && map && childMarker) {
    const latLng = [location.latitude, location.longitude];
    childMarker.setLatLng(latLng);
    accuracyCircle.setLatLng(latLng);
    accuracyCircle.setRadius(location.accuracy || 10);
    map.panTo(latLng);

    document.getElementById('accuracyText').textContent = `± ${(location.accuracy || 10).toFixed(1)} meters`;
    document.getElementById('speedText').textContent = `${Math.round((location.speed || 0) * 3.6)} km/h`;

    locationHistoryPoints.push(latLng);
    if (locationHistoryPoints.length > 50) locationHistoryPoints.shift();
    breadcrumbPath.setLatLngs(locationHistoryPoints);
  }

  if (battery) {
    const icon = document.getElementById('batteryIcon');
    let chargingText = battery.isCharging ? ' (Charging)' : ' (Discharging)';
    document.getElementById('batteryText').textContent = `${battery.level}%${chargingText}`;

    if (battery.isCharging) {
      icon.className = 'fa-solid fa-battery-charging';
      icon.style.color = '#10b981';
    } else if (battery.level <= 15) {
      icon.className = 'fa-solid fa-battery-empty';
      icon.style.color = '#ef4444';
    } else if (battery.level <= 50) {
      icon.className = 'fa-solid fa-battery-half';
      icon.style.color = '#f59e0b';
    } else {
      icon.className = 'fa-solid fa-battery-full';
      icon.style.color = '#10b981';
    }
  }

  if (screenTimeMinutesToday !== undefined && currentDevice?.policy) {
    const limit = currentDevice.policy.dailyScreenTimeLimitMinutes;
    const used = screenTimeMinutesToday;
    const remaining = Math.max(0, limit - used);

    document.getElementById('screenTimeUsedText').textContent = `${used}m used`;
    document.getElementById('screenTimeRemainingText').textContent = limit > 0 ? `${remaining}m left` : 'No limit set';

    const percent = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0;
    const bar = document.getElementById('screenTimeBar');
    bar.style.width = `${percent}%`;

    if (percent >= 100) {
      bar.style.backgroundColor = '#ef4444';
    } else if (percent >= 80) {
      bar.style.backgroundColor = '#f59e0b';
    } else {
      bar.style.backgroundColor = '#3b82f6';
    }
  }
}

function updateLockStateUI(isLocked) {
  const btn = document.getElementById('btnToggleLock');
  const icon = btn.querySelector('i');
  const text = btn.querySelector('span');

  if (isLocked) {
    btn.className = 'btn btn-success';
    icon.className = 'fa-solid fa-lock-open';
    text.textContent = 'Unlock Device';
  } else {
    btn.className = 'btn btn-danger';
    icon.className = 'fa-solid fa-lock';
    text.textContent = 'Lock Device';
  }
}

function renderPolicyUI(policy) {
  const range = document.getElementById('dailyLimitRange');
  range.value = policy.dailyScreenTimeLimitMinutes || 0;
  updateLimitDisplay(policy.dailyScreenTimeLimitMinutes || 0);

  const appList = document.getElementById('blockedAppsList');
  appList.innerHTML = '';
  (policy.blockedPackages || []).forEach(pkg => {
    const chip = document.createElement('div');
    chip.className = 'chip';
    const friendlyName = APP_NAMES[pkg] || pkg.split('.').pop() || pkg;
    chip.innerHTML = `<span>${friendlyName}</span> <i class="fa-solid fa-xmark remove-btn" onclick="removeBlockedApp('${pkg}')"></i>`;
    appList.appendChild(chip);
  });

  const webList = document.getElementById('blockedWebList');
  webList.innerHTML = '';
  (policy.blockedDomains || []).forEach(domain => {
    const chip = document.createElement('div');
    chip.className = 'chip';
    chip.innerHTML = `<span>${domain}</span> <i class="fa-solid fa-xmark remove-btn" onclick="removeBlockedDomain('${domain}')"></i>`;
    webList.appendChild(chip);
  });
}

function updateLimitDisplay(minutes) {
  const display = document.getElementById('dailyLimitValue');
  if (minutes === 0) {
    display.textContent = 'Unlimited (No daily limit)';
  } else {
    const hours = Math.floor(minutes / 60);
    const mins = minutes % 60;
    display.textContent = `${hours}h ${mins}m (${minutes} mins)`;
  }
}

function showSosBanner(alert) {
  currentAlertId = alert.alertId;
  const banner = document.getElementById('sosBanner');
  banner.classList.remove('hidden');

  document.getElementById('sosTitle').textContent = `EMERGENCY SOS: ${alert.childName || 'Child'} needs help!`;
  document.getElementById('sosDetails').textContent = alert.message || 'Child pressed the SOS Emergency button.';
  document.getElementById('sosTime').textContent = new Date(alert.timestamp).toLocaleTimeString();

  if (alert.location && alert.location.latitude) {
    document.getElementById('sosCoords').textContent = `${alert.location.latitude.toFixed(5)}, ${alert.location.longitude.toFixed(5)}`;
    const navLink = `https://www.google.com/maps/dir/?api=1&destination=${alert.location.latitude},${alert.location.longitude}`;
    document.getElementById('btnNavigateMaps').setAttribute('href', navLink);

    if (map) {
      map.setView([alert.location.latitude, alert.location.longitude], 17);
    }
  }
}

function hideSosBanner() {
  document.getElementById('sosBanner').classList.add('hidden');
  currentAlertId = null;
}

// ==========================================
// User Interaction and API Calls
// ==========================================
function setupUIEventListeners() {
  const select = document.getElementById('deviceSelect');
  if (select) {
    select.addEventListener('change', (e) => {
      currentDeviceId = e.target.value;
      loadDeviceDetails(currentDeviceId);
    });
  }

  // Remote Lock Toggle
  document.getElementById('btnToggleLock').addEventListener('click', async () => {
    if (!currentDevice || !currentDeviceId) return;
    const newLockState = !currentDevice.isLocked;
    const commandType = newLockState ? 'LOCK_DEVICE' : 'UNLOCK_DEVICE';

    try {
      const res = await authFetch(`/api/devices/${currentDeviceId}/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: commandType })
      });
      const data = await res.json();
      if (data.success) {
        currentDevice.isLocked = newLockState;
        updateLockStateUI(newLockState);
      }
    } catch (err) {
      console.error('Failed to dispatch lock command:', err);
    }
  });

  // Daily Limit Range Change
  const range = document.getElementById('dailyLimitRange');
  range.addEventListener('input', (e) => {
    updateLimitDisplay(parseInt(e.target.value, 10));
  });
  range.addEventListener('change', async (e) => {
    const val = parseInt(e.target.value, 10);
    await updatePolicyOnServer({ dailyScreenTimeLimitMinutes: val });
  });

  // Tab Switching
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.tab-pane').forEach(p => p.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById(btn.dataset.tab).classList.add('active');
    });
  });

  // Add App Rule
  document.getElementById('btnAddAppRule').addEventListener('click', async () => {
    const input = document.getElementById('customAppInput');
    const pkg = input.value.trim();
    if (!pkg || !currentDevice?.policy) return;

    if (!currentDevice.policy.blockedPackages.includes(pkg)) {
      currentDevice.policy.blockedPackages.push(pkg);
      await updatePolicyOnServer({ blockedPackages: currentDevice.policy.blockedPackages });
      renderPolicyUI(currentDevice.policy);
    }
    input.value = '';
  });

  // Add Web Rule
  document.getElementById('btnAddWebRule').addEventListener('click', async () => {
    const input = document.getElementById('customWebInput');
    const domain = input.value.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    if (!domain || !currentDevice?.policy) return;

    if (!currentDevice.policy.blockedDomains.includes(domain)) {
      currentDevice.policy.blockedDomains.push(domain);
      await updatePolicyOnServer({ blockedDomains: currentDevice.policy.blockedDomains });
      renderPolicyUI(currentDevice.policy);
    }
    input.value = '';
  });

  // Dismiss SOS
  document.getElementById('btnDismissSos').addEventListener('click', async () => {
    if (!currentAlertId) return;
    try {
      await authFetch(`/api/sos/${currentAlertId}/resolve`, { method: 'POST' });
      hideSosBanner();
    } catch (err) {
      console.error(err);
    }
  });

  // Refresh Location
  document.getElementById('btnRefreshLocation').addEventListener('click', async () => {
    if (!currentDeviceId) return;
    await authFetch(`/api/devices/${currentDeviceId}/command`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'PING_LOCATION' })
    });
  });

  // Pairing Modal
  document.getElementById('btnPairNew').addEventListener('click', async () => {
    if (!parentToken) {
      openAuthModal(false);
      return;
    }
    try {
      const res = await authFetch('/api/pair/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ childName: "Junior's Android" })
      });
      const data = await res.json();
      if (data.pairingCode) {
        document.getElementById('generatedCodeDisplay').textContent = data.pairingCode;
        document.getElementById('pairingModal').classList.remove('hidden');
      }
    } catch (err) {
      console.error(err);
    }
  });

  document.getElementById('btnCloseModal').addEventListener('click', () => {
    document.getElementById('pairingModal').classList.add('hidden');
  });

  // Simulator Drawer Toggle
  document.getElementById('toggleSimulatorBtn').addEventListener('click', () => {
    const content = document.getElementById('simulatorContent');
    content.style.display = content.style.display === 'none' ? 'block' : 'none';
  });

  // Simulator Actions
  setupSimulator();
}

async function updatePolicyOnServer(updates) {
  if (!currentDeviceId) return;
  try {
    const res = await authFetch(`/api/devices/${currentDeviceId}/policy`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(updates)
    });
    const data = await res.json();
    if (data.success && currentDevice) {
      currentDevice.policy = data.policy;
    }
  } catch (err) {
    console.error('Failed to update policy:', err);
  }
}

// Global removal helpers
window.removeBlockedApp = async function(pkg) {
  if (!currentDevice?.policy) return;
  currentDevice.policy.blockedPackages = currentDevice.policy.blockedPackages.filter(p => p !== pkg);
  await updatePolicyOnServer({ blockedPackages: currentDevice.policy.blockedPackages });
  renderPolicyUI(currentDevice.policy);
};

window.removeBlockedDomain = async function(domain) {
  if (!currentDevice?.policy) return;
  currentDevice.policy.blockedDomains = currentDevice.policy.blockedDomains.filter(d => d !== domain);
  await updatePolicyOnServer({ blockedDomains: currentDevice.policy.blockedDomains });
  renderPolicyUI(currentDevice.policy);
};

// ==========================================
// Embedded Simulator (Simulates Android Child Device)
// ==========================================
function setupSimulator() {
  let simLat = 37.774929;
  let simLng = -122.419416;
  let simBattery = 78;
  let simCharging = false;

  document.getElementById('simWalkBtn').addEventListener('click', () => {
    if (!currentDeviceId) return;
    simLat += (Math.random() - 0.45) * 0.001;
    simLng += (Math.random() - 0.45) * 0.001;
    simBattery = Math.max(5, simBattery - 1);

    const telemetry = {
      deviceId: currentDeviceId,
      location: {
        latitude: simLat,
        longitude: simLng,
        accuracy: 5.0,
        speed: 1.4,
        timestamp: Date.now()
      },
      battery: {
        level: simBattery,
        isCharging: simCharging,
        timestamp: Date.now()
      },
      screenTimeMinutesToday: (currentDevice?.telemetry?.screenTimeMinutesToday || 0) + 1,
      isLocked: currentDevice?.isLocked || false,
      online: true,
      lastSeen: Date.now()
    };

    if (socket && socket.connected) {
      socket.emit('child:telemetry', { deviceId: currentDeviceId, telemetry });
    }
    updateTelemetryUI(telemetry);
  });

  document.getElementById('simBatteryDrainBtn').addEventListener('click', () => {
    if (!currentDeviceId) return;
    simBattery = Math.max(5, simBattery - 15);
    const telemetry = {
      deviceId: currentDeviceId,
      battery: { level: simBattery, isCharging: false, timestamp: Date.now() }
    };
    if (socket && socket.connected) {
      socket.emit('child:telemetry', { deviceId: currentDeviceId, telemetry });
    }
  });

  document.getElementById('simChargeToggleBtn').addEventListener('click', () => {
    if (!currentDeviceId) return;
    simCharging = !simCharging;
    const telemetry = {
      deviceId: currentDeviceId,
      battery: { level: simBattery, isCharging: simCharging, timestamp: Date.now() }
    };
    if (socket && socket.connected) {
      socket.emit('child:telemetry', { deviceId: currentDeviceId, telemetry });
    }
  });

  document.getElementById('simSosTriggerBtn').addEventListener('click', () => {
    if (!currentDeviceId) return;
    const payload = {
      deviceId: currentDeviceId,
      location: { latitude: simLat, longitude: simLng, accuracy: 4.2 },
      battery: { level: simBattery, isCharging: simCharging }
    };
    if (socket && socket.connected) {
      socket.emit('child:sos', payload);
    }
  });
}
