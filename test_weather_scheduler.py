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
                                      forecast("20261225", "20261226")), 0)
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
        self.assertEqual(self.simulate(*[requests.ConnectTimeout("TEST_SECRET")] * 4), 1)
        self.assertEqual(self.get.call_count, 4)
        self.assertEqual(self.sleep.call_count, 2)
        self.compare.assert_not_called()
        for p in (self.kma, self.services):
            self.assertEqual(p.read_bytes(), b'{"forecasts":{}}')

    def test_http_recovery_and_optional_provider_failure(self):
        self.services.write_bytes(b'{}')
        self.assertEqual(self.simulate(Mock(status_code=503, ok=False, headers={}),
                                      forecast("20261225", "20261226")), 0)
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
        self.assertEqual(self.simulate(forecast("20261226"), forecast("20261225")), 0)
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
        self.assertEqual(self.simulate(bad, forecast("20261225")), 1)
        self.assertEqual(json.loads(self.kma.read_text()), prior)

    def test_cutover_and_delivery_buffer(self):
        self.assertEqual(w.get_target_times(self.now.replace(hour=6, minute=59))[0], "202612250400")
        self.assertEqual(w.get_target_times(self.now.replace(hour=7, minute=0))[0], "202612260400")
        for minute, expected in [(9, "2026122423"), (10, "2026122502")]:
            issued = w.WeatherFetcher.base_candidates(self.now.replace(minute=minute))[0]
            self.assertEqual(issued.strftime("%Y%m%d%H"), expected)
