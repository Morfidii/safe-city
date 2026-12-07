// ==================== Configuration & State ====================

const API_BASE_URL = '/api';

let map;
let mapMarkers = [];
let hotspotMarkers = [];
let routeEndMarkers = [];
let pickPreviewMarker = null;
let mapPickMode = null;
let hotspotsVisible = false;
let mapFiltersVisible = false;

let cachedIncidents = [];
let cachedDistricts = [];
let cachedHotspots = [];

let currentTransport = 'car';
let currentRouteType = 'fast';
let currentRouteAlpha = 1.0;
let currentSelectedDistrict = 'Bostandyk';
let currentDistrictIncidents = [];
let activeDistrictServiceFilter = '';
let currentIncidentId = 1;
let sosTargetMode = 'self';

let currentUserCoords = { lng: 76.889709, lat: 43.238949 };
let reportCoords = { lng: 76.889709, lat: 43.238949 };
let alertRadiusMeters = 1000;
let backgroundLocationEnabled = true;
let lastGeoAlertSignature = '';

let geoWatchId = null;
let sosHoldTimer = null;
let sosHoldInterval = null;

const DEFAULT_APP_SETTINGS = {
    sos_hold_seconds: 0,
    alert_radius_meters: 1000,
    background_location: true,
    language: 'en'
};

let appSettings = Object.assign(
    {},
    DEFAULT_APP_SETTINGS,
    JSON.parse(localStorage.getItem('safecity_settings') || '{}')
);

const I18N = {
    en: {
        nav_map: 'Crime Map',
        nav_routing: 'Routing',
        nav_reports: 'Reports',
        nav_emergency: 'Emergency',
        hotspots_btn: 'Hotspots',
        filters_btn: 'Filters',
        geo_alert_title: 'Risk Zone Nearby',
        settings_title: 'PROFILE & SETTINGS',
        routing_title: 'Route Planning',
        make_report_title: 'MAKE A REPORT',
        emergency_title: 'EMERGENCY DISPATCH',
        edit_profile: 'Edit Profile (Name, Photo, Login)',
        my_reports: 'My Reports & Moderation Status',
        sos_method: 'SOS Activation',
        alert_radius: 'Alert Radius',
        bg_location: 'Background Location',
        language: 'Language',
        privacy_ethics: 'Data Privacy & Research Ethics'
    },
    ru: {
        nav_map: 'Карта',
        nav_routing: 'Маршруты',
        nav_reports: 'Репорты',
        nav_emergency: 'Службы',
        hotspots_btn: 'Хотспоты',
        filters_btn: 'Фильтры',
        geo_alert_title: 'Рядом зона риска',
        settings_title: 'ПРОФИЛЬ И НАСТРОЙКИ',
        routing_title: 'Построение маршрута',
        make_report_title: 'СООБЩИТЬ ОБ ИНЦИДЕНТЕ',
        emergency_title: 'ЭКСТРЕННЫЕ СЛУЖБЫ',
        edit_profile: 'Редактировать профиль (Имя, Фото, Логин)',
        my_reports: 'Мои репорты и статус модерации',
        sos_method: 'Активация SOS',
        alert_radius: 'Радиус оповещений',
        bg_location: 'Фоновая геолокация',
        language: 'Язык интерфейса',
        privacy_ethics: 'Приватность данных и этика'
    }
};

let authToken = localStorage.getItem('safecity_token') || '';
let currentUser = JSON.parse(localStorage.getItem('safecity_user') || 'null');

let allEmergencyArticles = [];
let activeEmergencyService = '';
let activeCustomGroupId = null;
let selectedCreatorArticleIds = new Set();
let customArticleGroups = [];

const MODERATION_REASON_LABELS = {
    clean: 'Passed checks',
    too_short: 'Text too short',
    excessive_caps: 'Excessive caps',
    spam_pattern: 'Spam / link pattern',
    profanity: 'Profanity filter',
    near_duplicate: 'Duplicate nearby',
    burst_submitter: 'Frequent submissions'
};

// ==================== Settings, I18N & SOS Hold ====================

function saveLocalSettings() {
    localStorage.setItem('safecity_settings', JSON.stringify(appSettings));
}

function applyLanguageUI() {
    const lang = appSettings.language === 'ru' ? 'ru' : 'en';
    const dict = I18N[lang] || I18N.en;
    document.querySelectorAll('[data-i18n]').forEach((el) => {
        const key = el.getAttribute('data-i18n');
        if (dict[key]) el.textContent = dict[key];
    });
}

function applySettingsToUI() {
    alertRadiusMeters = Number(appSettings.alert_radius_meters) || 1000;
    backgroundLocationEnabled = Boolean(appSettings.background_location);

    const sosLabel = document.getElementById('sosMethodLabel');
    const radiusLabel = document.getElementById('alertRadiusLabel');
    const bgLabel = document.getElementById('bgLocationLabel');
    const langLabel = document.getElementById('languageLabel');

    if (sosLabel) {
        const holdSec = Number(appSettings.sos_hold_seconds) || 0;
        sosLabel.textContent = holdSec > 0
            ? (appSettings.language === 'ru' ? `Удержание ${holdSec}с` : `Hold ${holdSec}s`)
            : (appSettings.language === 'ru' ? 'Мгновенно' : 'Instant Tap');
    }
    if (radiusLabel) {
        radiusLabel.textContent = `${alertRadiusMeters}m`;
    }
    if (bgLabel) {
        bgLabel.textContent = backgroundLocationEnabled ? 'ON' : 'OFF';
        bgLabel.className = `badge ${backgroundLocationEnabled ? 'bg-success' : 'bg-secondary'}`;
    }
    if (langLabel) {
        langLabel.textContent = (appSettings.language || 'en').toUpperCase();
    }

    applyLanguageUI();
    syncBackgroundLocationWatcher();
}

function syncBackgroundLocationWatcher() {
    if (!navigator.geolocation) return;

    if (backgroundLocationEnabled && geoWatchId === null) {
        geoWatchId = navigator.geolocation.watchPosition(
            (pos) => {
                currentUserCoords = {
                    lng: pos.coords.longitude,
                    lat: pos.coords.latitude
                };
                checkProximityGeoAlerts();
            },
            () => {},
            { enableHighAccuracy: false, maximumAge: 15000, timeout: 10000 }
        );
    } else if (!backgroundLocationEnabled && geoWatchId !== null) {
        navigator.geolocation.clearWatch(geoWatchId);
        geoWatchId = null;
        dismissGeoAlert();
    }
}

async function persistSetting(field, value) {
    appSettings[field] = value;
    saveLocalSettings();
    applySettingsToUI();

    try {
        await apiRequest('/user/settings', {
            method: 'PATCH',
            body: JSON.stringify({ [field]: value })
        });
    } catch (_) {}
}

async function cycleSosMethod() {
    const nextHold = Number(appSettings.sos_hold_seconds) > 0 ? 0 : 3;
    if (currentUser) {
        currentUser.sos_hold_seconds = nextHold;
        localStorage.setItem('safecity_user', JSON.stringify(currentUser));
    }
    await persistSetting('sos_hold_seconds', nextHold);
}

async function cycleAlertRadius() {
    const steps = [500, 1000, 2000];
    const current = Number(appSettings.alert_radius_meters) || 1000;
    const nextRadius = steps[(steps.indexOf(current) + 1) % steps.length];
    lastGeoAlertSignature = '';
    if (currentUser) {
        currentUser.alert_radius_meters = nextRadius;
        localStorage.setItem('safecity_user', JSON.stringify(currentUser));
    }
    await persistSetting('alert_radius_meters', nextRadius);
    checkProximityGeoAlerts();
}

async function toggleBackgroundLocation() {
    const nextState = !Boolean(appSettings.background_location);
    if (currentUser) {
        currentUser.background_location = nextState;
        localStorage.setItem('safecity_user', JSON.stringify(currentUser));
    }
    await persistSetting('background_location', nextState);
    if (nextState) checkProximityGeoAlerts();
}

async function toggleLanguage() {
    const nextLang = appSettings.language === 'ru' ? 'en' : 'ru';
    if (currentUser) {
        currentUser.language = nextLang;
        localStorage.setItem('safecity_user', JSON.stringify(currentUser));
    }
    await persistSetting('language', nextLang);
}

function toggleResearchEthicsSection() {
    const box = document.getElementById('researchEthicsContainer');
    const chevron = document.getElementById('researchEthicsChevron');
    if (!box) return;
    const isHidden = box.style.display === 'none';
    box.style.display = isHidden ? 'block' : 'none';
    if (chevron) {
        chevron.className = isHidden ? 'bi bi-chevron-up' : 'bi bi-chevron-down';
    }
}

function startSosPress() {
    const holdSec = Number(appSettings.sos_hold_seconds) || 0;
    if (holdSec <= 0) {
        openSosConfirm();
        return;
    }

    cancelSosPress();
    const btnText = document.getElementById('sosBtnText');
    let remaining = holdSec;
    if (btnText) btnText.textContent = `${remaining}s...`;

    sosHoldInterval = setInterval(() => {
        remaining -= 1;
        if (btnText && remaining > 0) {
            btnText.textContent = `${remaining}s...`;
        }
    }, 1000);

    sosHoldTimer = setTimeout(() => {
        cancelSosPress();
        openSosConfirm();
    }, holdSec * 1000);
}

function cancelSosPress() {
    if (sosHoldTimer) {
        clearTimeout(sosHoldTimer);
        sosHoldTimer = null;
    }
    if (sosHoldInterval) {
        clearInterval(sosHoldInterval);
        sosHoldInterval = null;
    }
    const btnText = document.getElementById('sosBtnText');
    if (btnText) btnText.textContent = 'SOS';
}

// ==================== API, Formatting & Session Helpers ====================

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function formatModerationReasons(reasonStr) {
    if (!reasonStr) return '';
    return String(reasonStr)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((code) => MODERATION_REASON_LABELS[code] || code)
        .join(', ');
}

function getGuestClientKey() {
    let key = localStorage.getItem('safecity_guest_key');
    if (!key) {
        key = 'guest_' + Math.random().toString(36).slice(2) + '_' + Date.now().toString(36);
        localStorage.setItem('safecity_guest_key', key);
    }
    return key;
}

async function apiRequest(path, options = {}) {
    const headers = Object.assign({}, options.headers || {});
    if (authToken) {
        headers['Authorization'] = `Bearer ${authToken}`;
    } else {
        headers['X-Client-Key'] = getGuestClientKey();
    }
    if (!(options.body instanceof FormData) && !headers['Content-Type'] && options.body) {
        headers['Content-Type'] = 'application/json';
    }

    const response = await fetch(`${API_BASE_URL}${path}`, Object.assign({}, options, { headers }));
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        const reasonDetail = data.moderation_reason ? ` (${formatModerationReasons(data.moderation_reason)})` : '';
        throw new Error((data.error || `HTTP ${response.status}`) + reasonDetail);
    }
    return data;
}

function syncUserUI() {
    const topImg = document.getElementById('topProfileAvatarImg');
    const topIcon = document.getElementById('topProfileAvatarIcon');
    const settingsImg = document.getElementById('settingsAvatarImg');
    const settingsInitial = document.getElementById('settingsAvatarInitial');
    const settingsName = document.getElementById('settingsUserFullName');
    const settingsLoginEmail = document.getElementById('settingsUserLoginEmail');
    const settingsStats = document.getElementById('settingsUserStatsBadge');
    const authActionBtn = document.getElementById('authActionBtn');
    const sosNameEl = document.getElementById('sosFullNameInput');

    if (currentUser) {
        if (currentUser.language) appSettings.language = currentUser.language;
        if (currentUser.sos_hold_seconds !== undefined && currentUser.sos_hold_seconds !== null) {
            appSettings.sos_hold_seconds = Number(currentUser.sos_hold_seconds);
        }
        if (currentUser.alert_radius_meters) {
            appSettings.alert_radius_meters = Number(currentUser.alert_radius_meters);
        }
        if (typeof currentUser.background_location === 'boolean') {
            appSettings.background_location = currentUser.background_location;
        }
        saveLocalSettings();
    }
    applySettingsToUI();

    if (currentUser) {
        const displayName = currentUser.full_name || currentUser.login || 'Citizen';
        const initial = displayName.charAt(0).toUpperCase();
        const avatarUrl = currentUser.avatar_url || '';

        if (avatarUrl) {
            if (topImg) { topImg.src = avatarUrl; topImg.style.display = 'block'; }
            if (topIcon) topIcon.style.display = 'none';
            if (settingsImg) { settingsImg.src = avatarUrl; settingsImg.style.display = 'block'; }
            if (settingsInitial) settingsInitial.style.display = 'none';
        } else {
            if (topImg) topImg.style.display = 'none';
            if (topIcon) topIcon.style.display = 'block';
            if (settingsImg) { settingsImg.style.display = 'none'; }
            if (settingsInitial) { settingsInitial.textContent = initial; settingsInitial.style.display = 'inline'; }
        }

        if (settingsName) settingsName.textContent = displayName;
        if (settingsLoginEmail) settingsLoginEmail.textContent = `@${currentUser.login} • ${currentUser.email || ''}`;
        if (settingsStats) settingsStats.textContent = `Reports: ${currentUser.reports_count ?? 0}`;
        if (sosNameEl) sosNameEl.value = displayName;
        if (authActionBtn) {
            authActionBtn.classList.remove('text-primary');
            authActionBtn.classList.add('text-danger');
            authActionBtn.innerHTML = '<i class="bi bi-box-arrow-right me-2"></i>Log Out';
        }
    } else {
        if (topImg) topImg.style.display = 'none';
        if (topIcon) topIcon.style.display = 'block';
        if (settingsImg) { settingsImg.style.display = 'none'; }
        if (settingsInitial) { settingsInitial.textContent = 'G'; settingsInitial.style.display = 'inline'; }
        if (settingsName) settingsName.textContent = 'Guest User';
        if (settingsLoginEmail) settingsLoginEmail.textContent = 'Not authorized';
        if (settingsStats) settingsStats.textContent = 'Reports: 0';
        if (authActionBtn) {
            authActionBtn.classList.remove('text-danger');
            authActionBtn.classList.add('text-primary');
            authActionBtn.innerHTML = '<i class="bi bi-box-arrow-in-right me-2"></i>Log In / Register';
        }
    }
}

async function restoreSession() {
    const loginView = document.getElementById('loginView');
    if (!authToken) {
        syncUserUI();
        return;
    }
    if (loginView) loginView.style.display = 'none';
    try {
        const res = await apiRequest('/auth/me');
        if (res.user) {
            currentUser = res.user;
            localStorage.setItem('safecity_user', JSON.stringify(currentUser));
        }
    } catch (_) {
        authToken = '';
        currentUser = null;
        localStorage.removeItem('safecity_token');
        localStorage.removeItem('safecity_user');
        if (loginView) loginView.style.display = 'flex';
    }
    syncUserUI();
}

// ==================== Geolocation & Proximity Geo-Alerts ====================

function haversineMetersJS(lng1, lat1, lng2, lat2) {
    const r = 6371000;
    const dLat = ((lat2 - lat1) * Math.PI) / 180;
    const dLng = ((lng2 - lng1) * Math.PI) / 180;
    const a =
        Math.sin(dLat / 2) ** 2 +
        Math.cos((lat1 * Math.PI) / 180) *
        Math.cos((lat2 * Math.PI) / 180) *
        Math.sin(dLng / 2) ** 2;
    return 2 * r * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function dismissGeoAlert() {
    const banner = document.getElementById('geoAlertBanner');
    if (banner) banner.style.display = 'none';
}

function checkProximityGeoAlerts() {
    if (!backgroundLocationEnabled) return;
    const banner = document.getElementById('geoAlertBanner');
    const textEl = document.getElementById('geoAlertBannerText');
    if (!banner || !textEl) return;

    const nearbyIncidents = cachedIncidents.filter((inc) => {
        if (typeof inc.lng !== 'number' || typeof inc.lat !== 'number') return false;
        return haversineMetersJS(currentUserCoords.lng, currentUserCoords.lat, inc.lng, inc.lat) <= alertRadiusMeters;
    });

    const nearbyHotspots = cachedHotspots.filter((hs) => {
        if (typeof hs.lng !== 'number' || typeof hs.lat !== 'number') return false;
        return haversineMetersJS(currentUserCoords.lng, currentUserCoords.lat, hs.lng, hs.lat) <= alertRadiusMeters;
    });

    if (!nearbyIncidents.length && !nearbyHotspots.length) return;

    const sig = `${nearbyHotspots.map((h) => h.rank).join(',')}|${nearbyIncidents.slice(0, 5).map((i) => i.id).join(',')}|${alertRadiusMeters}`;
    if (sig === lastGeoAlertSignature) return;
    lastGeoAlertSignature = sig;

    const parts = [];
    if (nearbyHotspots.length) {
        parts.push(`${nearbyHotspots.length} hotspot(s) within ${alertRadiusMeters}m`);
    }
    if (nearbyIncidents.length) {
        parts.push(`${nearbyIncidents.length} recent incident(s) within ${alertRadiusMeters}m`);
    }
    textEl.textContent = parts.join(' • ');
    banner.style.display = 'block';
}

function detectUserLocation() {
    if (!navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(
        (pos) => {
            currentUserCoords = {
                lng: pos.coords.longitude,
                lat: pos.coords.latitude
            };
            reportCoords = { ...currentUserCoords };
            updateReportCoordsInput();
            checkProximityGeoAlerts();
        },
        () => {}
    );
}

function updateReportCoordsInput() {
    const el = document.getElementById('reportCoordsDisplay');
    if (el) {
        el.value = `${reportCoords.lat.toFixed(5)}, ${reportCoords.lng.toFixed(5)}`;
    }
}

// ==================== Map Initialization, Filters, Clustering & Hotspots ====================

window.addEventListener('DOMContentLoaded', async () => {
    detectUserLocation();
    updateReportCoordsInput();
    await restoreSession();

    const emergencyTbody = document.getElementById('emergencyTableBody');
    if (emergencyTbody) {
        emergencyTbody.addEventListener('click', (e) => {
            const row = e.target.closest('tr[data-article-id]');
            if (!row) return;
            const artId = Number(row.getAttribute('data-article-id'));
            const art = allEmergencyArticles.find((a) => a.id === artId);
            if (art) {
                dispatchEmergency(art.title, art.services);
            }
        });
    }

    map = new maplibregl.Map({
        container: 'map',
        style: 'https://tiles.openfreemap.org/styles/positron',
        center: [currentUserCoords.lng, currentUserCoords.lat],
        zoom: 13,
        attributionControl: false
    });

    map.on('click', (e) => {
        if (!mapPickMode) return;
        const { lng, lat } = e.lngLat;

        if (mapPickMode === 'report') {
            reportCoords = { lng, lat };
            updateReportCoordsInput();

            if (pickPreviewMarker) pickPreviewMarker.remove();
            pickPreviewMarker = new maplibregl.Marker({ color: '#E53E3E' })
                .setLngLat([lng, lat])
                .addTo(map);

            finishMapPick();
            switchTab('reportForm');
        } else if (mapPickMode === 'routeTo') {
            const toInput = document.getElementById('routeToInput');
            if (toInput) {
                toInput.value = `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
            }
            finishMapPick();
            switchTab('rou');
        }
    });

    map.on('zoomend', () => {
        if (document.getElementById('mapClusterSwitch')?.checked) {
            renderMapMarkers();
        }
    });

    map.on('load', async () => {
        map.resize();
        await loadMapData();
    });
});

function toggleMapFiltersPanel() {
    mapFiltersVisible = !mapFiltersVisible;
    const btn = document.getElementById('mapFiltersToggleBtn');
    const panel = document.getElementById('mapFiltersPanel');
    if (btn) btn.classList.toggle('active', mapFiltersVisible);
    if (panel) panel.style.display = mapFiltersVisible ? 'block' : 'none';
}

function resetMapFilters() {
    const svcEl = document.getElementById('mapServiceFilterSelect');
    const perEl = document.getElementById('mapPeriodFilterSelect');
    const cluEl = document.getElementById('mapClusterSwitch');
    if (svcEl) svcEl.value = '';
    if (perEl) perEl.value = '7';
    if (cluEl) cluEl.checked = true;
    onMapFiltersChange();
}

async function onMapFiltersChange() {
    await loadMapData();
}

function getFilteredIncidents() {
    const serviceFilter = document.getElementById('mapServiceFilterSelect')?.value || '';
    const daysFilter = Number(document.getElementById('mapPeriodFilterSelect')?.value ?? 7);
    const nowMs = Date.now();

    return cachedIncidents.filter((inc) => {
        if (typeof inc.lng !== 'number' || typeof inc.lat !== 'number') return false;
        if (serviceFilter && !String(inc.service_codes || '').includes(serviceFilter)) return false;
        if (daysFilter > 0 && inc.created_at) {
            const ageDays = (nowMs - Date.parse(inc.created_at)) / 86400000;
            if (!Number.isNaN(ageDays) && ageDays > daysFilter) return false;
        }
        return true;
    });
}

function clusterIncidentsForZoom(incidents, zoom) {
    const cellDeg = zoom >= 15 ? 0.0012 : (zoom >= 13 ? 0.003 : 0.007);
    const groups = new Map();

    incidents.forEach((inc) => {
        const gx = Math.floor(inc.lng / cellDeg);
        const gy = Math.floor(inc.lat / cellDeg);
        const key = `${gx}:${gy}`;
        if (!groups.has(key)) {
            groups.set(key, { items: [], sumLng: 0, sumLat: 0 });
        }
        const g = groups.get(key);
        g.items.push(inc);
        g.sumLng += inc.lng;
        g.sumLat += inc.lat;
    });

    const clusters = [];
    groups.forEach((g) => {
        clusters.push({
            lng: g.sumLng / g.items.length,
            lat: g.sumLat / g.items.length,
            items: g.items
        });
    });
    return clusters;
}

function createCirclePolygon(lng, lat, radiusMeters, steps = 36) {
    const coords = [];
    const earthRadius = 6371000;
    const latRad = (lat * Math.PI) / 180;
    const lngRad = (lng * Math.PI) / 180;
    const angDist = radiusMeters / earthRadius;

    for (let i = 0; i <= steps; i++) {
        const bearing = (i * 2 * Math.PI) / steps;
        const pLat = Math.asin(
            Math.sin(latRad) * Math.cos(angDist) +
            Math.cos(latRad) * Math.sin(angDist) * Math.cos(bearing)
        );
        const pLng = lngRad + Math.atan2(
            Math.sin(bearing) * Math.sin(angDist) * Math.cos(latRad),
            Math.cos(angDist) - Math.sin(latRad) * Math.sin(pLat)
        );
        coords.push([(pLng * 180) / Math.PI, (pLat * 180) / Math.PI]);
    }

    return {
        type: 'Feature',
        geometry: {
            type: 'Polygon',
            coordinates: [coords]
        }
    };
}

function clearHotspotsFromMap() {
    hotspotMarkers.forEach((m) => m.remove());
    hotspotMarkers = [];
    if (map && map.getLayer('safecity-hotspots-outline')) {
        map.removeLayer('safecity-hotspots-outline');
    }
    if (map && map.getLayer('safecity-hotspots-fill')) {
        map.removeLayer('safecity-hotspots-fill');
    }
    if (map && map.getSource('safecity-hotspots-source')) {
        map.removeSource('safecity-hotspots-source');
    }
}

function getHotspotParams() {
    const radiusM = Number(document.getElementById('hotspotRadiusSelect')?.value || 350);
    const topN = Number(document.getElementById('hotspotTopNSelect')?.value || 6);
    const days = Number(document.getElementById('hotspotDaysSelect')?.value ?? 30);
    const service = document.getElementById('hotspotServiceSelect')?.value || '';
    const type = (document.getElementById('hotspotTypeInput')?.value || '').trim();
    return { radiusM, topN, days, service, type };
}

async function loadHotspotsLayer() {
    if (!map) return;
    clearHotspotsFromMap();

    const { radiusM, topN, days, service, type } = getHotspotParams();
    const query = new URLSearchParams({
        radius_m: String(radiusM),
        top_n: String(topN),
        days: String(days)
    });
    if (service) query.set('service', service);
    if (type) query.set('type', type);

    try {
        const res = await apiRequest(`/hotspots?${query.toString()}`);
        const hotspots = Array.isArray(res.hotspots) ? res.hotspots : [];
        cachedHotspots = hotspots;
        checkProximityGeoAlerts();

        const features = hotspots.map((hs) => {
            const poly = createCirclePolygon(hs.lng, hs.lat, hs.radius_m || radiusM);
            poly.properties = {
                rank: hs.rank,
                incidents_count: hs.incidents_count
            };
            return poly;
        });

        map.addSource('safecity-hotspots-source', {
            type: 'geojson',
            data: {
                type: 'FeatureCollection',
                features
            }
        });

        map.addLayer({
            id: 'safecity-hotspots-fill',
            type: 'fill',
            source: 'safecity-hotspots-source',
            paint: {
                'fill-color': '#E53E3E',
                'fill-opacity': 0.22
            }
        });

        map.addLayer({
            id: 'safecity-hotspots-outline',
            type: 'line',
            source: 'safecity-hotspots-source',
            paint: {
                'line-color': '#C53030',
                'line-width': 2
            }
        });

        hotspots.forEach((hs) => {
            const el = document.createElement('div');
            el.className = 'badge bg-danger rounded-pill shadow';
            el.style.pointerEvents = 'none';
            el.style.fontSize = '11px';
            el.textContent = `#${hs.rank} • ${hs.incidents_count}`;
            const marker = new maplibregl.Marker({ element: el })
                .setLngLat([hs.lng, hs.lat])
                .addTo(map);
            hotspotMarkers.push(marker);
        });
    } catch (err) {
        console.error('Failed to load hotspots:', err);
    }
}

async function onHotspotParamsChange() {
    if (hotspotsVisible) {
        await loadHotspotsLayer();
    }
}

async function toggleHotspotsLayer() {
    hotspotsVisible = !hotspotsVisible;
    const btn = document.getElementById('hotspotsToggleBtn');
    const panel = document.getElementById('hotspotsControlsPanel');
    if (btn) {
        btn.classList.toggle('active', hotspotsVisible);
    }
    if (panel) {
        panel.style.display = hotspotsVisible ? 'block' : 'none';
    }
    if (hotspotsVisible) {
        await loadHotspotsLayer();
    } else {
        clearHotspotsFromMap();
    }
}

function startMapPick(mode) {
    mapPickMode = mode;
    const banner = document.getElementById('mapPickBanner');
    const bannerText = document.getElementById('mapPickBannerText');
    if (bannerText) {
        bannerText.textContent = mode === 'report'
            ? 'Tap anywhere on the map to set incident location'
            : 'Tap destination point on the map';
    }
    if (banner) banner.style.display = 'block';
    map.getCanvas().style.cursor = 'crosshair';
    switchTab('map');
}

function finishMapPick() {
    mapPickMode = null;
    const banner = document.getElementById('mapPickBanner');
    if (banner) banner.style.display = 'none';
    if (map) map.getCanvas().style.cursor = '';
}

function cancelMapPick() {
    const prevMode = mapPickMode;
    finishMapPick();
    if (prevMode === 'report') switchTab('reportForm');
    if (prevMode === 'routeTo') switchTab('rou');
}

function clearMapMarkers() {
    mapMarkers.forEach((marker) => marker.remove());
    mapMarkers = [];
}

function createIncidentMarkerEl(title) {
    const crimeEl = document.createElement('div');
    crimeEl.className = 'map-crime-marker';
    crimeEl.style.width = '22px';
    crimeEl.style.height = '22px';
    crimeEl.style.backgroundColor = '#E53E3E';
    crimeEl.style.border = '3px solid #ffffff';
    crimeEl.style.borderRadius = '50%';
    crimeEl.style.cursor = 'pointer';
    crimeEl.style.pointerEvents = 'auto';
    crimeEl.style.boxShadow = '0 0 10px rgba(0,0,0,0.4)';
    crimeEl.title = title || '';
    return crimeEl;
}

function renderMapMarkers() {
    if (!map) return;
    clearMapMarkers();

    const filteredIncidents = getFilteredIncidents();
    const useClusters = Boolean(document.getElementById('mapClusterSwitch')?.checked);
    const zoom = map.getZoom();

    if (useClusters) {
        const clusters = clusterIncidentsForZoom(filteredIncidents, zoom);
        clusters.forEach((cl) => {
            if (cl.items.length === 1) {
                const inc = cl.items[0];
                const crimeEl = createIncidentMarkerEl(inc.title);
                crimeEl.addEventListener('click', (e) => {
                    e.stopPropagation();
                    openReportDetail(inc.id, inc);
                });

                const marker = new maplibregl.Marker({ element: crimeEl })
                    .setLngLat([inc.lng, inc.lat])
                    .addTo(map);
                mapMarkers.push(marker);
            } else {
                const clusterEl = document.createElement('div');
                clusterEl.className = 'map-cluster-badge';
                clusterEl.textContent = String(cl.items.length);
                clusterEl.title = `${cl.items.length} incidents nearby`;

                clusterEl.addEventListener('click', (e) => {
                    e.stopPropagation();
                    map.easeTo({ center: [cl.lng, cl.lat], zoom: Math.min(17, zoom + 2) });
                });

                const marker = new maplibregl.Marker({ element: clusterEl })
                    .setLngLat([cl.lng, cl.lat])
                    .addTo(map);
                mapMarkers.push(marker);
            }
        });
    } else {
        filteredIncidents.forEach((inc) => {
            const crimeEl = createIncidentMarkerEl(inc.title);
            crimeEl.addEventListener('click', (e) => {
                e.stopPropagation();
                openReportDetail(inc.id, inc);
            });

            const marker = new maplibregl.Marker({ element: crimeEl })
                .setLngLat([inc.lng, inc.lat])
                .addTo(map);
            mapMarkers.push(marker);
        });
    }

    cachedDistricts.forEach((dist) => {
        if (typeof dist.lng !== 'number' || typeof dist.lat !== 'number') return;
        const districtEl = document.createElement('div');
        districtEl.className = 'map-district-badge';
        districtEl.style.pointerEvents = 'auto';
        const badgeColor = dist.risk_score >= 70 ? 'bg-danger' : (dist.risk_score >= 55 ? 'bg-primary' : 'bg-success');
        districtEl.innerHTML = `<span class="badge ${badgeColor} px-2 py-1 shadow" style="cursor:pointer; font-size:12px;">${escapeHtml(dist.name)} (${escapeHtml(dist.risk_score)}/100)</span>`;

        districtEl.addEventListener('click', (e) => {
            e.stopPropagation();
            openDistrictMini(dist.name, dist);
        });

        const marker = new maplibregl.Marker({ element: districtEl })
            .setLngLat([dist.lng, dist.lat])
            .addTo(map);
        mapMarkers.push(marker);
    });
}

async function loadMapData() {
    try {
        const [incData, distData] = await Promise.all([
            apiRequest('/incidents'),
            apiRequest('/districts')
        ]);
        cachedIncidents = Array.isArray(incData.incidents) ? incData.incidents : [];
        cachedDistricts = Array.isArray(distData.districts) ? distData.districts : [];

        renderMapMarkers();
        checkProximityGeoAlerts();

        if (hotspotsVisible) {
            await loadHotspotsLayer();
        }
    } catch (err) {
        console.error('Failed to load map data:', err);
    }
}

// ==================== Navigation & Auth Views ====================

function switchTab(tab) {
    const views = [
        'routingView', 'reportsHubView', 'emergencyView', 'districtMiniView',
        'districtStatsView', 'reportFormView', 'reportDetailView', 'sosConfirmView'
    ];

    closePresetsSheet();

    const loginView = document.getElementById('loginView');
    const registerView = document.getElementById('registerView');
    const settingsView = document.getElementById('settingsView');
    const profileEditView = document.getElementById('profileEditView');

    if (loginView) loginView.style.display = 'none';
    if (registerView) registerView.style.display = 'none';
    if (settingsView) {
        settingsView.classList.remove('show');
        settingsView.style.display = 'none';
    }
    if (profileEditView) {
        profileEditView.classList.remove('show');
        profileEditView.style.display = 'none';
    }

    views.forEach((id) => {
        const el = document.getElementById(id);
        if (el) {
            el.classList.remove('show');
            el.style.display = 'none';
        }
    });

    document.querySelectorAll('.nav-item-custom').forEach((n) => n.classList.remove('active'));

    const showSheet = (id, navId = null, displayType = 'block') => {
        const el = document.getElementById(id);
        if (!el) return;
        el.style.display = displayType;
        setTimeout(() => el.classList.add('show'), 10);
        if (navId) document.getElementById(navId)?.classList.add('active');
    };

    if (tab === 'rou') showSheet('routingView', 'navRou');
    else if (tab === 'rep') showSheet('reportsHubView', 'navRep');
    else if (tab === 'eme') {
        showSheet('emergencyView', 'navEme', 'flex');
        loadEmergencyArticles();
    } else if (tab === 'districtMini') showSheet('districtMiniView');
    else if (tab === 'districtStats') showSheet('districtStatsView');
    else if (tab === 'reportForm') showSheet('reportFormView');
    else if (tab === 'reportDetail') showSheet('reportDetailView');
    else if (tab === 'sosConfirm') showSheet('sosConfirmView');
    else document.getElementById('navMap')?.classList.add('active');

    setTimeout(() => {
        if (map) map.resize();
    }, 300);
}

function switchAuthView(viewName) {
    const loginView = document.getElementById('loginView');
    const registerView = document.getElementById('registerView');
    const loginErr = document.getElementById('loginErrorAlert');
    const regErr = document.getElementById('registerErrorAlert');
    if (loginErr) loginErr.style.display = 'none';
    if (regErr) regErr.style.display = 'none';

    if (viewName === 'register') {
        loginView.style.display = 'none';
        registerView.style.display = 'flex';
    } else {
        registerView.style.display = 'none';
        loginView.style.display = 'flex';
    }
}

async function completeLogin() {
    const login = document.getElementById('loginInput')?.value.trim() || '';
    const password = document.getElementById('loginPasswordInput')?.value || '';
    const errBox = document.getElementById('loginErrorAlert');
    const btn = document.getElementById('loginSubmitBtn');

    if (errBox) errBox.style.display = 'none';
    if (!login || !password) {
        if (errBox) {
            errBox.textContent = 'Enter your login/email and password.';
            errBox.style.display = 'block';
        }
        return;
    }

    if (btn) { btn.disabled = true; btn.textContent = 'SIGNING IN...'; }
    try {
        const data = await apiRequest('/auth/login', {
            method: 'POST',
            body: JSON.stringify({ login, password })
        });
        authToken = data.token;
        currentUser = data.user;
        localStorage.setItem('safecity_token', authToken);
        localStorage.setItem('safecity_user', JSON.stringify(currentUser));
        syncUserUI();

        document.getElementById('loginView').style.display = 'none';
        switchTab('map');
    } catch (err) {
        if (errBox) {
            errBox.textContent = err.message;
            errBox.style.display = 'block';
        }
    } finally {
        if (btn) { btn.disabled = false; btn.textContent = 'LOG IN'; }
    }
}

async function completeRegister() {
    const fullName = document.getElementById('regFullNameInput')?.value.trim() || '';
    const login = document.getElementById('regLoginInput')?.value.trim() || '';
    const email = document.getElementById('regEmailInput')?.value.trim() || '';
    const iin = document.getElementById('regIinInput')?.value.trim() || '';
    const password = document.getElementById('regPasswordInput')?.value || '';
    const errBox = document.getElementById('registerErrorAlert');
    const btn = document.getElementById('registerSubmitBtn');

    if (errBox) errBox.style.display = 'none';
    if (!login || !email || !password) {
        if (errBox) {
            errBox.textContent = 'Please fill in login, email and password.';
            errBox.style.display = 'block';
        }
        return;
    }

    if (btn) { btn.disabled = true; btn.textContent = 'CREATING ACCOUNT...'; }
    try {
        const data = await apiRequest('/auth/register', {
            method: 'POST',
            body: JSON.stringify({
                login,
                email,
                iin,
                password,
                full_name: fullName || login
            })
        });
        authToken = data.token;
        currentUser = data.user;
        localStorage.setItem('safecity_token', authToken);
        localStorage.setItem('safecity_user', JSON.stringify(currentUser));
        syncUserUI();

        document.getElementById('registerView').style.display = 'none';
        switchTab('map');
    } catch (err) {
        if (errBox) {
            errBox.textContent = err.message;
            errBox.style.display = 'block';
        }
    } finally {
        if (btn) { btn.disabled = false; btn.textContent = 'CREATE ACCOUNT'; }
    }
}

function handleLogoutOrLogin() {
    authToken = '';
    currentUser = null;
    localStorage.removeItem('safecity_token');
    localStorage.removeItem('safecity_user');
    syncUserUI();

    const settingsView = document.getElementById('settingsView');
    if (settingsView) {
        settingsView.classList.remove('show');
        settingsView.style.display = 'none';
    }
    switchAuthView('login');
}

// ==================== Profile, My Reports & Settings ====================

function openSettingsView() {
    syncUserUI();
    const settingsView = document.getElementById('settingsView');
    settingsView.style.display = 'flex';
    setTimeout(() => settingsView.classList.add('show'), 10);
}

async function toggleMyReportsSection() {
    const box = document.getElementById('myReportsContainer');
    const chevron = document.getElementById('myReportsChevron');
    if (!box) return;

    const isHidden = box.style.display === 'none';
    box.style.display = isHidden ? 'block' : 'none';
    if (chevron) chevron.className = isHidden ? 'bi bi-chevron-up' : 'bi bi-chevron-down';

    if (!isHidden) return;
    if (!authToken) {
        box.innerHTML = '<div class="text-muted text-center py-2">Sign in to view your submitted reports and moderation status.</div>';
        return;
    }

    try {
        const res = await apiRequest('/user/reports');
        const list = Array.isArray(res.reports) ? res.reports : [];
        if (!list.length) {
            box.innerHTML = '<div class="text-muted text-center py-2">No reports submitted yet.</div>';
            return;
        }
        const badgeClass = (st) => {
            if (st === 'verified') return 'bg-success';
            if (st === 'pending_review') return 'bg-warning text-dark';
            return 'bg-danger';
        };
        box.innerHTML = list.map((r) => {
            const readableReason = formatModerationReasons(r.moderation_reason);
            const reasonPart = readableReason && r.moderation_reason !== 'clean'
                ? ` • ${escapeHtml(readableReason)}`
                : '';
            return `
                <div class="d-flex justify-content-between align-items-center py-2 px-1 border-bottom">
                    <div class="me-2 overflow-hidden">
                        <div class="fw-bold text-dark text-truncate">${escapeHtml(r.title)}</div>
                        <small class="text-muted">${escapeHtml(r.date_label || '')} • ${escapeHtml(r.service_codes || '102')}${reasonPart}</small>
                    </div>
                    <span class="badge ${badgeClass(r.status)} flex-shrink-0">${escapeHtml(r.status)}</span>
                </div>
            `;
        }).join('');
    } catch (err) {
        box.innerHTML = `<div class="text-danger text-center py-2">${escapeHtml(err.message)}</div>`;
    }
}

function openProfileEditor() {
    if (!currentUser || !authToken) {
        alert('Please log in or register first to edit your profile.');
        handleLogoutOrLogin();
        return;
    }

    const alertBox = document.getElementById('profileEditAlert');
    if (alertBox) alertBox.style.display = 'none';

    document.getElementById('editFullNameInput').value = currentUser.full_name || '';
    document.getElementById('editLoginInput').value = currentUser.login || '';
    document.getElementById('editEmailInput').value = currentUser.email || '';
    document.getElementById('editIinInput').value = currentUser.iin || '';
    document.getElementById('editNewPasswordInput').value = '';
    document.getElementById('profileAvatarInput').value = '';

    const previewImg = document.getElementById('editAvatarPreviewImg');
    const previewInitial = document.getElementById('editAvatarInitial');
    const initial = (currentUser.full_name || currentUser.login || 'U').charAt(0).toUpperCase();

    if (currentUser.avatar_url) {
        previewImg.src = currentUser.avatar_url;
        previewImg.style.display = 'block';
        previewInitial.style.display = 'none';
    } else {
        previewImg.style.display = 'none';
        previewInitial.textContent = initial;
        previewInitial.style.display = 'inline';
    }

    const editor = document.getElementById('profileEditView');
    editor.style.display = 'flex';
    setTimeout(() => editor.classList.add('show'), 10);
}

function closeProfileEditor() {
    const editor = document.getElementById('profileEditView');
    editor.classList.remove('show');
    setTimeout(() => { editor.style.display = 'none'; }, 250);
}

function previewProfileAvatar(input) {
    const file = input.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (e) => {
        const previewImg = document.getElementById('editAvatarPreviewImg');
        const previewInitial = document.getElementById('editAvatarInitial');
        if (previewImg && e.target?.result) {
            previewImg.src = e.target.result;
            previewImg.style.display = 'block';
            if (previewInitial) previewInitial.style.display = 'none';
        }
    };
    reader.readAsDataURL(file);
}

async function saveProfileChanges() {
    const fullName = document.getElementById('editFullNameInput').value.trim();
    const loginVal = document.getElementById('editLoginInput').value.trim();
    const emailVal = document.getElementById('editEmailInput').value.trim();
    const iinVal = document.getElementById('editIinInput').value.trim();
    const newPassword = document.getElementById('editNewPasswordInput').value;
    const avatarFile = document.getElementById('profileAvatarInput').files?.[0];
    const alertBox = document.getElementById('profileEditAlert');
    const btn = document.getElementById('saveProfileBtn');

    if (alertBox) alertBox.style.display = 'none';

    const formData = new FormData();
    formData.append('full_name', fullName);
    formData.append('login', loginVal);
    formData.append('email', emailVal);
    formData.append('iin', iinVal);
    if (newPassword) formData.append('new_password', newPassword);
    if (avatarFile) formData.append('avatar', avatarFile);

    if (btn) { btn.disabled = true; btn.textContent = 'SAVING...'; }
    try {
        const res = await apiRequest('/user/profile', {
            method: 'POST',
            body: formData
        });
        currentUser = res.user;
        localStorage.setItem('safecity_user', JSON.stringify(currentUser));
        syncUserUI();

        if (alertBox) {
            alertBox.className = 'alert alert-success py-2 small';
            alertBox.textContent = 'Profile updated successfully!';
            alertBox.style.display = 'block';
        }
        setTimeout(() => closeProfileEditor(), 700);
    } catch (err) {
        if (alertBox) {
            alertBox.className = 'alert alert-danger py-2 small';
            alertBox.textContent = err.message;
            alertBox.style.display = 'block';
        }
    } finally {
        if (btn) { btn.disabled = false; btn.textContent = 'SAVE CHANGES'; }
    }
}

// ==================== SOS Actions ====================

function openSosConfirm() {
    switchTab('sosConfirm');
}

function setSosTarget(target) {
    sosTargetMode = target;
    const btnOther = document.getElementById('sosOtherBtn');
    const btnSelf = document.getElementById('sosSelfBtn');
    if (target === 'other') {
        btnOther.classList.add('active', 'btn-danger');
        btnOther.classList.remove('btn-outline-secondary');
        btnSelf.classList.remove('active', 'btn-danger');
        btnSelf.classList.add('btn-outline-secondary');
    } else {
        btnSelf.classList.add('active', 'btn-danger');
        btnSelf.classList.remove('btn-outline-secondary');
        btnOther.classList.remove('active', 'btn-danger');
        btnOther.classList.add('btn-outline-secondary');
    }
}

async function executeSosCall() {
    const fullName = document.getElementById('sosFullNameInput')?.value.trim() || 'Citizen';
    const locationLabel = document.getElementById('sosLocationInput')?.value.trim() || 'Almaty';

    try {
        const res = await apiRequest('/sos', {
            method: 'POST',
            body: JSON.stringify({
                full_name: fullName,
                target_mode: sosTargetMode,
                location_label: locationLabel,
                lng: currentUserCoords.lng,
                lat: currentUserCoords.lat
            })
        });
        alert(`SOS #${res.sos.id} broadcasted [${sosTargetMode.toUpperCase()}]! Responders notified.`);
        switchTab('map');
    } catch (err) {
        alert(`SOS failed: ${err.message}`);
    }
}

// ==================== Routing, Comparison & Risk Aversion ====================

function toggleRoutingModelInfo() {
    const box = document.getElementById('routingModelInfoBox');
    const chevron = document.getElementById('routingModelInfoChevron');
    if (!box) return;
    const isHidden = box.style.display === 'none';
    box.style.display = isHidden ? 'block' : 'none';
    if (chevron) {
        chevron.className = isHidden ? 'bi bi-chevron-up' : 'bi bi-chevron-down';
    }
}

function setTransport(mode, btn) {
    document.querySelectorAll('.transport-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    currentTransport = mode;
}

function onRouteAlphaChange(val) {
    currentRouteAlpha = parseFloat(val) || 1.0;
    const label = document.getElementById('routeAlphaValueLabel');
    const hint = document.getElementById('routeAlphaPresetHint');
    if (label) label.textContent = currentRouteAlpha.toFixed(1);
    if (hint) {
        if (currentRouteAlpha <= 0.5) hint.textContent = 'Light detour';
        else if (currentRouteAlpha <= 1.0) hint.textContent = 'Balanced';
        else hint.textContent = 'Max safety';
    }
}

function setRouteType(type) {
    currentRouteType = type;
    document.getElementById('cardSafe')?.classList.toggle('selected', type === 'safe');
    document.getElementById('cardFast')?.classList.toggle('selected', type === 'fast');

    const alphaBox = document.getElementById('riskAlphaControlBox');
    if (alphaBox) {
        alphaBox.style.display = type === 'safe' ? 'block' : 'none';
    }
}

function clearRouteFromMap() {
    routeEndMarkers.forEach((m) => m.remove());
    routeEndMarkers = [];
    if (map) {
        const layers = [
            'safecity-bus-legs-bus-layer',
            'safecity-bus-legs-walk-layer',
            'safecity-baseline-route-layer',
            'safecity-route-layer'
        ];
        const sources = [
            'safecity-bus-legs-bus-source',
            'safecity-bus-legs-walk-source',
            'safecity-baseline-route-source',
            'safecity-route-source'
        ];
        layers.forEach((lid) => {
            if (map.getLayer(lid)) map.removeLayer(lid);
        });
        sources.forEach((sid) => {
            if (map.getSource(sid)) map.removeSource(sid);
        });
    }
    const summaryEl = document.getElementById('routeSummaryBox');
    const stepsEl = document.getElementById('busRouteStepsBox');
    const clearBtn = document.getElementById('clearRouteBtn');
    if (summaryEl) summaryEl.style.display = 'none';
    if (stepsEl) {
        stepsEl.style.display = 'none';
        stepsEl.innerHTML = '';
    }
    if (clearBtn) clearBtn.style.display = 'none';
}

function renderBusLegsOnMapAndUI(legs = []) {
    const stepsEl = document.getElementById('busRouteStepsBox');
    if (!Array.isArray(legs) || !legs.length) {
        if (stepsEl) {
            stepsEl.style.display = 'none';
            stepsEl.innerHTML = '';
        }
        return;
    }

    const walkFeatures = [];
    const busFeatures = [];

    legs.forEach((leg, idx) => {
        const coords = leg?.geometry?.coordinates || [];
        if (coords.length >= 2 && leg?.geometry?.type === 'LineString') {
            const feat = {
                type: 'Feature',
                properties: { step: idx + 1, type: leg.type },
                geometry: leg.geometry
            };
            if (leg.type === 'walk') walkFeatures.push(feat);
            else if (leg.type === 'bus') busFeatures.push(feat);
        }
    });

    if (map) {
        if (walkFeatures.length) {
            map.addSource('safecity-bus-legs-walk-source', {
                type: 'geojson',
                data: { type: 'FeatureCollection', features: walkFeatures }
            });
            map.addLayer({
                id: 'safecity-bus-legs-walk-layer',
                type: 'line',
                source: 'safecity-bus-legs-walk-source',
                layout: { 'line-join': 'round', 'line-cap': 'round' },
                paint: {
                    'line-color': '#2563EB',
                    'line-width': 4,
                    'line-dasharray': [2, 2]
                }
            });
        }

        if (busFeatures.length) {
            map.addSource('safecity-bus-legs-bus-source', {
                type: 'geojson',
                data: { type: 'FeatureCollection', features: busFeatures }
            });
            map.addLayer({
                id: 'safecity-bus-legs-bus-layer',
                type: 'line',
                source: 'safecity-bus-legs-bus-source',
                layout: { 'line-join': 'round', 'line-cap': 'round' },
                paint: {
                    'line-color': '#F97316',
                    'line-width': 6
                }
            });
        }
    }

    if (stepsEl) {
        stepsEl.innerHTML = legs.map((leg, i) => {
            const isBus = leg.type === 'bus';
            const badgeText = isBus
                ? (Array.isArray(leg.buses) && leg.buses.length ? `Автобус ${leg.buses.map((b) => `№${b}`).join(', ')}` : 'Автобус')
                : 'Пешком';
            const badgeClass = isBus ? 'bg-warning text-dark' : 'bg-primary';
            return `
                <div class="p-2 mb-1 bg-white border rounded small">
                    <div class="d-flex justify-content-between align-items-center mb-1">
                        <span class="badge ${badgeClass}">${i + 1}. ${escapeHtml(badgeText)}</span>
                        <span class="text-muted">${escapeHtml(leg.distance_m ?? 0)} м · ${escapeHtml(leg.duration_min ?? 1)} мин</span>
                    </div>
                    <div class="text-dark fw-semibold">${escapeHtml(leg.instruction || '')}</div>
                </div>
            `;
        }).join('');
        stepsEl.style.display = 'block';
    }
}

function drawRouteLine(coordinates, routeType, busDetails = null, baselineCoords = null, legs = null) {
    if (!map || !Array.isArray(coordinates) || coordinates.length < 2) return;
    clearRouteFromMap();

    const hasBusLegs = Array.isArray(legs) && legs.length > 0;
    const hasBaseline = routeType === 'safe' && Array.isArray(baselineCoords) && baselineCoords.length >= 2;
    if (hasBaseline) {
        map.addSource('safecity-baseline-route-source', {
            type: 'geojson',
            data: {
                type: 'Feature',
                geometry: { type: 'LineString', coordinates: baselineCoords }
            }
        });
        map.addLayer({
            id: 'safecity-baseline-route-layer',
            type: 'line',
            source: 'safecity-baseline-route-source',
            layout: { 'line-join': 'round', 'line-cap': 'round' },
            paint: {
                'line-color': '#718096',
                'line-width': 4,
                'line-dasharray': [2, 2]
            }
        });
    }

    if (!hasBusLegs) {
        const sourceId = 'safecity-route-source';
        const layerId = 'safecity-route-layer';
        const geojson = {
            type: 'Feature',
            geometry: {
                type: 'LineString',
                coordinates
            }
        };

        map.addSource(sourceId, { type: 'geojson', data: geojson });
        map.addLayer({
            id: layerId,
            type: 'line',
            source: sourceId,
            layout: {
                'line-join': 'round',
                'line-cap': 'round'
            },
            paint: {
                'line-color': routeType === 'safe' ? '#0088cc' : '#1A365D',
                'line-width': 6
            }
        });
    }

    const startPt = coordinates[0];
    const endPt = coordinates[coordinates.length - 1];

    const startMarker = new maplibregl.Marker({ color: '#38A169' }).setLngLat(startPt).addTo(map);
    const endMarker = new maplibregl.Marker({ color: '#3182CE' }).setLngLat(endPt).addTo(map);
    routeEndMarkers.push(startMarker, endMarker);

    if (busDetails?.board_coords && busDetails?.alight_coords) {
        const boardMarker = new maplibregl.Marker({ color: '#D69E2E' }).setLngLat(busDetails.board_coords).addTo(map);
        const alightMarker = new maplibregl.Marker({ color: '#805AD5' }).setLngLat(busDetails.alight_coords).addTo(map);
        routeEndMarkers.push(boardMarker, alightMarker);
    }

    if (hasBusLegs) {
        renderBusLegsOnMapAndUI(legs);
    }

    const bounds = coordinates.reduce(
        (b, coord) => b.extend(coord),
        new maplibregl.LngLatBounds(coordinates[0], coordinates[0])
    );
    if (hasBaseline) {
        baselineCoords.forEach((coord) => bounds.extend(coord));
    }
    map.fitBounds(bounds, { padding: 70, maxZoom: 15 });
}

async function calculateRoute() {
    const fromVal = document.getElementById('routeFromInput')?.value.trim() || '';
    const toVal = document.getElementById('routeToInput')?.value.trim() || '';
    const btn = document.getElementById('buildRouteBtn');
    const summaryEl = document.getElementById('routeSummaryBox');
    const clearBtn = document.getElementById('clearRouteBtn');

    if (!toVal) {
        alert('Please enter a destination (TO) or pick it on the map.');
        return;
    }

    if (btn) {
        btn.disabled = true;
        btn.textContent = 'CALCULATING...';
    }

    try {
        const data = await apiRequest('/route', {
            method: 'POST',
            body: JSON.stringify({
                from: fromVal,
                to: toVal,
                route_type: currentRouteType,
                alpha: currentRouteType === 'safe' ? currentRouteAlpha : 0.0,
                transport: currentTransport,
                origin: currentUserCoords,
                hour: new Date().getHours()
            })
        });

        drawRouteLine(data.coordinates, data.route_type, data.bus_details, data.baseline_coordinates, data.legs);

        const riskBadge = data.risk_score >= 65
            ? `<span class="badge bg-danger">Risk ${escapeHtml(data.risk_score)}/100</span>`
            : `<span class="badge bg-success">Risk ${escapeHtml(data.risk_score)}/100</span>`;

        const busHtml = data.bus_details
            ? `<div class="mt-1 text-dark">
                   <i class="bi bi-bus-front me-1"></i>
                   <strong>${escapeHtml(data.bus_details.board_stop)}</strong>
                   ${data.bus_details.board_routes ? `<span class="badge bg-light text-dark border">${escapeHtml(data.bus_details.board_routes)}</span>` : ''}
                   (${escapeHtml(data.bus_details.walk_to_stop_m)}m walk)
                   → <strong>${escapeHtml(data.bus_details.alight_stop)}</strong>
                   ${data.bus_details.alight_routes ? `<span class="badge bg-light text-dark border">${escapeHtml(data.bus_details.alight_routes)}</span>` : ''}
                   (${escapeHtml(data.bus_details.walk_from_stop_m)}m walk)
                   • <strong>${escapeHtml(data.bus_details.stops_count)}</strong> stops
               </div>`
            : '';

        const hasBaselineOverlay = data.route_type === 'safe' && Array.isArray(data.baseline_coordinates) && data.baseline_coordinates.length >= 2;
        const alphaMetaHtml = data.route_type === 'safe'
            ? `<div class="text-muted mt-1" style="font-size: 12px;">
                   α = <strong>${escapeHtml(Number(data.alpha ?? currentRouteAlpha).toFixed(1))}</strong> •
                   Risk change: <strong>${data.risk_reduction_pct > 0 ? '-' : ''}${escapeHtml(data.risk_reduction_pct ?? 0)}%</strong> •
                   Overhead: <strong>${data.distance_overhead_pct >= 0 ? '+' : ''}${escapeHtml(data.distance_overhead_pct ?? 0)}%</strong>
                   ${data.baseline_duration_min ? ` • Fast: <strong>${escapeHtml(data.baseline_duration_min)} min</strong> (Risk ${escapeHtml(data.baseline_risk_score ?? '--')})` : ''}
                   ${hasBaselineOverlay ? ' • <span style="border-bottom: 2px dashed #718096;">dashed line = fast baseline</span>' : ''}
               </div>`
            : '';

        if (summaryEl) {
            summaryEl.innerHTML = `
                <div class="d-flex justify-content-between align-items-center mb-1">
                    <strong>${escapeHtml(data.from_label)} → ${escapeHtml(data.to_label)}</strong>
                    ${riskBadge}
                </div>
                <div class="text-muted">
                    Distance: <strong>${escapeHtml(data.distance_km)} km</strong> •
                    Time: <strong>${escapeHtml(data.duration_min)} min</strong> •
                    Incidents: <strong>${escapeHtml(data.nearby_incidents)}</strong> •
                    Hotspots: <strong>${escapeHtml(data.hotspot_hits ?? 0)}</strong>
                </div>
                ${alphaMetaHtml}
                ${busHtml}
            `;
            summaryEl.style.display = 'block';
        }
        if (clearBtn) clearBtn.style.display = 'inline-block';
    } catch (err) {
        alert(err.message);
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.textContent = 'BUILD ROUTE';
        }
    }
}

// ==================== Emergency Articles & Presets ====================

async function fetchEmergencyPresets() {
    try {
        const res = await apiRequest('/emergency-presets');
        customArticleGroups = Array.isArray(res.presets) ? res.presets : [];
        if (activeCustomGroupId && !customArticleGroups.some((g) => g.id === activeCustomGroupId)) {
            activeCustomGroupId = null;
        }
    } catch (err) {
        console.error('Failed to load presets from DB:', err);
        customArticleGroups = [];
    }
}

function getCustomArticleGroups() {
    return customArticleGroups;
}

function renderServiceBadges(servicesStr) {
    const colorMap = {
        '101': 'bg-danger',
        '102': 'bg-primary',
        '103': 'bg-warning text-dark',
        '104': 'bg-info text-dark',
        '112': 'bg-dark'
    };
    return String(servicesStr || '')
        .split(/\s+/)
        .filter(Boolean)
        .map((code) => `<span class="badge ${colorMap[code] || 'bg-secondary'}">${escapeHtml(code)}</span>`)
        .join('');
}

async function loadEmergencyArticles() {
    const tbody = document.getElementById('emergencyTableBody');
    if (!tbody) return;

    await fetchEmergencyPresets();
    renderCustomGroupChips();

    try {
        const res = await apiRequest('/emergency-articles');
        allEmergencyArticles = res.articles || [];
        renderFilteredEmergencyTable();
    } catch (err) {
        tbody.innerHTML = `<tr><td colspan="2" class="text-center text-danger py-3">Failed to load articles: ${escapeHtml(err.message)}</td></tr>`;
    }
}

function renderFilteredEmergencyTable() {
    const tbody = document.getElementById('emergencyTableBody');
    if (!tbody) return;

    const q = (document.getElementById('emergencySearch')?.value || '').trim().toLowerCase();
    const groups = getCustomArticleGroups();
    const activeGroup = activeCustomGroupId ? groups.find((g) => g.id === activeCustomGroupId) : null;

    const filtered = allEmergencyArticles.filter((art) => {
        if (activeEmergencyService && !String(art.services || '').includes(activeEmergencyService)) {
            return false;
        }
        if (activeGroup && Array.isArray(activeGroup.articleIds) && !activeGroup.articleIds.includes(art.id)) {
            return false;
        }
        if (q) {
            const hay = `${art.code} ${art.title} ${art.category}`.toLowerCase();
            if (!hay.includes(q)) return false;
        }
        return true;
    });

    if (!filtered.length) {
        tbody.innerHTML = '<tr><td colspan="2" class="text-center text-muted py-3">No matching incidents found.</td></tr>';
        return;
    }

    tbody.innerHTML = filtered.map((art) => `
        <tr style="cursor: pointer;" data-article-id="${Number(art.id)}">
            <td>
                <div class="fw-bold text-dark">${escapeHtml(art.title)}</div>
                <small class="text-muted">${escapeHtml(art.code)} • ${escapeHtml(art.category)}</small>
            </td>
            <td class="emergency-service-col">${renderServiceBadges(art.services)}</td>
        </tr>
    `).join('');
}

function selectEmergencyService(serviceCode, btnEl) {
    activeEmergencyService = serviceCode;
    document.querySelectorAll('.service-filter-btn').forEach((b) => {
        const code = b.getAttribute('data-service');
        b.classList.remove('active', 'btn-dark', 'btn-danger', 'btn-primary', 'btn-warning', 'btn-info', 'btn-secondary');
        if (code === '') b.classList.add('btn-outline-dark');
        else if (code === '101') b.classList.add('btn-outline-danger');
        else if (code === '102') b.classList.add('btn-outline-primary');
        else if (code === '103') b.classList.add('btn-outline-warning');
        else if (code === '104') b.classList.add('btn-outline-info');
        else if (code === '112') b.classList.add('btn-outline-secondary');
    });

    if (btnEl) {
        btnEl.classList.add('active');
        if (serviceCode === '') { btnEl.classList.remove('btn-outline-dark'); btnEl.classList.add('btn-dark'); }
        else if (serviceCode === '101') { btnEl.classList.remove('btn-outline-danger'); btnEl.classList.add('btn-danger'); }
        else if (serviceCode === '102') { btnEl.classList.remove('btn-outline-primary'); btnEl.classList.add('btn-primary'); }
        else if (serviceCode === '103') { btnEl.classList.remove('btn-outline-warning'); btnEl.classList.add('btn-warning'); }
        else if (serviceCode === '104') { btnEl.classList.remove('btn-outline-info'); btnEl.classList.add('btn-info'); }
        else if (serviceCode === '112') { btnEl.classList.remove('btn-outline-secondary'); btnEl.classList.add('btn-secondary'); }
    }

    renderFilteredEmergencyTable();
}

function renderCustomGroupChips() {
    const container = document.getElementById('customGroupsChipsContainer');
    if (!container) return;

    const groups = getCustomArticleGroups();
    if (!groups.length) {
        container.innerHTML = '<span class="small text-muted text-truncate">No presets yet</span>';
        return;
    }

    container.innerHTML = groups.map((g) => {
        const gid = Number(g.id);
        const isActive = activeCustomGroupId === gid;
        const accentColor = /^#[0-9a-fA-F]{6}$/.test(g.color || '') ? g.color : '#1A365D';
        const bgColor = isActive ? accentColor : '#EDF2F7';
        const textColor = isActive ? '#FFFFFF' : '#1A365D';
        const borderStyle = isActive ? `1px solid ${accentColor}` : '1px solid #CBD5E0';
        return `
            <div class="emergency-group-chip flex-shrink-0"
                 style="background: ${bgColor}; color: ${textColor}; border: ${borderStyle};"
                 onclick="toggleCustomGroupFilter(${gid})">
                <span class="me-1" style="width: 8px; height: 8px; border-radius: 50%; background: ${isActive ? '#FFFFFF' : accentColor}; display: inline-block;"></span>
                <span>${escapeHtml(g.name)} (${Number(g.articleIds?.length || 0)})</span>
                <i class="bi bi-x-circle ms-2 opacity-75" title="Delete preset" onclick="event.stopPropagation(); deleteCustomArticleGroup(${gid})"></i>
            </div>
        `;
    }).join('');
}

function toggleCustomGroupFilter(groupId) {
    activeCustomGroupId = (activeCustomGroupId === groupId) ? null : groupId;
    renderCustomGroupChips();
    renderFilteredEmergencyTable();
}

function toggleGroupCreator() {
    const drawer = document.getElementById('groupCreatorDrawer');
    if (!drawer) return;
    if (drawer.style.display === 'block') {
        closeGroupCreator();
    } else {
        selectedCreatorArticleIds.clear();
        document.getElementById('newGroupNameInput').value = '';
        document.getElementById('groupArticleFilterInput').value = '';
        updateSelectedCreatorCount();
        renderGroupCreatorList();
        drawer.style.display = 'block';
    }
}

function closeGroupCreator() {
    const drawer = document.getElementById('groupCreatorDrawer');
    if (drawer) drawer.style.display = 'none';
}

function renderGroupCreatorList() {
    const box = document.getElementById('groupCreatorArticlesList');
    if (!box) return;

    const q = (document.getElementById('groupArticleFilterInput')?.value || '').trim().toLowerCase();
    const list = allEmergencyArticles.filter((art) => {
        if (!q) return true;
        return `${art.code} ${art.title} ${art.category}`.toLowerCase().includes(q);
    });

    if (!list.length) {
        box.innerHTML = '<div class="small text-muted text-center py-2">No incidents found</div>';
        return;
    }

    box.innerHTML = list.map((art) => {
        const aid = Number(art.id);
        const checked = selectedCreatorArticleIds.has(aid) ? 'checked' : '';
        return `
            <label class="d-flex align-items-start justify-content-between py-2 px-1 border-bottom" style="cursor: pointer;">
                <span class="d-flex align-items-start me-2">
                    <input type="checkbox" class="form-check-input me-2 mt-1 flex-shrink-0" ${checked} onchange="toggleCreatorArticle(${aid}, this.checked)">
                    <span>
                        <span class="fw-bold text-dark d-block" style="font-size: 13px; line-height: 1.25;">${escapeHtml(art.title)}</span>
                        <small class="text-muted">${escapeHtml(art.code)} • ${escapeHtml(art.category)}</small>
                    </span>
                </span>
                <span class="badge bg-secondary flex-shrink-0 mt-1">${escapeHtml(art.services)}</span>
            </label>
        `;
    }).join('');
}

function toggleCreatorArticle(articleId, isChecked) {
    if (isChecked) selectedCreatorArticleIds.add(articleId);
    else selectedCreatorArticleIds.delete(articleId);
    updateSelectedCreatorCount();
}

function updateSelectedCreatorCount() {
    const lbl = document.getElementById('groupSelectedCountLabel');
    if (lbl) lbl.textContent = `Selected: ${selectedCreatorArticleIds.size}`;
}

async function saveCustomArticleGroup() {
    const name = (document.getElementById('newGroupNameInput')?.value || '').trim();
    const color = document.getElementById('newGroupColorSelect')?.value || '#1A365D';

    if (!name) {
        alert('Enter a name for the preset.');
        return;
    }
    if (selectedCreatorArticleIds.size === 0) {
        alert('Select at least one incident for the preset.');
        return;
    }

    try {
        const res = await apiRequest('/emergency-presets', {
            method: 'POST',
            body: JSON.stringify({
                name,
                color,
                articleIds: Array.from(selectedCreatorArticleIds)
            })
        });
        const created = res.preset;
        if (created) {
            customArticleGroups.push(created);
            activeCustomGroupId = created.id;
        }
        closeGroupCreator();
        renderCustomGroupChips();
        renderFilteredEmergencyTable();
        if (document.getElementById('presetsListSheet')?.classList.contains('show')) {
            renderPresetsSheet();
        }
    } catch (err) {
        alert(`Failed to save preset: ${err.message}`);
    }
}

async function deleteCustomArticleGroup(groupId) {
    try {
        await apiRequest(`/emergency-presets/${groupId}`, { method: 'DELETE' });
        customArticleGroups = customArticleGroups.filter((g) => g.id !== groupId);
        if (activeCustomGroupId === groupId) {
            activeCustomGroupId = null;
        }
        renderCustomGroupChips();
        renderFilteredEmergencyTable();
        if (document.getElementById('presetsListSheet')?.classList.contains('show')) {
            renderPresetsSheet();
        }
    } catch (err) {
        alert(`Failed to delete preset: ${err.message}`);
    }
}

function openPresetsSheet() {
    closeGroupCreator();
    renderPresetsSheet();
    const sheet = document.getElementById('presetsListSheet');
    if (sheet) {
        sheet.style.display = 'flex';
        setTimeout(() => sheet.classList.add('show'), 10);
    }
}

function closePresetsSheet() {
    const sheet = document.getElementById('presetsListSheet');
    if (!sheet) return;
    sheet.classList.remove('show');
    setTimeout(() => { sheet.style.display = 'none'; }, 250);
}

function applyPresetFromSheet(groupId) {
    activeCustomGroupId = groupId;
    renderCustomGroupChips();
    renderFilteredEmergencyTable();
    closePresetsSheet();
}

function renderPresetsSheet() {
    const body = document.getElementById('presetsSheetBody');
    if (!body) return;

    const groups = getCustomArticleGroups();
    if (!groups.length) {
        body.innerHTML = `
            <div class="text-center text-muted py-5">
                <i class="bi bi-folder2-open fs-1 d-block mb-2"></i>
                <div class="fw-bold">No custom presets yet</div>
                <small>Tap "+ Add list" below to create your first incident list.</small>
            </div>
        `;
        return;
    }

    body.innerHTML = groups.map((g) => {
        const gid = Number(g.id);
        const accentColor = /^#[0-9a-fA-F]{6}$/.test(g.color || '') ? g.color : '#1A365D';
        const isSelected = activeCustomGroupId === gid;
        const matchedArticles = allEmergencyArticles.filter((a) => (g.articleIds || []).includes(a.id));
        const tagsHtml = matchedArticles.length
            ? matchedArticles.map((a) => `<span class="preset-article-tag">${escapeHtml(a.title)}</span>`).join('')
            : '<span class="small text-muted">No incidents</span>';

        return `
            <div class="preset-list-card mb-3" style="border-left-color: ${accentColor};">
                <div class="d-flex justify-content-between align-items-center mb-2">
                    <div class="d-flex align-items-center gap-2">
                        <span style="width: 10px; height: 10px; border-radius: 50%; background: ${accentColor}; display: inline-block;"></span>
                        <span class="fw-bold text-almaty-blue">${escapeHtml(g.name)}</span>
                        <span class="badge bg-light text-dark border">${Number(g.articleIds?.length || 0)}</span>
                    </div>
                    <div class="d-flex align-items-center gap-1">
                        <button type="button" class="btn btn-sm ${isSelected ? 'btn-almaty-primary' : 'btn-outline-primary'} fw-bold py-0 px-2" onclick="applyPresetFromSheet(${gid})">
                            ${isSelected ? 'Active' : 'Filter'}
                        </button>
                        <button type="button" class="btn btn-sm btn-outline-danger py-0 px-2" onclick="deleteCustomArticleGroup(${gid})">
                            <i class="bi bi-trash"></i>
                        </button>
                    </div>
                </div>
                <div>${tagsHtml}</div>
            </div>
        `;
    }).join('');
}

function resetEmergencyFilter() {
    activeEmergencyService = '';
    activeCustomGroupId = null;
    const searchEl = document.getElementById('emergencySearch');
    if (searchEl) searchEl.value = '';
    renderCustomGroupChips();
    const allBtn = document.querySelector('.service-filter-btn[data-service=""]');
    selectEmergencyService('', allBtn);
}

async function dispatchEmergency(articleName, servicesCode) {
    try {
        await apiRequest('/dispatch', {
            method: 'POST',
            body: JSON.stringify({
                article: articleName,
                services: servicesCode,
                lng: currentUserCoords.lng,
                lat: currentUserCoords.lat
            })
        });
    } catch (_) {}

    alert(`Emergency dispatch triggered for "${articleName}" -> Units: [${servicesCode}]`);
    switchTab('map');
}

// ==================== Districts, Quick Camera & Incident Reports ====================

async function openDistrictMini(districtName, presetData = null) {
    currentSelectedDistrict = districtName;
    let dist = presetData;

    try {
        const apiDist = await apiRequest(`/districts/${encodeURIComponent(districtName)}`);
        if (apiDist && apiDist.name) dist = apiDist;
    } catch (_) {}

    const score = dist?.risk_score ?? 50;
    document.getElementById('miniDistrictTitle').textContent = districtName.toUpperCase();
    document.getElementById('miniDistrictScore').textContent = `${score}/100`;
    document.getElementById('miniDistrictBar').style.width = `${score}%`;
    document.getElementById('miniDistrictSummary').textContent = dist?.summary_text || '';
    switchTab('districtMini');
}

function applyDistrictFilters() {
    const q = (document.getElementById('districtSearchInput')?.value || '').trim().toLowerCase();
    const filtered = currentDistrictIncidents.filter((inc) => {
        const matchesService = !activeDistrictServiceFilter ||
            String(inc.service_codes || '').includes(activeDistrictServiceFilter);
        const matchesQuery = !q ||
            String(inc.title || '').toLowerCase().includes(q) ||
            String(inc.description || '').toLowerCase().includes(q);
        return matchesService && matchesQuery;
    });
    renderDistrictIncidents(filtered);
}

async function openFullDistrictStats(districtName = null) {
    if (districtName) currentSelectedDistrict = districtName;
    activeDistrictServiceFilter = '';

    const titleEl = document.getElementById('districtTitle');
    if (titleEl) titleEl.textContent = `DISTRICT: ${currentSelectedDistrict.toUpperCase()}`;

    try {
        const [distData, incData] = await Promise.all([
            apiRequest(`/districts/${encodeURIComponent(currentSelectedDistrict)}`),
            apiRequest(`/incidents?district=${encodeURIComponent(currentSelectedDistrict)}`)
        ]);

        const riskScore = Number(distData?.risk_score ?? 50);
        const riskBadgeEl = document.getElementById('districtRiskScoreBadge');
        const riskBarEl = document.getElementById('districtRiskBar');
        const summaryEl = document.getElementById('districtSummaryLabel');
        const crimeEl = document.getElementById('districtCrimeIndexLabel');
        const countEl = document.getElementById('districtIncidentsCountLabel');

        if (riskBadgeEl) riskBadgeEl.textContent = `${riskScore}/100`;
        if (riskBarEl) {
            riskBarEl.style.width = `${Math.max(0, Math.min(100, riskScore))}%`;
            riskBarEl.className = `progress-bar ${riskScore >= 70 ? 'bg-danger' : (riskScore >= 55 ? 'bg-warning' : 'bg-success')}`;
        }
        if (summaryEl) summaryEl.textContent = distData?.summary_text || '';
        if (crimeEl) {
            crimeEl.textContent = distData?.crime_index !== undefined ? String(distData.crime_index) : '--';
        }

        currentDistrictIncidents = Array.isArray(incData?.incidents) ? incData.incidents : [];
        if (countEl) countEl.textContent = String(currentDistrictIncidents.length);

        const metricsContainer = document.getElementById('districtMetricsContainer');
        if (metricsContainer) {
            if (Array.isArray(distData?.metrics) && distData.metrics.length > 0) {
                metricsContainer.innerHTML = distData.metrics
                    .map((m) => `<div class="small text-dark mb-1">• ${escapeHtml(m)}</div>`)
                    .join('');
            } else {
                metricsContainer.innerHTML = '<div class="small text-muted">No extra metrics available.</div>';
            }
        }

        const topPreviewEl = document.getElementById('districtTopIncidentsPreview');
        if (topPreviewEl) {
            const topList = currentDistrictIncidents.slice(0, 3);
            topPreviewEl.innerHTML = topList.length
                ? topList.map((inc) => `
                    <button type="button" class="list-group-item list-group-item-action d-flex justify-content-between align-items-center px-2 py-1 text-start" onclick="openReportDetail(${Number(inc.id)})">
                        <span class="text-truncate me-2">${escapeHtml(inc.title)}</span>
                        <span class="badge bg-secondary">${escapeHtml(inc.service_codes || '102')}</span>
                    </button>
                `).join('')
                : '<div class="text-muted small">No incidents yet.</div>';
        }

        const searchEl = document.getElementById('districtSearchInput');
        if (searchEl) searchEl.value = '';
        renderDistrictIncidents(currentDistrictIncidents);
    } catch (err) {
        console.error(err);
    }

    setDistrictMode('stats');
    switchTab('districtStats');
}

function renderDistrictIncidents(list) {
    const container = document.getElementById('districtIncidentsList');
    if (!container) return;
    if (!list.length) {
        container.innerHTML = '<div class="text-muted small py-2 text-center">No matching incidents in this district.</div>';
        return;
    }
    container.innerHTML = list.map((inc) => `
        <button type="button" class="list-group-item list-group-item-action d-flex justify-content-between align-items-center py-2 text-start" onclick="openReportDetail(${Number(inc.id)})">
            <div class="me-2 overflow-hidden">
                <div class="fw-bold text-dark text-truncate">${escapeHtml(inc.title)}</div>
                <small class="text-muted">${escapeHtml(inc.date_label || '')}</small>
            </div>
            <span class="badge bg-primary rounded-pill flex-shrink-0">${escapeHtml(inc.service_codes || '102')}</span>
        </button>
    `).join('');
}

function filterDistrictIncidents() {
    applyDistrictFilters();
}

function filterDistrictByService(code) {
    activeDistrictServiceFilter = code || '';
    applyDistrictFilters();
}

function setDistrictMode(mode) {
    const btnStats = document.getElementById('btnModeStats');
    const btnList = document.getElementById('btnModeList');
    const contentStats = document.getElementById('modeStatsContent');
    const contentList = document.getElementById('modeListContent');

    if (mode === 'stats') {
        btnStats.classList.add('active', 'btn-primary');
        btnStats.classList.remove('btn-outline-primary');
        btnList.classList.remove('active', 'btn-primary');
        btnList.classList.add('btn-outline-primary');
        contentStats.style.display = 'block';
        contentList.style.display = 'none';
    } else {
        btnList.classList.add('active', 'btn-primary');
        btnList.classList.remove('btn-outline-primary');
        btnStats.classList.remove('active', 'btn-primary');
        btnStats.classList.add('btn-outline-primary');
        contentList.style.display = 'block';
        contentStats.style.display = 'none';
    }
}

function openReportsHub() {
    switchTab('rep');
}

function triggerQuickCamera() {
    const camInput = document.getElementById('quickCameraInput');
    if (camInput) {
        camInput.value = '';
        camInput.click();
    }
}

function handleQuickCameraCapture(input) {
    const file = input.files?.[0];
    if (!file) return;

    const formFileInput = document.getElementById('reportMediaInput');
    if (formFileInput) {
        const dt = new DataTransfer();
        dt.items.add(file);
        formFileInput.files = dt.files;
        previewReportMedia(formFileInput);
    }

    openReportForm();
}

function toggleHubDistrictStats() {
    const drawer = document.getElementById('hubDistrictStatsDrawer');
    const chevron = document.getElementById('toggleDistrictStatsChevron');
    if (!drawer) return;

    const isHidden = drawer.style.display === 'none';
    drawer.style.display = isHidden ? 'block' : 'none';
    if (chevron) {
        chevron.className = isHidden ? 'bi bi-chevron-up' : 'bi bi-chevron-down';
    }
    if (isHidden) {
        drawer.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
}

function openReportForm() {
    updateReportCoordsInput();
    switchTab('reportForm');
}

function previewReportMedia(input) {
    const file = input.files?.[0];
    const box = document.getElementById('reportMediaPreviewBox');
    const img = document.getElementById('reportPreviewImg');
    const nameEl = document.getElementById('reportPreviewFileName');

    if (!file) {
        if (box) box.style.display = 'none';
        return;
    }

    if (box) box.style.display = 'block';
    if (nameEl) nameEl.textContent = file.name;

    if (file.type.startsWith('image/')) {
        const reader = new FileReader();
        reader.onload = (e) => {
            if (img && e.target?.result) {
                img.src = e.target.result;
                img.style.display = 'inline-block';
            }
        };
        reader.readAsDataURL(file);
    } else if (img) {
        img.style.display = 'none';
    }
}

async function openReportDetail(incidentId, presetInc = null) {
    currentIncidentId = incidentId;
    let inc = presetInc;

    try {
        const fetched = await apiRequest(`/incidents/${incidentId}`);
        if (fetched && fetched.id) inc = fetched;
    } catch (_) {}

    if (!inc) return;

    const author = inc.author_name || 'Citizen';
    const authorAvatarImg = document.getElementById('reportAuthorAvatarImg');
    const authorAvatarInitial = document.getElementById('reportAuthorAvatar');

    if (inc.author_avatar) {
        authorAvatarImg.src = inc.author_avatar;
        authorAvatarImg.style.display = 'block';
        authorAvatarInitial.style.display = 'none';
    } else {
        authorAvatarImg.style.display = 'none';
        authorAvatarInitial.textContent = author.charAt(0).toUpperCase();
        authorAvatarInitial.style.display = 'inline';
    }

    document.getElementById('reportDetailTitle').textContent = inc.title || 'INCIDENT REPORT';
    document.getElementById('reportAuthorName').textContent = author;
    document.getElementById('reportAuthorCount').textContent = `REPORTS: ${inc.author_reports_count ?? 1}`;
    document.getElementById('reportDetailServiceBadge').textContent = inc.service_codes || '102';
    document.getElementById('reportDetailText').value = inc.description || inc.title || '';
    document.getElementById('reportDetailDate').textContent = `DATE ${inc.date_label || ''}`;
    document.getElementById('reportDetailViews').textContent = `Views: ${inc.views_count ?? 0}`;
    document.getElementById('reportUpvotesLabel').textContent = inc.upvotes_count ?? 0;
    document.getElementById('reportDownvotesLabel').textContent = inc.downvotes_count ?? 0;

    const imgEl = document.getElementById('reportDetailImg');
    const videoEl = document.getElementById('reportDetailVideo');
    const mediaUrl = inc.media_url || '';

    if (mediaUrl.match(/\.(mp4|mov|webm)(\?.*)?$/i)) {
        imgEl.style.display = 'none';
        videoEl.src = mediaUrl;
        videoEl.style.display = 'inline-block';
    } else if (mediaUrl) {
        videoEl.style.display = 'none';
        imgEl.src = mediaUrl;
        imgEl.style.display = 'inline-block';
    } else {
        imgEl.style.display = 'none';
        videoEl.style.display = 'none';
    }

    switchTab('reportDetail');
}

async function voteReport(type) {
    try {
        const res = await apiRequest(`/incidents/${currentIncidentId}/vote`, {
            method: 'POST',
            body: JSON.stringify({ vote: type })
        });
        document.getElementById('reportUpvotesLabel').textContent = res.upvotes;
        document.getElementById('reportDownvotesLabel').textContent = res.downvotes;
    } catch (err) {
        alert(err.message);
    }
}

async function submitReport() {
    const title = document.getElementById('reportTitleInput')?.value.trim() || '';
    const description = document.getElementById('reportDescriptionInput')?.value.trim() || '';
    const serviceCodes = document.getElementById('reportServiceSelect')?.value || '102';
    const district = document.getElementById('reportDistrictSelect')?.value || '';
    const fileInput = document.getElementById('reportMediaInput');
    const file = fileInput?.files?.[0];
    const btn = document.getElementById('submitReportBtn');

    if (!title && !description) {
        alert('Please enter a title or description for the incident.');
        return;
    }

    const formData = new FormData();
    formData.append('title', title || description.slice(0, 80));
    formData.append('description', description || title);
    formData.append('district', district);
    formData.append('service_codes', serviceCodes);
    formData.append('lng', String(reportCoords.lng));
    formData.append('lat', String(reportCoords.lat));
    if (file) {
        formData.append('media', file);
    }

    if (btn) {
        btn.disabled = true;
        btn.textContent = 'UPLOADING...';
    }

    try {
        const res = await apiRequest('/reports', {
            method: 'POST',
            body: formData
        });

        if (pickPreviewMarker) {
            pickPreviewMarker.remove();
            pickPreviewMarker = null;
        }

        document.getElementById('reportTitleInput').value = '';
        document.getElementById('reportDescriptionInput').value = '';
        if (fileInput) fileInput.value = '';
        const previewBox = document.getElementById('reportMediaPreviewBox');
        if (previewBox) previewBox.style.display = 'none';

        if (currentUser && res.incident?.status !== 'pending_review') {
            currentUser.reports_count = (currentUser.reports_count || 0) + 1;
            localStorage.setItem('safecity_user', JSON.stringify(currentUser));
            syncUserUI();
        }

        if (res.incident?.status === 'pending_review') {
            alert('Report submitted for moderation review.');
        }

        await loadMapData();

        if (res.incident) {
            map.flyTo({ center: [res.incident.lng, res.incident.lat], zoom: 15 });
        }
        switchTab('map');
    } catch (err) {
        alert(`Failed to publish report: ${err.message}`);
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.textContent = 'PUBLISH REPORT';
        }
    }
}
