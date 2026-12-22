import json
from unittest.mock import patch

import pytest

from scripts.phase3.sol_ledger import Ledger


def test_reuse_and_no_retry_after_timeout(tmp_path):
    with patch("scripts.phase3.sol_ledger.urlopen") as request:
        response = dict(model="dummy", usage=dict(prompt_tokens=10, completion_tokens=30),
                        choices=[dict(finish_reason="stop", message=dict(content="ok"))])
        request.return_value.__enter__.return_value.read.return_value = json.dumps(response)
        ledger = Ledger(tmp_path, "dummy")
        result = ledger.request("test", "abc")
        assert Ledger(tmp_path).request("test", "abc") == result
        assert ledger.stats() == (1, 1, 320)
        request.side_effect = TimeoutError
        with pytest.raises(TimeoutError):
            Ledger(tmp_path, "dummy").request("test", "def")
        with pytest.raises(RuntimeError, match="Pending call"):
            Ledger(tmp_path, "dummy").request("test", "def")
        assert request.call_count == 2


def test_budget_stops_before_dispatch(tmp_path):
    with patch("scripts.phase3.sol_ledger.LIMIT", 1), patch("scripts.phase3.sol_ledger.urlopen") as request:
        ledger = Ledger(tmp_path, "dummy")
        with pytest.raises(RuntimeError, match="Budget stop"):
            ledger.request("test", "abc")
        request.assert_not_called()
        assert ledger.stats() == (0, 0, 0)
