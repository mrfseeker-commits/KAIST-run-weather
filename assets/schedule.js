// The weekly importer can supply an image without a transcript for each day.
(() => {
    'use strict';

    const byId = id => document.getElementById(id);
    const summary = byId('forecast-training');
    const title = byId('training-title');
    const image = byId('training-image');
    const meta = byId('schedule-meta');
    const list = byId('schedule-list');
    const original = byId('schedule-original');
    const originalImage = byId('schedule-original-image');
    const source = byId('schedule-source');
    let targetDate;
    let week;
    let pending;

    function imageUrl(path) {
        if (!/^assets\/training\/current\/[a-z]+\.webp$/.test(path)) return '';
        const version = week.updated_at || week.article_id || week.schedule[0]?.date;
        return version ? path + '?v=' + encodeURIComponent(version) : path;
    }

    function dateLabel(date) {
        const day = new Date(date + 'T00:00:00Z');
        return `${day.getUTCMonth() + 1}/${day.getUTCDate()} (${'일월화수목금토'[day.getUTCDay()]})`;
    }

    function trainingText(item) {
        if (typeof item?.training !== 'string') return '';
        return item.training.trim().replace(/\b(\d+)\s*m\s*[x×]\s*(\d+)\s*sets?\b/gi,
            (_, distance, count) => `${Number(distance).toLocaleString('ko-KR')}m × ${count}세트`);
    }

    function render(dateKey) {
        targetDate = dateKey;
        if (!week) return;

        const item = week.schedule.find(day => day.date === targetDate);
        const text = trainingText(item);
        const src = text ? '' : imageUrl(item?.image_path);
        title.textContent = text || (src ? '' : '등록된 훈련이 없어요');
        image.hidden = !src;
        if (src) {
            image.alt = dateLabel(item.date) + ' 훈련 일정';
            image.onerror = () => {
                image.hidden = true;
                image.removeAttribute('src');
                title.textContent = '주간 일정에서 확인해 주세요';
            };
            if (image.getAttribute('src') !== src) image.src = src;
        } else {
            image.onerror = null;
            image.removeAttribute('src');
        }
        summary.hidden = false;

        for (const row of list.children) {
            const active = row.dataset.date === targetDate;
            row.classList.toggle('is-target', active);
            if (active) row.setAttribute('aria-current', 'date');
            else row.removeAttribute('aria-current');
        }
    }

    function dayRow(item) {
        const row = document.createElement('div');
        row.className = 'schedule-item';
        row.dataset.date = item.date;
        const label = document.createElement('time');
        label.className = 'schedule-date';
        label.dateTime = item.date;
        label.textContent = dateLabel(item.date);
        const content = document.createElement('div');
        content.className = 'schedule-training';
        const text = trainingText(item);
        const src = imageUrl(item.image_path);
        if (!text && src) {
            const img = document.createElement('img');
            img.className = 'schedule-row-image';
            img.loading = 'lazy';
            img.alt = label.textContent + ' 훈련 일정';
            img.onerror = () => { content.textContent = '훈련 이미지를 불러오지 못했어요.'; };
            img.src = src;
            content.append(img);
        } else {
            content.textContent = text || '등록된 훈련이 없어요';
        }
        row.append(label, content);
        return row;
    }

    async function refresh() {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 10000);
        try {
            const response = await fetch('training_schedule.json', { cache: 'no-store', signal: controller.signal });
            if (!response.ok) throw new Error('Schedule unavailable');
            const data = await response.json();
            if (!Array.isArray(data?.schedule) || data.schedule.some(item =>
                !/^\d{4}-\d{2}-\d{2}$/.test(item?.date) || !Number.isFinite(Date.parse(item.date)))) {
                throw new Error('Invalid schedule');
            }

            week = data;
            meta.textContent = week.week_label || '주간 훈련';
            list.replaceChildren(...week.schedule.map(dayRow));
            if (!week.schedule.length) list.textContent = '등록된 주간 훈련 일정이 없어요.';
            const src = imageUrl(week.source_image_path);
            original.hidden = !src;
            if (src) {
                originalImage.alt = meta.textContent + ' 전체 훈련 일정';
                originalImage.onerror = () => {
                    original.hidden = true;
                    originalImage.removeAttribute('src');
                };
                if (originalImage.getAttribute('src') !== src) originalImage.src = src;
            }
            source.hidden = !/^https:\/\/cafe\.naver\.com\//i.test(week.source_url);
            if (source.hidden) source.removeAttribute('href');
            else source.href = week.source_url;
            render(targetDate);
        } catch {
            if (week) {
                meta.textContent = (week.week_label || '주간 훈련') + ' · 최근 갱신 실패';
            } else {
                meta.textContent = '주간 훈련 일정을 불러오지 못했어요.';
                list.replaceChildren();
                title.textContent = '훈련 일정 확인 불가';
                summary.hidden = false;
            }
        } finally {
            clearTimeout(timer);
        }
    }

    function load() {
        if (!pending) pending = refresh().finally(() => { pending = null; });
        return pending;
    }

    window.RunSchedule = { load, render };
})();
