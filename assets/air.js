// Hourly CAMS Global model estimates for KAIST's east track, via Open-Meteo.
// https://open-meteo.com/en/docs/air-quality-api
(() => {
    'use strict';

    const hours = ['04:00', '05:00', '06:00', '07:00', '08:00'];
    const labels = ['좋음', '보통', '나쁨', '매우 나쁨'];
    const cacheKey = 'kaist:air:v1';
    const ttl = 30 * 60 * 1000;
    const pending = new Map();

    const valid = value => Number.isFinite(value) && value >= 0;

    // AirKorea's daily concentration bands, used here only as an hourly reference.
    // https://www.airkorea.or.kr/web/dustForecast?pMENU_NO=193
    function grade(pm10, pm25) {
        if (!valid(pm10) || !valid(pm25)) return null;
        const coarse = [30, 80, 150, Infinity].findIndex(max => Math.round(pm10) <= max);
        const fine = [15, 35, 75, Infinity].findIndex(max => Math.round(pm25) <= max);
        return { pm10: labels[coarse], pm25: labels[fine], level: Math.max(coarse, fine) };
    }

    function cached(dateKey) {
        try {
            const data = JSON.parse(sessionStorage.getItem(cacheKey));
            const age = Date.now() - data?.fetchedAt;
            if (data?.dateKey === dateKey && age >= 0 && age < ttl &&
                Array.isArray(data.rows) && data.rows.length === hours.length &&
                hours.every((hour, i) => data.rows[i]?.time === hour &&
                    valid(data.rows[i].pm10) && valid(data.rows[i].pm25))) return data;
        } catch { /* Storage may be blocked or the saved JSON invalid. */ }
        return null;
    }

    async function forecast(dateKey) {
        const query = new URLSearchParams({
            latitude: '36.3696', longitude: '127.3685', hourly: 'pm10,pm2_5',
            timezone: 'Asia/Seoul', domains: 'cams_global', start_date: dateKey, end_date: dateKey
        });
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8000);
        try {
            const response = await fetch('https://air-quality-api.open-meteo.com/v1/air-quality?' + query, {
                signal: controller.signal, credentials: 'omit'
            });
            if (!response.ok) return null;
            const { hourly, hourly_units: units, utc_offset_seconds: offset } = await response.json();
            if (offset !== 32400 || !Array.isArray(hourly?.time) ||
                !['pm10', 'pm2_5'].every(field => Array.isArray(hourly[field]) &&
                    hourly[field].length === hourly.time.length && /^[μµ]g\/m³$/.test(units?.[field]))) return null;

            const rows = [];
            for (const time of hours) {
                const index = hourly.time.indexOf(dateKey + 'T' + time);
                const pm10 = hourly.pm10[index], pm25 = hourly.pm2_5[index];
                if (index < 0 || !valid(pm10) || !valid(pm25)) return null;
                rows.push({ time, pm10: Math.round(pm10), pm25: Math.round(pm25) });
            }
            const data = { dateKey, rows, source: 'CAMS Global / Open-Meteo', fetchedAt: Date.now() };
            try { sessionStorage.setItem(cacheKey, JSON.stringify(data)); } catch { /* Optional cache. */ }
            return data;
        } catch {
            // Let the page show "unavailable" and try again on its next regular refresh.
            return null;
        } finally {
            clearTimeout(timer);
        }
    }

    async function load(dateKey) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return null;
        const hit = cached(dateKey);
        if (hit) return hit;
        if (!pending.has(dateKey)) {
            pending.set(dateKey, forecast(dateKey).finally(() => pending.delete(dateKey)));
        }
        return pending.get(dateKey);
    }

    window.RunAir = { load, grade };
})();
