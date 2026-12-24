import json
import random
import time
import requests
import math
import os
from pathlib import Path
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo
from dotenv import load_dotenv

# Load environment variables
load_dotenv()

# --- Configuration ---
# Daejeon Yuseong-gu Guseong-dong (Grid X=67, Y=101)
GRID_X = 67
GRID_Y = 101
OUTPUT_FILE = "weather_data.json"
SERVICE_OUTPUT_FILE = "service_weather_data.json"
NAVER_COMPARE_REGION_CODE = "07200124"

def get_kst_now():
    """Returns current datetime in KST (UTC+9)."""
    return datetime.now(ZoneInfo("Asia/Seoul"))


class KmaStop(Exception):
    """A different issue time cannot fix configuration or access errors."""


class WeatherFetcher:
    """
    Fetches weather from Korea Open Data Portal (공공데이터포털).
    Uses VilageFcstInfoService_2.0 for much faster response.
    """
    BASE_URL = "https://apis.data.go.kr/1360000/VilageFcstInfoService_2.0/getVilageFcst"
    SERVICE_KEY = os.environ.get("DATA_GO_KR_API_KEY", "")
    
    @staticmethod
    def base_candidates(now):
        # KMA issues every three hours starting at 02:00 KST; allow 10 minutes for delivery.
        ready = now - timedelta(minutes=10)
        hours_back = (ready.hour - 2) % 3
        latest = (ready - timedelta(hours=hours_back)).replace(minute=0, second=0, microsecond=0)
        return (latest, latest - timedelta(hours=3))

    @classmethod
    def fetch_forecast(cls, nx, ny, issued):
        if not cls.SERVICE_KEY:
            raise KmaStop("missing key")
        params = {
            "serviceKey": cls.SERVICE_KEY, "numOfRows": 1000, "pageNo": 1, "dataType": "JSON",
            "base_date": issued.strftime("%Y%m%d"), "base_time": issued.strftime("%H%M"),
            "nx": nx, "ny": ny,
        }
        # Both issues use the same host. Retry a transient error once per issue.
        for attempt in (1, 2):
            started = time.monotonic()
            try:
                resp = requests.get(cls.BASE_URL, params=params, timeout=(5, 15))
                if resp.status_code in (400, 401, 403, 429) or (
                        not resp.ok and "Retry-After" in resp.headers):
                    raise KmaStop(f"HTTP {resp.status_code}")
                if resp.status_code not in (500, 502, 503, 504):
                    break
                reason = f"HTTP {resp.status_code}"
            except requests.exceptions.SSLError:
                raise KmaStop("TLS error") from None
            except (requests.Timeout, requests.ConnectionError) as exc:
                reason = type(exc).__name__
            # Never print request URLs, response bodies or exception messages.
            print(f"KMA {issued.isoformat(timespec='minutes')} try={attempt} "
                  f"{reason} elapsed={time.monotonic() - started:.1f}s", flush=True)
            if attempt == 2:
                raise requests.RequestException("retry budget exhausted")
            time.sleep(2 + random.uniform(0, 2))
        if not resp.ok:
            raise ValueError("KMA HTTP " + str(resp.status_code))
        response = resp.json().get("response", {})
        code = response.get("header", {}).get("resultCode")
        if code != "00":
            raise ValueError("KMA result " + (code if isinstance(code, str) and code.isdigit() else "unknown"))
        items = response.get("body", {}).get("items", {}).get("item", [])
        if not isinstance(items, list) or not items:
            raise ValueError("KMA response has no forecast items")
        return items


class NaverCompareFetcher:
    BASE_URL = "https://weather.naver.com/compare/{region_code}"
    PROVIDER_NAMES = {
        "KMA": "기상청",
        "TWC": "웨더채널",
        "WEATHERNEWS": "웨더뉴스",
        "ACCUWEATHER": "아큐웨더",
    }
    PROVIDER_ORDER = {
        "ACCUWEATHER": 0,
        "TWC": 1,
        "WEATHERNEWS": 2,
    }

    @classmethod
    def fetch_hourly_services(cls, region_code=NAVER_COMPARE_REGION_CODE, start_hour=4, end_hour=8, target_date=None):
        target_date = target_date or get_target_times()[0][:8]
        return cls.fetch_hourly_dates([target_date], region_code, start_hour, end_hour)[target_date]

    @classmethod
    def fetch_hourly_dates(cls, date_keys, region_code=NAVER_COMPARE_REGION_CODE, start_hour=4, end_hour=8):
        url = cls.BASE_URL.format(region_code=region_code)
        response = requests.get(url, headers={"User-Agent": "Mozilla/5.0"}, timeout=30)
        response.raise_for_status()
        response.encoding = "utf-8"
        payload = cls.extract_block_api_result(response.text)
        return {key: cls.parse_hourly_payload(payload, start_hour, end_hour, key) for key in date_keys}

    @classmethod
    def parse_hourly_services(cls, html, start_hour=4, end_hour=8, target_date=None):
        return cls.parse_hourly_payload(cls.extract_block_api_result(html), start_hour, end_hour, target_date)

    @classmethod
    def parse_hourly_payload(cls, block_api_result, start_hour, end_hour, target_date):
        choice_result = block_api_result.get("results", {}).get("choiceResult", {})
        hourly_map = choice_result.get("compareHourlyFcast~~1", {}).get("domesticHourlyListMap", {})
        services = []

        for provider_code, rows in hourly_map.items():
            if provider_code == "KMA":
                continue

            service_target_date = target_date or ""
            normalized_rows = []
            updated_at = ""

            for row in rows:
                try:
                    hour = int(str(row.get("aplTm", "")).zfill(2))
                except ValueError:
                    continue
                if hour < start_hour or hour > end_hour:
                    continue
                row_date = str(row.get("aplYmd", ""))
                if not service_target_date:
                    service_target_date = row_date
                if row_date != service_target_date:
                    continue

                normalized = cls.normalize_hourly_row(row)
                normalized_rows.append(normalized)
                if not updated_at:
                    updated_at = normalized.get("updated_at", "")

            if normalized_rows:
                services.append({
                    "provider": cls.PROVIDER_NAMES.get(provider_code, provider_code),
                    "provider_code": provider_code,
                    "updated_at": updated_at,
                    "rows": normalized_rows,
                })

        services.sort(key=lambda service: cls.PROVIDER_ORDER.get(service["provider_code"], 99))

        return {
            "region_code": NAVER_COMPARE_REGION_CODE,
            "source_url": cls.BASE_URL.format(region_code=NAVER_COMPARE_REGION_CODE),
            "target_hours": "04:00-08:00",
            "target_date": target_date or "",
            "updated_at": datetime.utcnow().strftime("%Y-%m-%d %H:%M UTC"),
            "services": services,
        }

    @staticmethod
    def extract_block_api_result(html):
        marker = "var blockApiResult = "
        start = html.find(marker)
        if start < 0:
            raise ValueError("Naver compare payload not found")
        decoder = json.JSONDecoder()
        payload, _ = decoder.raw_decode(html[start + len(marker):])
        return payload

    @staticmethod
    def normalize_hourly_row(row):
        apl_ymd = str(row.get("aplYmd", ""))
        apl_tm = str(row.get("aplTm", "")).zfill(2)
        time_text = f"{apl_ymd[4:6]}/{apl_ymd[6:8]} {apl_tm}:00" if len(apl_ymd) == 8 else f"{apl_tm}:00"
        fcast_ymdt = str(row.get("fcastYmdt", ""))
        updated_at = ""
        if len(fcast_ymdt) >= 12:
            try:
                updated_at = datetime.strptime(fcast_ymdt[:12], "%Y%m%d%H%M").strftime("%Y-%m-%d %H:%M")
            except ValueError:
                updated_at = fcast_ymdt
        return {
            "time": time_text,
            "weather": row.get("wetrTxt", "-") or "-",
            "temperature": NaverCompareFetcher.format_value(row.get("tmpr"), "℃"),
            "rain_probability": NaverCompareFetcher.format_value(row.get("rainProb"), "%"),
            "rain_amount": row.get("rainAmt", "-") or "-",
            "snow_amount": row.get("snowAmt", "-") or "-",
            "wind": row.get("windDrctnName", "-") or "-",
            "updated_at": updated_at,
        }

    @staticmethod
    def format_value(value, suffix):
        if value is None or value == "":
            return "-"
        return f"{value}{suffix}"


def parse_forecast_items(items):
    """
    Parse API response items into structured forecast data.
    Groups by fcstDate + fcstTime and extracts weather categories.
    """
    if not items:
        return []
    
    # Group items by forecast datetime
    forecast_map = {}
    
    for item in items:
        fcst_date = item.get('fcstDate', '')
        fcst_time = item.get('fcstTime', '')
        category = item.get('category', '')
        value = item.get('fcstValue', '')
        
        key = f"{fcst_date}{fcst_time}"
        if key not in forecast_map:
            forecast_map[key] = {'fcstDate': fcst_date, 'fcstTime': fcst_time}
        
        forecast_map[key][category] = value
    
    return forecast_map


def get_target_times(now=None):
    """Existing default day for callers that want just the active view."""
    now = now or get_kst_now()
    target = now.date() + timedelta(days=int(now.hour >= 7))
    return morning_times(target.strftime("%Y%m%d"))


def morning_times(key):
    return [f"{key}{hour:02d}00" for hour in range(4, 9)]


def extract_required_hours(items, target_times):
    forecast = parse_forecast_items(items)
    sky_map = {"1": "Clear", "3": "Cloudy", "4": "Overcast"}
    out = []
    for target in target_times:
        fields = forecast.get(target, {})
        # Do not publish dummy temperatures, wind or precipitation.
        temp, wind = float(fields["TMP"]), float(fields["WSD"])
        pop, pty = int(fields["POP"]), int(fields["PTY"])
        sky = sky_map[fields["SKY"]]
        if not (math.isfinite(temp) and -60 <= temp <= 60 and math.isfinite(wind) and wind >= 0
                and 0 <= pop <= 100 and 0 <= pty <= 7):
            raise ValueError("invalid forecast row")
        row = {"time": target[8:10] + ":00", "temp": temp, "wind": wind,
               "pop": pop, "pty": pty, "sky": sky}
        # Optional: missing humidity must not invalidate the established forecast.
        try:
            humidity = float(fields.get("REH", ""))
            if math.isfinite(humidity) and 0 <= humidity <= 100:
                row["humidity"] = humidity
        except (TypeError, ValueError):
            pass
        out.append(row)
    return out


def save_json(path, data):
    output = Path(path)
    staging = output.with_name(output.name + ".tmp")
    staging.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    staging.replace(output)


def read_saved_dates(path, keys, value_field):
    """Read only matching forecast dates, including the legacy single-date file."""
    try:
        prior = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    if not isinstance(prior, dict):
        return {}
    entries = prior.get("forecasts")
    if not isinstance(entries, dict):
        entries = {prior.get("target_date", ""): prior}
    return {
        key: {name: value for name, value in entries[key].items() if name != "forecasts"}
        for key in keys
        if isinstance(entries.get(key), dict)
        and entries[key].get("target_date") == key
        and isinstance(entries[key].get(value_field), list)
        and entries[key][value_field]
    }


def save_date_bundle(path, entries, preferred):
    """Keep old readers working while new readers select an exact date."""
    latest = entries[preferred] if preferred in entries else entries[max(entries)]
    save_json(path, {**latest, "forecasts": entries})


def merge_service_day(old, new):
    # A provider may omit hours that have just passed. Keep that provider's
    # fuller same-date snapshot instead of mixing data from different days.
    merged = {service["provider_code"]: service for service in old.get("services", [])}
    for service in new["services"]:
        code = service["provider_code"]
        if len(service["rows"]) >= len(merged.get(code, {}).get("rows", [])):
            merged[code] = service
    order = NaverCompareFetcher.PROVIDER_ORDER
    return {**new, "services": sorted(merged.values(), key=lambda service: order.get(service["provider_code"], 99))}


def main():
    now = get_kst_now()
    keys = [(now.date() + timedelta(days=offset)).strftime("%Y%m%d") for offset in (0, 1)]
    preferred = keys[int(now.hour >= 7)]
    forecasts = read_saved_dates(OUTPUT_FILE, keys, "rows")
    remaining = set(keys)
    refreshed = set()
    for issued in WeatherFetcher.base_candidates(now):
        try:
            items = WeatherFetcher.fetch_forecast(GRID_X, GRID_Y, issued)
        except KmaStop as exc:
            print(f"::error::KMA stopped ({exc})")
            break
        except (requests.RequestException, ValueError, KeyError, TypeError, AttributeError) as exc:
            # Request exception strings can contain the full URL, including the key.
            print(f"KMA attempt {issued.isoformat(timespec='minutes')} failed: {type(exc).__name__}")
            continue
        for key in keys:
            if key not in remaining:
                continue
            try:
                rows = extract_required_hours(items, morning_times(key))
            except (ValueError, KeyError, TypeError, AttributeError) as exc:
                print(f"KMA {key} incomplete for {issued.isoformat(timespec='minutes')}: {type(exc).__name__}")
                continue
            remaining.remove(key)
            issued_at = issued.isoformat(timespec="minutes")
            if issued_at >= forecasts.get(key, {}).get("issued_at", ""):
                forecasts[key] = {
                    "target_date": key, "issued_at": issued_at,
                    "updated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                    "rows": rows,
                }
                refreshed.add(key)
        if not remaining:
            break
    try:
        issued = datetime.fromisoformat(forecasts[preferred]["issued_at"])
        age = (now - issued).total_seconds() / 3600
        if preferred not in refreshed or age >= 6:
            print(f"::warning::KMA target {preferred} issue age={age:.1f}h "
                  f"refreshed={preferred in refreshed}")
    except (KeyError, TypeError, ValueError):
        print(f"::warning::KMA target {preferred} has no usable issue time")
    if not refreshed:
        print("::error::KMA: no fresh complete forecast for either date; previous files left unchanged.")
        return 1
    save_date_bundle(OUTPUT_FILE, forecasts, preferred)
    print(f"KMA saved forecast dates: {', '.join(sorted(forecasts))}; refreshed: {', '.join(sorted(refreshed))}")
    if len(forecasts) < len(keys):
        print(f"::warning::KMA complete forecast not available for {', '.join(key for key in keys if key not in forecasts)}")

    try:
        comparisons = read_saved_dates(SERVICE_OUTPUT_FILE, keys, "services")
        fresh_comparisons = NaverCompareFetcher.fetch_hourly_dates(keys)
        if not any(data["services"] for data in fresh_comparisons.values()):
            raise ValueError("comparison has no rows for either date")
        for key, data in fresh_comparisons.items():
            if data["services"]:
                comparisons[key] = merge_service_day(comparisons.get(key, {}), data)
        save_date_bundle(SERVICE_OUTPUT_FILE, comparisons, preferred)
        print(f"Comparison saved forecast dates: {', '.join(sorted(comparisons))}")
    except (requests.RequestException, ValueError, KeyError, TypeError, AttributeError) as exc:
        # This source is optional; a failure must not block publishing valid KMA data.
        print(f"::warning::Comparison unavailable ({type(exc).__name__}); previous file left unchanged.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
