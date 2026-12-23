'use strict';

const forecastHours = ['04:00', '05:00', '06:00', '07:00', '08:00'];
const koreaParts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});

function koreaTimeParts(date) {
    return Object.fromEntries(koreaParts.formatToParts(date).map(x => [x.type, x.value]));
}

function forecastContext(now) {
    const k = koreaTimeParts(now);
    const today = new Date(Date.UTC(+k.year, +k.month - 1, +k.day));
    const tomorrow = +k.hour >= 7;
    const target = new Date(today.getTime() + (tomorrow ? 86400000 : 0));
    return { today, target, tomorrow, key: target.toISOString().slice(0, 10) };
}

function forecastForDate(payload, dateKey) {
    if (!dateKey) return null;
    const key = dateKey.replace(/-/g, '');
    const snapshot = payload?.forecasts?.[key];
    if (snapshot?.target_date === key) return snapshot;
    // Supports the single-date files already deployed before the first new run.
    return payload?.target_date === key ? payload : null;
}

function validateForecast(data, dateKey) {
    if (data?.target_date !== dateKey.replace(/-/g, '')) return 'pending';
    if (!Array.isArray(data.rows) || data.rows.length !== forecastHours.length ||
        !data.rows.every((row, i) => row && row.time === forecastHours[i] &&
            Number.isFinite(row.temp) && row.temp >= -60 && row.temp <= 60 && Number.isFinite(row.wind) && row.wind >= 0 &&
            Number.isInteger(row.pop) && row.pop >= 0 && row.pop <= 100 &&
            Number.isInteger(row.pty) && row.pty >= 0 && row.pty <= 7 &&
            ['Clear', 'Cloudy', 'Overcast'].includes(row.sky)) ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}\+09:00$/.test(data.issued_at || '')) return 'invalid';
    return 'ready';
}

const RUN_START_MINUTES = 5 * 60 + 30;
const RUN_END_MINUTES = 7 * 60;

function runningAdvice(rows, context) {
    const clock = row => {
        const [hour, minute] = row.time.split(':').map(Number);
        return hour * 60 + minute;
    };
    const active = rows.filter(row => clock(row) >= RUN_START_MINUTES && clock(row) <= RUN_END_MINUTES);
    if (!active.length) return { base: [], extra: [], alerts: [], indoor: false };
    const earlier = rows.filter(row => clock(row) < RUN_START_MINUTES);
    const low = Math.min(...active.map(row => row.temp));
    const high = Math.max(...active.map(row => row.temp));
    const wind = Math.max(...active.map(row => row.wind));
    const odds = active.map(row => row.pop);
    const wet = row => [1, 2, 3, 4, 5, 6, 7].includes(row.pty);
    const wintry = row => [2, 3, 6, 7].includes(row.pty);
    const rain = active.some(row => [1, 4, 5].includes(row.pty));
    const frozenPrecip = active.some(wintry);
    const precip = rain || frozenPrecip;
    const maybePrecip = !precip && Math.max(...odds) >= 30;
    const earlierWet = earlier.some(wet);
    const possibleIce = (precip || earlierWet) && [...earlier, ...active].some(row => row.temp <= 1);
    const humidHeat = active.some(row => row.temp >= 27 && Number.isFinite(row.humidity) && row.humidity >= 75);
    const heat = high >= 30 || humidHeat;
    const coldWet = active.some(row => wet(row) && row.temp < 10);
    const indoor = low <= -20 || high >= 35 || wind >= 10 ||
        active.some(row => wet(row) && row.temp < 10 && row.wind >= 5);
    const alerts = [];
    const base = [];
    const extra = [];
    const add = (list, name, asset = name) => list.push({ name, asset });
    const oddsText = Math.min(...odds) === Math.max(...odds) ? Math.max(...odds) + '%' :
        Math.min(...odds) + '~' + Math.max(...odds) + '%';

    if (indoor) {
        if (low <= -20) alerts.push('매우 추운 예보입니다. 실내 운동을 우선하세요.');
        if (high >= 35) alerts.push('폭염이 예상됩니다. 실내 운동을 우선하세요.');
        if (wind >= 10 || active.some(row => wet(row) && row.temp < 10 && row.wind >= 5)) {
            alerts.push('강풍 또는 차가운 비바람이 예상됩니다. 실내 운동을 우선하세요.');
        }
    }
    if (possibleIce || frozenPrecip) {
        alerts.push('젖거나 얼어 있는 구간이 있을 수 있어요. 트랙 상태를 먼저 확인하고, 미끄러우면 실내로 바꾸세요.');
    } else if (earlierWet && !precip) {
        alerts.push('훈련 전 강수 예보가 있어요. 트랙이 아직 젖었는지 확인하세요.');
    }
    if (heat && !indoor) alerts.push('덥거나 습한 조건입니다. 물을 준비하고 강도를 낮추세요.');
    if (frozenPrecip) alerts.push(rain ? '비와 눈·진눈깨비가 예보돼요.' : '눈·진눈깨비가 예보돼요.');
    else if (rain) alerts.push(coldWet ? '찬비 예보가 있어요. 젖은 채 오래 뛰지 말고, 비가 거세지면 실내로 바꾸세요.' : '비 예보가 있어요.');
    else if (maybePrecip && !indoor) alerts.push('강수확률 ' + oddsText + ' · 비·눈 표시는 없어 방수 재킷은 선택이에요.');
    if (!indoor && wind >= 5) alerts.push('훈련 시간에 바람이 강해질 수 있어요.');
    if (indoor) return { base: [], extra: [], alerts, indoor };

    if (low <= 0) {
        add(base, '보온 긴팔 베이스 레이어', '얇은 기모 안감의 베이스 레이어');
        add(base, '기모 러닝 타이츠', '기모 타이츠');
    } else if (low <= 7) {
        add(base, '얇은 긴팔');
        add(base, '얇은 러닝 타이츠', '얇은 풀렝스 타이츠');
    } else {
        if (low <= 12) add(base, '얇은 긴팔');
        else add(base, '통기성 러닝 반팔', '테크니컬 반팔 셔츠');
        add(base, '러닝 쇼츠', '5인치 러닝 쇼츠');
    }
    if (low <= 7) {
        if (precip) add(base, low <= 0 ? '보온·방수 장갑' : '방수 러닝 장갑', '완전 방수 소재의 장갑');
        else if (low <= -5 || wind >= 5) add(base, '방풍 장갑');
        else add(base, '얇은 라이너 장갑');
    }
    if (low <= 3) add(base, '밀착형 얇은 러닝 귀마개', 'ear-warmer-band');

    if (precip) add(extra, wind >= 5 ? '경량 방풍·방수 재킷' : '경량 방수 재킷', '고어텍스 방수/투습 재킷');
    else if (maybePrecip) add(extra, '접이식 방풍·방수 재킷', '고어텍스 방수/투습 재킷');
    else if (wind >= 5 || low <= 0) add(extra, '경량 바람막이', '발수 코팅(DWR) 초경량 바람막이');

    if (precip || earlierWet) add(extra, '접지 좋은 러닝화', '트레일 러닝화');
    else if (heat) add(extra, '통기성 러닝 캡', '벤틸레이션 러닝 캡');
    else if (low <= -10) add(extra, '넥워머', '넥 워머');
    else if (!maybePrecip && context.sunrise !== null && active.some(row =>
        clock(row) >= context.sunrise && row.sky === 'Clear' && !wet(row))) {
        add(extra, '스포츠 선글라스', '고글형 스포츠 선글라스');
    }
    return { base, extra, alerts, indoor };
}



function gearPhoto(asset) {
    if (asset === 'ear-warmer-band') return 'assets/ear-warmer.webp';
    return 'assets/gear/photo/' + encodeURIComponent(asset.replaceAll('/', '／') + '.webp');
}

function kmaLabel(row) {
    const precipitation = ['', '비', '진눈깨비', '눈', '소나기', '빗방울', '진눈깨비', '눈날림'];
    return precipitation[row.pty] || {Clear: '맑음', Cloudy: '구름 많음', Overcast: '흐림'}[row.sky];
}

function skyIcon(label, hour, sunrise) {
    const dark = sunrise != null && Number(hour.slice(0, 2)) * 60 < sunrise;
    if (/눈|snow/i.test(label)) return 'snow';
    if (/안개|fog/i.test(label)) return 'fog';
    if (/비|소나기|강수|rain|shower/i.test(label)) return 'rain';
    if (/흐림|overcast/i.test(label)) return 'cloud';
    if (/구름|cloud/i.test(label)) return dark ? 'nightcloud' : 'part';
    if (/맑|clear|sunny/i.test(label)) return dark ? 'night' : 'day';
    return 'unknown';
}

// Only use comparison rows matching both the forecast date and requested hour.
function providersFor(data, key) {
    if (data?.target_date !== key.replaceAll('-', '') || !Array.isArray(data.services)) return [];
    const prefix = key.slice(5).replace('-', '/') + ' ';
    return data.services.filter(s => s && s.provider_code !== 'KMA' && Array.isArray(s.rows))
        .map(s => ({
            name: String(s.provider || s.provider_code || '기타'),
            updated: /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(s.updated_at) ? s.updated_at.slice(5).replace('-', '/') : '',
            rows: forecastHours.map(hour => s.rows.find(r => r?.time === prefix + hour))
        })).filter(s => s.rows.some(Boolean));
}

function compareNote(services, rows) {
    for (const [match, label] of [[/눈/, '눈'], [/비|소나기/, '비'], [/안개|fog/i, '안개']]) {
        for (const service of services) {
            const hours = service.rows.flatMap((r, i) => r && match.test(r.weather) &&
                (!rows || !match.test(kmaLabel(rows[i]))) ? [forecastHours[i].slice(0, 2)] : []);
            if (hours.length) {
                const range = hours.length > 1 && hours.at(-1) - hours[0] === hours.length - 1
                    ? hours[0] + '~' + hours.at(-1) : hours.join('·');
                return service.name + ' · ' + range + '시 ' + label + ' 예상';
            }
        }
    }
    return services.length ? '다른 날씨 서비스 ' + services.length + '곳' : '비교 예보 확인';
}

// Site-specific guidance, not an official index. Evaluate only the selected hour.
// Do not imply favorable conditions when either source is missing.
function suitability(rows, index, airGrade, providers) {
    const row = rows?.[index];
    const missing = !row ? '기상청 예보 미확인' : !airGrade ? '대기질 미확인' : '';
    const indoor = [];
    const caution = [];
    const moderate = [];
    if (airGrade?.level >= 2) {
        for (const [key, name] of [['pm10', '미세먼지'], ['pm25', '초미세먼지']]) {
            if (airGrade[key].includes('나쁨')) indoor.push(name + ' ' + airGrade[key]);
        }
    }
    if (row) {
        const {temp, humidity, wind, pty, pop} = row;
        if (temp <= -20 || temp >= 35) indoor.push(temp + '° 예보');
        else if (temp <= -5 || temp >= 30) caution.push(temp <= -5 ? '강추위' : '무더위');
        else if (temp >= 27 && humidity >= 75) caution.push('덥고 습함');
        else if (temp < 5 || temp >= 25) moderate.push(temp < 5 ? '쌀쌀한 기온' : '높은 기온');
        if (wind >= 10) indoor.push('강풍');
        else if (pty && temp < 10 && wind >= 5) indoor.push('차가운 비바람');
        else if (wind >= 5) caution.push('강한 바람');
        if (pty) caution.push(kmaLabel(row) + ' 예보');
        else if (pop >= 60) caution.push('강수확률 ' + pop + '%');
        else if (pop >= 30) moderate.push('강수확률 ' + pop + '%');
        if (temp <= 1 && rows.slice(0, index + 1).some(r => r.pty)) caution.push('노면 결빙 가능성');
        if (providers.some(s => /안개|fog/i.test(s.rows[index]?.weather))) caution.push('비교 예보에 안개');
        if (!Number.isFinite(humidity)) moderate.push('습도 미확인');
    }
    if (indoor.length) return ['실내 권장', [...indoor, missing].filter(Boolean).join(' · ')];
    if (caution.length) return ['주의', [...caution, missing].filter(Boolean).join(' · ')];
    if (missing) return ['판단 보류', missing];
    if (moderate.length) return ['보통', moderate.join(' · ')];
    return ['좋음', '강수확률 30% 미만 · 약한 바람'];
}
