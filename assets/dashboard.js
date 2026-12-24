'use strict';
(() => {
    const $ = id => document.getElementById(id);
    const text = (id, value) => {
        if ($(id).textContent !== value) $(id).textContent = value;
    };
    function element(tag, className, content) {
        const node = document.createElement(tag);
        node.className = className;
        if (content != null) node.textContent = content;
        return node;
    }

    function icon(name) {
        const ns = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(ns, 'svg');
        const use = document.createElementNS(ns, 'use');
        use.setAttribute('href', '#icon-' + name);
        svg.setAttribute('class', 'icon i-' + name);
        svg.setAttribute('aria-hidden', 'true');
        svg.append(use);
        return svg;
    }

    const theme = $('theme-toggle');
    function setTheme(dark) {
        document.documentElement.dataset.theme = dark ? 'dark' : 'light';
        theme.setAttribute('aria-pressed', String(dark));
        theme.title = dark ? '라이트 모드로 전환' : '다크 모드로 전환';
    }
    setTheme(document.documentElement.dataset.theme === 'dark');
    theme.onclick = () => {
        setTheme(document.documentElement.dataset.theme !== 'dark');
        try { localStorage.setItem('theme', document.documentElement.dataset.theme); } catch {}
    };

    const views = document.querySelectorAll('[data-view]');
    function showView(view) {
        for (const button of views) {
            const active = button.dataset.view === view;
            button.setAttribute('aria-pressed', String(active));
            $(button.getAttribute('aria-controls')).hidden = !active;
        }
        document.title = '카이스트 트랙 | ' + (view === 'schedule' ? '여명 주간 훈련' : $('date-text').textContent);
    }
    for (const button of views) button.onclick = () => {
        showView(button.dataset.view);
        if (button.offsetWidth === 0) document.querySelector('[data-view][aria-pressed="false"]').focus();
    };
    $('forecast-training').onclick = () => {
        showView('schedule');
        document.querySelector('#schedule-panel h2').focus({preventScroll: true});
        window.scrollTo(0, 0);
    };
    for (const button of document.querySelectorAll('.disclosure')) {
        const panel = $(button.getAttribute('aria-controls'));
        button.onclick = () => {
            panel.hidden = !panel.hidden;
            button.setAttribute('aria-expanded', String(!panel.hidden));
        };
    }

    let dateKey, dayLabel, lastCheck = 0, revision = 0;
    let selected = 2, weather = null, providers = [], air, sunrise = null;
    const hero = document.querySelector('.hero');
    const timeline = $('timeline');
    function renderConditions() {
        const sample = air?.rows[selected];
        const grade = sample && window.RunAir.grade(sample.pm10, sample.pm25);
        const [rating, reason] = suitability(weather, selected, grade, providers);
        const loading = air === undefined;
        text('condition-hour', forecastHours[selected].slice(0, 2) + '시');
        text('fit-grade', loading && rating === '판단 보류' ? '확인 중' : rating);
        $('fit-grade').dataset.grade = rating;
        text('fit-reason', loading && reason === '대기질 미확인' ? '대기질 예보 확인 중' : reason);
        for (const field of ['pm10', 'pm25']) {
            $(field).dataset.grade = grade?.[field] || '';
            text(field, grade ? sample[field] + ' ' + grade[field] : loading ? '…' : '미확인');
        }
        text('air-status', loading ? '대기질 예보 확인 중' : !sample ?
            '선택한 날짜의 대기질 예보를 받지 못했습니다. 잠시 후 다시 확인합니다.' :
            dateKey.replaceAll('-', '.') + ' ' + sample.time + ' (한국시간) 예측값 · 미세먼지 ' +
            sample.pm10 + ' ㎍/㎥ · 초미세먼지 ' + sample.pm25 + ' ㎍/㎥');
    }

    function selectHour(index) {
        selected = index;
        renderConditions();
        if (!weather) return;
        const row = weather[index];
        const stamp = iso => iso.slice(5, 10).replace('-', '/') + ' ' + iso.slice(11, 16);
        const issued = row.issued_at;
        const pop = row.pop_issued_at || issued;
        const ultra = row.source === 'ultra';
        text('issue', row.time.slice(0, 2) + '시 기준 · 기상청 ' +
            (ultra ? '초단기 ' : '단기 ') + stamp(issued) +
            ' 발표' + (ultra ? ' · 강수확률은 단기 ' + stamp(pop) + ' 발표분' : ''));
        const age = Math.floor((Date.now() - Date.parse(issued)) / 3600000);
        const popAge = Math.floor((Date.now() - Date.parse(pop)) / 3600000);
        text('forecast-status', age >= 6 ? '예보 갱신 지연 · ' + age + '시간 전 발표 자료입니다.' :
            popAge >= 6 ? '강수확률 갱신 지연 · ' + popAge + '시간 전 발표 자료입니다.' : '');
        for (const [i, button] of Array.from(timeline.children).entries()) {
            button.setAttribute('aria-pressed', String(i === index));
        }
        text('hero-hour', row.time);
        text('hero-weather', kmaLabel(row));
        text('hero-temp', row.temp + '°');
        text('hero-pop', row.pop + '%');
        text('hero-wind', row.wind + ' m/s');
        text('hero-humidity', Number.isFinite(row.humidity) ? row.humidity + '%' : '—');
        const sky = skyIcon(kmaLabel(row), row.time, sunrise);
        const fog = providers.some(p => /안개|fog/i.test(p.rows[index]?.weather));
        hero.dataset.weather = row.pty ? sky : fog ? 'fog' : row.wind >= 5 ? 'wind' :
            row.humidity >= 90 ? 'humidity' : sky.includes('cloud') ? 'cloud' : 'clear';
    }

    function renderSunriseMarker() {
        const track = $('sunrise-track');
        const minutes = hour => Number(hour.slice(0, 2)) * 60 + Number(hour.slice(3));
        const start = minutes(forecastHours[0]);
        const end = minutes(forecastHours[forecastHours.length - 1]);
        track.hidden = sunrise == null || sunrise < start || sunrise > end;
        if (track.hidden) return;

        // Each timestamp is at the centre of a column, including the two end times.
        const column = (sunrise - start) / (end - start) * (forecastHours.length - 1);
        const step = 100 / forecastHours.length;
        track.style.setProperty('--rise-x', (column + 0.5) * step + '%');
        track.style.setProperty('--clearance', Math.abs(column - Math.round(column)) * step + '%');
    }

    function renderTimeline() {
        const focused = [...timeline.children].indexOf(document.activeElement);
        timeline.replaceChildren(...weather.map((row, index) => {
            const label = kmaLabel(row);
            const slot = element('button', 'time-slot');
            const pop = element('span', 'pop', row.pop + '%');
            pop.prepend(icon('drop'));
            slot.append(element('span', 'hour', row.time), icon(skyIcon(label, row.time, sunrise)),
                element('b', '', row.temp + '°'), pop, element('small', '', row.wind + ' m/s'));
            slot.append(element('span', 'sr-only', label + ', 강수확률 ' + row.pop + '%, 풍속 초속 ' + row.wind + '미터'));
            slot.title = label;
            slot.onclick = () => selectHour(index);
            return slot;
        }));
        timeline.hidden = false;
        renderSunriseMarker();
        $('hero-data').hidden = false;
        selectHour(selected);
        if (focused !== -1) timeline.children[focused].focus({preventScroll: true});
    }

    function renderOutfit() {
        const advice = runningAdvice(weather, {sunrise});
        $('attire').hidden = false;
        $('attire').classList.toggle('warning', advice.indoor);
        text('rec-text', advice.alerts.join(' '));
        $('rec-text').hidden = !advice.alerts.length;
        function gear(item) {
            const card = element('div', 'gear-item');
            const img = new Image();
            img.alt = '';
            img.width = img.height = 128;
            img.onerror = () => { img.hidden = true; };
            img.src = gearPhoto(item.asset);
            const short = {'밀착형 얇은 러닝 귀마개':'귀마개', '얇은 라이너 장갑':'라이너 장갑', '얇은 러닝 타이츠':'러닝 타이츠'};
            card.title = item.name;
            card.append(img, element('span', '', short[item.name] || item.name));
            return card;
        }
        $('gear-list').replaceChildren(...advice.base.map(gear));
        $('gear-extra').hidden = !advice.extra.length;
        $('gear-extra-list').replaceChildren(...advice.extra.map(gear));
    }

    function renderServices() {
        const list = $('service-forecast-list');
        text('compare-summary', compareNote(providers, weather));
        list.replaceChildren();
        if (!providers.length) list.textContent = '해당 날짜의 비교 예보가 아직 없습니다.';
        for (const service of providers) {
            const header = element('div', 'line');
            header.append(element('h3', '', service.name), element('span', 'meta', service.updated));
            const grid = element('div', 'provider-rows');
            service.rows.forEach((row, i) => {
                const hour = forecastHours[i];
                const cell = element('div', 'service-slot');
                const label = row?.weather || '—';
                if (row?.updated_at) cell.title = hour + ' 예보 · ' + row.updated_at + ' 발표';
                cell.append(element('span', '', hour), icon(skyIcon(label, hour, sunrise)),
                    element('b', '', String(row?.temperature || '—').replace('.0℃', '°').replace('℃', '°')),
                    element('span', '', label), element('span', 'pop', row?.rain_probability || '—'));
                grid.append(cell);
            });
            list.append(header, grid);
        }
    }

    function unavailable(message, retry) {
        weather = null;
        hero.dataset.weather = '';
        $('sunrise-track').hidden = true;
        timeline.hidden = $('hero-data').hidden = $('attire').hidden = true;
        timeline.replaceChildren();
        text('issue', '');
        text('forecast-status', message);
        $('retry').hidden = !retry;
        renderServices();
        renderConditions();
    }

    async function json(url) {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 10000);
        try {
            const response = await fetch(url, {cache:'no-store', signal:controller.signal});
            if (!response.ok) return null;
            return await response.json();
        } catch { return null; }
        finally { clearTimeout(timeout); }
    }

    async function fetchSunrise(key) {
        const data = await json('https://api.sunrise-sunset.org/json?lat=36.3696&lng=127.3685&date=' + key + '&formatted=0');
        if (dateKey !== key || data?.status !== 'OK' || !Number.isFinite(Date.parse(data.results?.sunrise))) return;
        const k = koreaTimeParts(new Date(data.results.sunrise));
        if ([k.year, k.month, k.day].join('-') !== key) return;
        sunrise = Number(k.hour) * 60 + Number(k.minute);
        const time = k.hour + ':' + k.minute;
        text('sunrise-info', '일출 ' + time);
        text('sunrise-label', '일출 ' + time);
        $('sunrise-label').dateTime = key + 'T' + time + '+09:00';
        $('sunrise').hidden = false;
        if (weather) { renderTimeline(); renderOutfit(); }
        renderServices();
    }

    // Do not let a slow or failed optional provider block the KMA forecast.
    function load(key) {
        const request = ++revision;
        window.RunSchedule?.load();
        if (sunrise == null) fetchSunrise(key);
        json('weather_data.json').then(payload => {
            if (request !== revision) return;
            if (!payload) return unavailable('기상청 예보를 불러오지 못했습니다.', true);
            const data = forecastForDate(payload, key);
            const status = validateForecast(data, key);
            if (status !== 'ready') {
                return unavailable(status === 'pending' ? '해당 날짜의 기상청 예보 갱신 대기 중입니다.' :
                    '기상청 예보가 불완전해 표시할 수 없습니다.', true);
            }
            // Legacy single-issue bundles are still supported.
            weather = data.rows.map(row => ({...row, issued_at: row.issued_at || data.issued_at}));
            $('retry').hidden = true;
            renderTimeline();
            renderOutfit();
            renderServices();
        });
        json('service_weather_data.json').then(payload => {
            if (request !== revision) return;
            providers = providersFor(forecastForDate(payload, key), key);
            renderServices();
            selectHour(selected);
        });
        Promise.resolve(window.RunAir?.load(key)).then(result => {
            if (request !== revision) return;
            air = result || null;
            renderConditions();
        });
    }

    function refresh(force = false) {
        const now = new Date();
        const {key, target, tomorrow} = forecastContext(now);
        const changed = dateKey !== key;
        const relative = tomorrow ? '내일' : '오늘';
        // At midnight the target stays the same, but "tomorrow" becomes "today".
        if (changed || relative !== dayLabel) {
            dayLabel = relative;
            text('date-text', relative + ' 새벽 ');
            $('date-text').append(element('span', '', (target.getUTCMonth() + 1) + '월 ' +
                target.getUTCDate() + '일 (' + '일월화수목금토'[target.getUTCDay()] + ')'));
            text('training-label', relative + ' 훈련');
            if ($('schedule-panel').hidden) showView('weather');
        }
        if (!changed && !force && now - lastCheck >= 0 && now - lastCheck < 300000) return;
        lastCheck = now.getTime();
        if (changed) {
            dateKey = key;
            selected = 2;
            providers = [];
            air = undefined;
            sunrise = null;
            $('sunrise').hidden = true;
            unavailable('새벽 예보를 불러오고 있어요.', false);
            window.RunSchedule?.render(key);
        }
        load(key);
    }

    $('retry').onclick = () => { $('retry').hidden = true; text('forecast-status', '다시 확인 중입니다.'); refresh(true); };
    refresh();
    setInterval(() => refresh(), 30000);
    window.addEventListener('pageshow', () => refresh());
    window.addEventListener('focus', () => refresh());
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
})();
