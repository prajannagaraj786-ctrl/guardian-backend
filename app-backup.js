/**
 * Guardian Parental Control - Parent Dashboard Client Logic
 */

let map = null;
let childMarker = null;
let accuracyCircle = null;
let breadcrumbPath = null;
let socket = null;

let currentDeviceId = 'child-pixel-01';
let currentDevice = null;
let locationHistoryPoints = [];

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

document.addEventListener('DOMContentLoaded', () => {
  initMap();
  initSocket();
  setupUIEventListeners();
  loadDeviceDetails(currentDeviceId);
});

// ==========================================
// Map Initialization
// ==========================================
function initMap() {
  // Center on default coordinates (San Francisco demo or current)
  map = L.map('map').setView([37.774929, -122.419416], 15);

  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '© OpenStreetMap contributors'
  }).addTo(map);

  // Custom pulsing marker icon for child
  const childIcon = L.divIcon({
    className: 'custom-child-marker',
    html: `<div style="background-color: #3b82f6; width: 22px; height: 22px; border-radius: 50%; border: 3px solid white; box-shadow: 0 0 10px rgba(59,130,246,0.8); display:flex; align-items:center; justify-content:center; color:white; font-size:10px;"><i class="fa-solid fa-child"></i></div>`,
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
        socket.emit('identify', { role: 'PARENT' });
        if (badge) badge.classList.add('online');
      });

      socket.on('disconnect', () => {
        if (badge) badge.classList.remove('online');
      });

      socket.on('connect_error', () => {
        setupFallbackSocket();
      });

      // Real-time Telemetry Updates (GPS + Battery)
      socket.on('parent:telemetry_update', (data) => {
        if (data.deviceId === currentDeviceId) {
          updateTelemetryUI(data.telemetry);
        }
      });

      // Emergency SOS Alert
      socket.on('parent:sos_alert', (alert) => {
        console.warn('[SOS Alert Received]', alert);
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
      console.warn('Socket.IO initialization error, using local fallback:', e);
    }
  }

  setupFallbackSocket();
}

function setupFallbackSocket() {
  const badge = document.getElementById('connectionBadge');
  if (badge) {
    badge.classList.add('online');
    badge.innerHTML = '<span class="dot"></span> Local Server Mode';
  }

  // Provide mock socket interface for simulator buttons so UI reacts instantly
  socket = {
    emit: function(event, payload) {
      if (event === 'child:telemetry' && payload?.telemetry) {
        updateTelemetryUI(payload.telemetry);
      } else if (event === 'child:sos') {
        showSosBanner({
          alertId: 'sos-' + Date.now(),
          deviceId: payload.deviceId || currentDeviceId,
          childName: currentDevice?.name || 'Alex',
          location: payload.location || { latitude: 37.774929, longitude: -122.419416 },
          battery: payload.battery || { level: 78, isCharging: false },
          timestamp: Date.now()
        });
      }
    },
    on: function() {}
  };
}

// ==========================================
// Data Fetching & Sync
// ==========================================
async function loadDeviceDetails(deviceId) {
  try {
    const res = await fetch(`/api/devices/${deviceId}`);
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
  try {
    const res = await fetch(`/api/devices/${deviceId}/telemetry/history`);
    const data = await res.json();
    if (data.success && data.history) {
      locationHistoryPoints = data.history.map(h => [h.location.latitude, h.location.longitude]);
      breadcrumbPath.setLatLngs(locationHistoryPoints);
    }
  } catch (err) {
    console.error('Failed to load history:', err);
  }
}

// ==========================================
// UI Rendering
// ==========================================
function renderDeviceUI(device) {
  if (device.telemetry) {
    updateTelemetryUI(device.telemetry);
  }

  // Update Lock State Button
  updateLockStateUI(device.isLocked);

  // Update Policy
  if (device.policy) {
    renderPolicyUI(device.policy);
  }

  // Check if SOS active
  if (device.activeSos) {
    showSosBanner(device.activeSos);
  } else {
    hideSosBanner();
  }
}

function updateTelemetryUI(telemetry) {
  const { location, battery, screenTimeMinutesToday, lastSeen } = telemetry;

  if (location && map && childMarker) {
    const latLng = [location.latitude, location.longitude];
    childMarker.setLatLng(latLng);
    accuracyCircle.setLatLng(latLng);
    accuracyCircle.setRadius(location.accuracy || 10);
    map.panTo(latLng);

    document.getElementById('accuracyText').textContent = `± ${(location.accuracy || 10).toFixed(1)} meters`;
    document.getElementById('speedText').textContent = `${Math.round((location.speed || 0) * 3.6)} km/h`;

    // Add to history trail
    locationHistoryPoints.push(latLng);
    if (locationHistoryPoints.length > 50) locationHistoryPoints.shift();
    breadcrumbPath.setLatLngs(locationHistoryPoints);
  }

  // Battery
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

  // Screen Time
  if (screenTimeMinutesToday !== undefined && currentDevice?.policy) {
    const limit = currentDevice.policy.dailyScreenTimeLimitMinutes;
    document.getElementById('screenTimeUsage').textContent = `${screenTimeMinutesToday}m / ${limit}m`;
    const pct = Math.min(100, Math.round((screenTimeMinutesToday / limit) * 100));
    document.getElementById('screenTimeProgress').style.width = `${pct}%`;
  }

  if (lastSeen) {
    document.getElementById('lastSeenText').textContent = `Updated: ${new Date(lastSeen).toLocaleTimeString()}`;
  }
}

function updateLockStateUI(isLocked) {
  const btn = document.getElementById('btnToggleLock');
  const icon = document.getElementById('lockStatusIcon');
  const heading = document.getElementById('lockStatusHeading');
  const sub = document.getElementById('lockStatusSub');

  if (isLocked) {
    icon.className = 'lock-icon locked';
    icon.innerHTML = '<i class="fa-solid fa-lock"></i>';
    heading.textContent = 'Device Locked';
    sub.textContent = 'Screen lock is actively enforced';
    btn.className = 'btn btn-secondary';
    btn.innerHTML = '<i class="fa-solid fa-lock-open"></i> Unlock Device';
  } else {
    icon.className = 'lock-icon';
    icon.innerHTML = '<i class="fa-solid fa-lock-open"></i>';
    heading.textContent = 'Device Unlocked';
    sub.textContent = 'Child has access to permitted apps';
    btn.className = 'btn btn-danger';
    btn.innerHTML = '<i class="fa-solid fa-lock"></i> Lock Device Now';
  }
}

function renderPolicyUI(policy) {
  // Daily screen limit slider
  const range = document.getElementById('dailyLimitRange');
  range.value = policy.dailyScreenTimeLimitMinutes;
  updateLimitDisplay(policy.dailyScreenTimeLimitMinutes);

  // App blacklist
  const appList = document.getElementById('appList');
  appList.innerHTML = '';
  policy.blockedPackages.forEach(pkg => {
    const appName = APP_NAMES[pkg] || pkg;
    const item = document.createElement('div');
    item.className = 'filter-item';
    item.innerHTML = `
      <div class="filter-item-info">
        <i class="fa-brands fa-android"></i>
        <span><strong>${appName}</strong> <small style="color:var(--text-secondary)">(${pkg})</small></span>
      </div>
      <div style="display:flex; align-items:center; gap:8px;">
        <span class="filter-badge">Blocked</span>
        <button class="btn-remove" onclick="removeBlockedApp('${pkg}')"><i class="fa-solid fa-trash-can"></i></button>
      </div>
    `;
    appList.appendChild(item);
  });

  // Web blacklist
  const webList = document.getElementById('webList');
  webList.innerHTML = '';
  policy.blockedDomains.forEach(domain => {
    const item = document.createElement('div');
    item.className = 'filter-item';
    item.innerHTML = `
      <div class="filter-item-info">
        <i class="fa-solid fa-globe"></i>
        <span>${domain}</span>
      </div>
      <div style="display:flex; align-items:center; gap:8px;">
        <span class="filter-badge">Blocked</span>
        <button class="btn-remove" onclick="removeBlockedDomain('${domain}')"><i class="fa-solid fa-trash-can"></i></button>
      </div>
    `;
    webList.appendChild(item);
  });
}

function updateLimitDisplay(minutes) {
  const hrs = Math.floor(minutes / 60);
  const mins = minutes % 60;
  document.getElementById('limitValueDisplay').textContent = `${hrs} hours ${mins.toString().padStart(2, '0')} mins`;
}

// ==========================================
// SOS Alert Handling
// ==========================================
let currentAlertId = null;

function showSosBanner(alert) {
  currentAlertId = alert.alertId;
  const banner = document.getElementById('sosBanner');
  banner.classList.remove('hidden');

  document.getElementById('sosTitle').textContent = `EMERGENCY SOS: ${alert.childName.toUpperCase()}!`;
  document.getElementById('sosTime').innerHTML = `<i class="fa-regular fa-clock"></i> ${new Date(alert.timestamp).toLocaleTimeString()}`;
  document.getElementById('sosCoords').innerHTML = `<i class="fa-solid fa-location-crosshairs"></i> ${alert.location.latitude.toFixed(5)}, ${alert.location.longitude.toFixed(5)}`;

  const navLink = `https://www.google.com/maps/dir/?api=1&destination=${alert.location.latitude},${alert.location.longitude}`;
  document.getElementById('btnNavigateMaps').setAttribute('href', navLink);

  // Pan map directly to SOS coordinate with zoom
  if (map) {
    map.setView([alert.location.latitude, alert.location.longitude], 17);
  }
}

function hideSosBanner() {
  document.getElementById('sosBanner').classList.add('hidden');
  currentAlertId = null;
}

// ==========================================
// User Interaction & API Calls
// ==========================================
function setupUIEventListeners() {
  // Remote Lock Toggle
  document.getElementById('btnToggleLock').addEventListener('click', async () => {
    if (!currentDevice) return;
    const newLockState = !currentDevice.isLocked;
    const commandType = newLockState ? 'LOCK_DEVICE' : 'UNLOCK_DEVICE';

    try {
      const res = await fetch(`/api/devices/${currentDeviceId}/command`, {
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
    updateLimitDisplay(parseInt(e.target.value));
  });
  range.addEventListener('change', async (e) => {
    const val = parseInt(e.target.value);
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
      await fetch(`/api/sos/${currentAlertId}/resolve`, { method: 'POST' });
      hideSosBanner();
    } catch (err) {
      console.error(err);
    }
  });

  // Refresh Location
  document.getElementById('btnRefreshLocation').addEventListener('click', async () => {
    await fetch(`/api/devices/${currentDeviceId}/command`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'PING_LOCATION' })
    });
  });

  // Pairing Modal
  document.getElementById('btnPairNew').addEventListener('click', async () => {
    try {
      const res = await fetch('/api/pair/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ parentId: 'parent-demo-01', childName: "Junior's Android" })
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
    const res = await fetch(`/api/devices/${currentDeviceId}/policy`, {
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

  // Move GPS Button
  document.getElementById('simBtnMove').addEventListener('click', () => {
    simLat += (Math.random() - 0.45) * 0.003;
    simLng += (Math.random() - 0.45) * 0.003;
    
    socket.emit('child:telemetry', {
      deviceId: currentDeviceId,
      telemetry: {
        location: {
          latitude: simLat,
          longitude: simLng,
          accuracy: 5.2,
          speed: 3.5, // ~12 km/h walking/biking
          timestamp: Date.now()
        }
      }
    });
  });

  // Battery Drop Button
  document.getElementById('simBtnBatteryDrop').addEventListener('click', () => {
    simBattery = Math.max(5, simBattery - 10);
    socket.emit('child:telemetry', {
      deviceId: currentDeviceId,
      telemetry: {
        battery: {
          level: simBattery,
          isCharging: simCharging,
          timestamp: Date.now()
        }
      }
    });
  });

  // Toggle Charging
  document.getElementById('simBtnCharging').addEventListener('click', () => {
    simCharging = !simCharging;
    socket.emit('child:telemetry', {
      deviceId: currentDeviceId,
      telemetry: {
        battery: {
          level: simBattery,
          isCharging: simCharging,
          timestamp: Date.now()
        }
      }
    });
  });

  // Trigger SOS Button
  document.getElementById('simBtnSos').addEventListener('click', () => {
    socket.emit('child:sos', {
      deviceId: currentDeviceId,
      location: {
        latitude: simLat,
        longitude: simLng,
        accuracy: 4.0,
        timestamp: Date.now()
      },
      battery: {
        level: simBattery,
        isCharging: simCharging,
        timestamp: Date.now()
      }
    });
  });
}
