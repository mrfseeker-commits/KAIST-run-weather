"""Offline regression tests. Never read or write the deployed JSON files."""
import io
import json
import tempfile
import unittest
from contextlib import redirect_stdout
from datetime import datetime
from pathlib import Path
from unittest.mock import Mock, patch

import requests
import weather_scheduler as w


def forecast(*dates):
    fields = dict(TMP="2", POP="30", PTY="0", SKY="4", WSD="1.4", REH="90")
    items = [dict(fcstDate=d, fcstTime=t[8:], category=k, fcstValue=v)
             for d in dates for t in w.morning_times(d) for k, v in fields.items()]
    r = Mock(status_code=200, ok=True)
    r.json.return_value = {"response": {"header": {"resultCode": "00"},
                                       "body": {"items": {"item": items}}}}
    return r


def select_hours(response, start, *, ultra=False):
    body = response.json()["response"]["body"]["items"]
    body["item"] = [i for i in body["item"] if i["fcstTime"] >= start]
    if ultra:
        body["item"] = [i for i in body["item"] if i["category"] != "POP"]
        for i in body["item"]:
            if i["category"] == "TMP":
                i.update(category="T1H", fcstValue="-4")
            if i["category"] == "PTY":
                i["fcstValue"] = "3"
    return response


class SchedulerTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.kma, self.services = [Path(tmp.name) / x for x in ("k.json", "s.json")]
        self.now = datetime.fromisoformat("2026-12-25T02:45+09:00")
        self.sleep = Mock()
        self.get = Mock()
        self.compare = Mock(side_effect=requests.Timeout())
        for obj, name, replacement in [
            (w, "OUTPUT_FILE", self.kma), (w, "SERVICE_OUTPUT_FILE", self.services),
            (w, "get_kst_now", lambda: self.now), (w.WeatherFetcher, "SERVICE_KEY", "TEST_SECRET"),
            (w.requests, "get", self.get), (w.time, "sleep", self.sleep),
            (w.NaverCompareFetcher, "fetch_hourly_dates", self.compare)
        ]:
            context = patch.object(obj, name, replacement)
            context.start()
            self.addCleanup(context.stop)

    def simulate(self, *responses):
        self.get.side_effect = responses
        with redirect_stdout(io.StringIO()) as out:
            code = w.main()
        self.assertNotIn("TEST_SECRET", out.getvalue())
        for call in self.get.call_args_list:
            self.assertEqual(call.kwargs["timeout"], (5, 15))
        return code

    def test_timeout_then_same_issue_recovers(self):
        self.assertEqual(self.simulate(requests.ConnectTimeout("TEST_SECRET"),
                                      forecast("20261225", "20261226"), Mock(ok=False, status_code=403)), 0)
        self.assertEqual(self.get.call_args_list[0], self.get.call_args_list[1])
        self.sleep.assert_called_once()
        data = json.loads(self.kma.read_text())
        self.assertEqual(data["rows"], data["forecasts"]["20261225"]["rows"])
        self.assertEqual(len(data["rows"]), 5)
        self.assertEqual(data["rows"][0]["humidity"], 90)
        self.assertEqual(data["issued_at"], "2026-12-25T02:00+09:00")

    def test_persistent_timeout_preserves_both_files(self):
        for p in (self.kma, self.services):
            p.write_bytes(b'{"forecasts":{}}')
        self.assertEqual(self.simulate(*[requests.ConnectTimeout("TEST_SECRET")] * 4), w.KMA_NETWORK_DOWN)
        self.assertEqual(self.get.call_count, 4)
        self.assertEqual(self.sleep.call_count, 2)
        self.compare.assert_called_once()
        for p in (self.kma, self.services):
            self.assertEqual(p.read_bytes(), b'{"forecasts":{}}')

    def test_http_recovery_and_optional_provider_failure(self):
        self.services.write_bytes(b'{}')
        self.assertEqual(self.simulate(Mock(status_code=503, ok=False, headers={}),
                                      forecast("20261225", "20261226"), ValueError()), 0)
        self.compare.assert_called_once()
        self.assertEqual(self.services.read_bytes(), b'{}')
        self.assertTrue(self.kma.exists())

    def test_success_both_bundles_after_seven(self):
        self.now = self.now.replace(hour=7)
        self.compare.side_effect = None
        self.compare.return_value = {
            day: {"target_date": day, "services": [
                {"provider_code": "TWC", "rows": [{"time": "12/25 04:00" if day == "20261225"
                                                    else "12/26 04:00"}]}]}
            for day in ("20261225", "20261226")}
        self.assertEqual(self.simulate(forecast("20261225", "20261226")), 0)
        for path in (self.kma, self.services):
            bundle = json.loads(path.read_text())
            self.assertEqual(bundle["target_date"], "20261226")
            self.assertEqual(sorted(bundle["forecasts"]), ["20261225", "20261226"])
        self.get.assert_called_once()

    def test_access_and_quota_stop(self):
        for status in (401, 403, 429):
            self.get.reset_mock()
            self.assertEqual(self.simulate(Mock(status_code=status, ok=False)), 1)
            self.get.assert_called_once()
        self.sleep.assert_not_called()

    def test_missing_key(self):
        with patch.object(w.WeatherFetcher, "SERVICE_KEY", ""):
            self.assertEqual(self.simulate(), 1)
        self.get.assert_not_called()

    def test_incomplete_today_uses_prior_issue_only_for_today(self):
        self.now = self.now.replace(hour=6)
        self.assertEqual(self.simulate(forecast("20261226"), forecast("20261225"), ValueError()), 0)
        days = json.loads(self.kma.read_text())["forecasts"]
        self.assertEqual(days["20261225"]["issued_at"], "2026-12-25T02:00+09:00")
        self.assertEqual(days["20261226"]["issued_at"], "2026-12-25T05:00+09:00")
        self.sleep.assert_not_called()

    def test_incomplete_data_and_older_issue_do_not_replace_cache(self):
        prior = dict(target_date="20261225", issued_at="2026-12-25T02:00+09:00",
                     rows=w.extract_required_hours(forecast("20261225").json()["response"]
                         ["body"]["items"]["item"], w.morning_times("20261225")))
        w.save_json(self.kma, prior)
        bad = forecast("20261225")
        bad.json.return_value["response"]["body"]["items"]["item"][0]["fcstValue"] = "nan"
        self.assertEqual(self.simulate(bad, forecast("20261225"), ValueError()), 1)
        self.assertEqual(json.loads(self.kma.read_text()), prior)

    def test_cutover_and_delivery_buffer(self):
        self.assertEqual(w.get_target_times(self.now.replace(hour=6, minute=59))[0], "202612250400")
        self.assertEqual(w.get_target_times(self.now.replace(hour=7, minute=0))[0], "202612260400")
        for minute, expected in [(9, "2026122423"), (10, "2026122502")]:
            issued = w.WeatherFetcher.base_candidates(self.now.replace(minute=minute))[0]
            self.assertEqual(issued.strftime("%Y%m%d%H"), expected)

    def test_clock_for_hourly_ultra(self):
        for clock, expected in [("00:17", "202612242330"), ("04:44", "202612250330"),
                                ("04:45", "202612250430"), ("05:13", "202612250430")]:
            now = datetime.fromisoformat("2026-12-25T" + clock + "+09:00")
            self.assertEqual(w.ultra_issue(now).strftime("%Y%m%d%H%M"), expected)

    def test_05_issue_plus_ultra_and_previous_issue_slots(self):
        self.now = self.now.replace(hour=5, minute=13)
        morning = select_hours(forecast("20261225"), "0600")
        items = morning.json()["response"]["body"]["items"]["item"]
        items.extend(forecast("20261226").json()["response"]["body"]["items"]["item"])
        ultra = select_hours(forecast("20261225"), "0500", ultra=True)
        self.assertEqual(self.simulate(morning, forecast("20261225"), ultra), 0)
        days = json.loads(self.kma.read_text())["forecasts"]
        rows = days["20261225"]["rows"]
        self.assertEqual([r["issued_at"][11:16] for r in rows],
                         ["02:00", "04:30", "05:00", "05:00", "05:00"])
        self.assertEqual(rows[1]["pop_issued_at"][11:16], "02:00")
        self.assertEqual(rows[1]["pop"], 30)
        self.assertEqual(rows[1]["temp"], -4)
        self.assertEqual(rows[2]["temp"], 2)
        self.assertTrue(all(r["source"] == "short" for r in days["20261226"]["rows"]))
        self.assertTrue(self.get.call_args.args[0].endswith("/getUltraSrtFcst"))
        self.assertEqual(self.get.call_args.kwargs["params"]["base_time"], "0430")

    def test_ultra_snow_does_not_replace_short_pop(self):
        self.now = self.now.replace(hour=5, minute=47)
        ultra = select_hours(forecast("20261225"), "0600", ultra=True)
        self.assertEqual(self.simulate(forecast("20261225", "20261226"), ultra), 0)
        rows = json.loads(self.kma.read_text())["rows"]
        self.assertEqual([r["pty"] for r in rows], [0, 0, 3, 3, 3])
        self.assertEqual(rows[2]["pop"], 30)
        self.assertEqual(rows[2]["pop_issued_at"][11:16], "05:00")
        self.assertEqual(rows[2]["issued_at"][11:16], "05:30")

    def test_missing_hour_and_bad_ultra_never_create_dummy_rows(self):
        hour_map = {"20261225": {}}
        raw = select_hours(forecast("20261225"), "0600", ultra=True)
        items = raw.json()["response"]["body"]["items"]["item"]
        self.assertFalse(w.merge_hours(hour_map, items, self.now, ultra=True))
        self.assertEqual(self.simulate(select_hours(forecast("20261225"), "0600"),
                                       ValueError(), raw), 1)
        self.assertFalse(self.kma.exists())

    def test_ultra_rejected_for_wrong_grid_bad_humidity_or_stale_base(self):
        raw = select_hours(forecast("20261225"), "0600", ultra=True)
        for i in raw.json()["response"]["body"]["items"]["item"]:
            if i["fcstTime"] == "0600":
                i["nx"] = 1
            elif i["fcstTime"] == "0700":
                i["baseTime"] = "0130"
            elif i["category"] == "REH":
                i["fcstValue"] = "-99"
        self.assertEqual(self.simulate(forecast("20261225", "20261226"), raw), 0)
        self.assertTrue(all(r["source"] == "short" for r in json.loads(self.kma.read_text())["rows"]))

    def test_comparison_still_published_after_both_kma_requests_fail(self):
        self.compare.side_effect = None
        self.compare.return_value = {"20261225": {"target_date": "20261225", "services": [
            {"provider_code": "TWC", "rows": [{"time": "12/25 06:00", "updated_at": "2026-12-25 01:20"}]}]}}
        self.kma.write_bytes(b'{"forecasts":{}}')
        self.assertEqual(self.simulate(*[requests.ConnectTimeout()] * 4), w.KMA_NETWORK_DOWN)
        self.assertEqual(self.kma.read_bytes(), b'{"forecasts":{}}')
        self.assertEqual(json.loads(self.services.read_text())["services"][0]["provider_code"], "TWC")

    def test_merge_comparison_uses_same_date_and_newer_hour_only(self):
        def day(*rows):
            return {"target_date": "20261225", "services": [{"provider_code": "TWC",
                "rows": [dict(time=t, updated_at=s) for t, s in rows]}]}
        old = day(("12/25 04:00", "03:00"), ("12/25 05:00", "03:00"), ("12/25 06:00", "03:00"))
        new = day(("12/25 05:00", "02:00"), ("12/25 06:00", "04:00"), ("12/26 07:00", "05:00"))
        merged = w.merge_service_day(old, new)["services"][0]["rows"]
        self.assertEqual([r["updated_at"] for r in merged], ["03:00", "03:00", "04:00"])

    def test_repeat_short_does_not_erase_ultra_and_newer_pop_can_be_added(self):
        key = "20261225"
        slots = {key: {}}
        def items(resp):
            return resp.json()["response"]["body"]["items"]["item"]
        short = items(forecast(key))
        w.merge_hours(slots, short, self.now.replace(hour=2, minute=0))
        ultra = items(select_hours(forecast(key), "0600", ultra=True))
        w.merge_hours(slots, ultra, self.now.replace(hour=5, minute=30), ultra=True)
        for item in short:
            if item["category"] == "POP":
                item["fcstValue"] = "70"
        w.merge_hours(slots, short, self.now.replace(hour=5, minute=0))
        row = slots[key]["06:00"]
        self.assertEqual((row["temp"], row["pty"], row["pop"]), (-4, 3, 70))
        self.assertEqual(row["issued_at"][11:16], "05:30")

    def test_cached_short_supports_ultra_during_short_outage(self):
        self.now = self.now.replace(hour=4, minute=47)
        day = "20261225"
        w.save_json(self.kma, dict(target_date=day, issued_at="2026-12-25T02:00+09:00",
                     rows=w.extract_required_hours(forecast(day).json()["response"]
                         ["body"]["items"]["item"], w.morning_times(day))))
        ultra = select_hours(forecast(day), "0500", ultra=True)
        self.assertEqual(self.simulate(*[requests.ConnectTimeout()] * 4, ultra), w.KMA_NETWORK_PARTIAL)
        bundle = json.loads(self.kma.read_text())
        self.assertEqual(bundle["rows"][0]["source"], "short")
        self.assertEqual(bundle["rows"][1]["source"], "ultra")
        self.assertEqual(bundle["rows"][1]["pop_issued_at"][11:16], "02:00")
        self.assertEqual(bundle["issued_at"][11:16], "04:30")

    def test_decimal_codes_and_numeric_hour(self):
        ultra = select_hours(forecast("20261225"), "0600", ultra=True)
        for row in ultra.json()["response"]["body"]["items"]["item"]:
            row["fcstTime"] = int(row["fcstTime"])
            if row["category"] in {"PTY", "SKY"}:
                row["fcstValue"] += ".0"
        self.assertEqual(self.simulate(forecast("20261225", "20261226"), ultra), 0)
        self.assertEqual(json.loads(self.kma.read_text())["rows"][2]["pty"], 3)
        with self.assertRaises(ValueError):
            w.category_number("2.5")

    def test_portal_returns_top_of_hour_for_half_hour_request(self):
        self.now = self.now.replace(hour=5, minute=3)
        ultra = select_hours(forecast("20261225"), "0500", ultra=True)
        for i in ultra.json()["response"]["body"]["items"]["item"]:
            i.update(baseDate="20261225", baseTime="0400", nx=67, ny=101)
        self.assertEqual(self.simulate(forecast("20261225", "20261226"), ultra), 0)
        self.assertEqual(self.get.call_args.kwargs["params"]["base_time"], "0430")
        rows = json.loads(self.kma.read_text())["rows"]
        self.assertEqual([r["source"] for r in rows], ["short"] + ["ultra"] * 4)
        self.assertTrue(all(r["issued_at"][11:16] == "04:00" for r in rows[1:]))
        self.assertTrue(all(r["pop_issued_at"][11:16] == "02:00" for r in rows))

    def test_ultra_tie_keeps_short_probability_and_ultra_conditions(self):
        self.now = self.now.replace(hour=5, minute=47)
        ultra = select_hours(forecast("20261225"), "0600", ultra=True)
        for i in ultra.json()["response"]["body"]["items"]["item"]:
            i.update(baseDate="20261225", baseTime="0500", nx=67, ny=101)
        self.assertEqual(self.simulate(forecast("20261225", "20261226"), ultra), 0)
        rows = json.loads(self.kma.read_text())["rows"]
        self.assertEqual((rows[2]["source"], rows[2]["temp"], rows[2]["pop"]), ("ultra", -4, 30))
        self.assertEqual(self.simulate(forecast("20261225", "20261226"), ValueError()), 0)
        self.assertEqual(json.loads(self.kma.read_text())["rows"][2], rows[2])

    def test_new_runner_collects_only_kma(self):
        self.get.side_effect = [forecast("20261225", "20261226"), ValueError()]
        self.services.write_bytes(b'{"unmodified":true}')
        with redirect_stdout(io.StringIO()):
            self.assertEqual(w.main(kma_only=True), 0)
        self.compare.assert_not_called()
        self.assertEqual(self.services.read_bytes(), b'{"unmodified":true}')
        self.assertEqual(len(json.loads(self.kma.read_text())["rows"]), 5)

    def test_ultra_transport_failure_preserves_short_and_requests_retry(self):
        self.assertEqual(self.simulate(forecast("20261225", "20261226"),
                                       requests.ReadTimeout(), requests.ReadTimeout()), w.KMA_NETWORK_PARTIAL)
        self.assertEqual(len(json.loads(self.kma.read_text())["rows"]), 5)

    def test_quota_stop_overrides_previous_network_failure(self):
        self.assertEqual(self.simulate(requests.ConnectionError(), requests.ConnectionError(),
                                       Mock(status_code=429, ok=False)), 1)
        self.assertEqual(self.get.call_count, 3)

    def test_bad_payload_http_and_tls_do_not_request_new_runner(self):
        self.assertEqual(self.simulate(ValueError(), ValueError()), 1)
        self.assertEqual(self.simulate(*[Mock(status_code=503, ok=False, headers={})] * 4), 1)
        self.assertEqual(self.simulate(requests.exceptions.SSLError("TEST_SECRET")), 1)

    def test_comparison_only_without_transport_error_is_not_retryable(self):
        self.compare.side_effect = None
        self.compare.return_value = {"20261225": {"target_date": "20261225", "services": [
            {"provider_code": "TWC", "rows": [{"time": "12/25 06:00"}]}]}}
        self.assertEqual(self.simulate(Mock(status_code=401, ok=False)), w.COMPARISON_ONLY)
        self.assertTrue(self.services.exists())


def simulate_kma_outage():
    """Manual Actions drill only. Exercise the real connection and exit-code path."""
    with patch.object(w.WeatherFetcher, "SERVICE_KEY", "offline"), \
            patch.object(w.requests, "get", side_effect=requests.ConnectTimeout()) as get, \
            patch.object(w.time, "sleep"):
        result = w.main(kma_only=True)
    if result != w.KMA_NETWORK_DOWN or get.call_count < 4:
        raise AssertionError("Expected exhausted KMA requests")
    print(f"DRILL: simulated {get.call_count} KMA timeouts on the first runner only")
    return result
