"""findings/49 P2-7 —— 异常详情回显必须是显式 opt-in，默认关闭。

原实现按 `not settings.is_production` 判定，而 APP_ENV 默认是 development，
因此未设置 APP_ENV 的 staging / preview / 灰度环境会把 str(exc) 回显给客户端。
"""
import json
from types import SimpleNamespace

import pytest

from app.main import general_exception_handler, settings


def _request():
    return SimpleNamespace(
        state=SimpleNamespace(trace_id="test-trace"),
        url=SimpleNamespace(path="/api/v1/boom"),
    )


@pytest.mark.asyncio
async def test_error_detail_hidden_by_default():
    """DEBUG 未开启时，异常文本不得出现在响应体里。"""
    assert settings.DEBUG is False, "DEBUG 默认必须是 False，否则本测试无意义"
    resp = await general_exception_handler(_request(), ValueError("SELECT * FROM secret_table"))
    assert resp.status_code == 500
    body = json.loads(resp.body)
    assert "secret_table" not in json.dumps(body)
    assert body["error"]["code"] == "INTERNAL_ERROR"


@pytest.mark.asyncio
async def test_error_detail_shown_only_with_debug(monkeypatch):
    """显式 DEBUG=true 时才回显异常文本。"""
    monkeypatch.setattr(settings, "DEBUG", True)
    resp = await general_exception_handler(_request(), ValueError("boom-detail"))
    body = json.loads(resp.body)
    assert "boom-detail" in json.dumps(body)