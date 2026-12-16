"""单元 07 修复的回归测试（backend 接口层与数据模型）。

[AUDIT FIX 2026-12-08] 覆盖：
- [P1-2] 举报请求 reporter_wallet / reporter_email 格式校验
- [P1-3] address_risks 的 risk_level / risk_score 索引声明（ORM↔迁移对齐）
- [P1-4] 三个列表端点 page 上限
- [P1-5] 登录锁定助手统一为 Redis hash（不再使用 GET/SET 字符串格式）
- [P2-1] ErrorResponse 与 error_envelope 形状一致
"""

from __future__ import annotations

import inspect

import pytest
from pydantic import ValidationError

from app.core.exceptions import error_envelope
from app.models import AddressRisk
from app.schemas import AddressRiskReportRequest, ErrorResponse

VALID_ADDR = "0x" + "a" * 40


def _report_kwargs(**over: str | None) -> dict[str, str | None]:
    base: dict[str, str | None] = {
        "address": VALID_ADDR,
        "chain": "ethereum",
        "report_type": "scam",
        "description": "this is a sufficiently long description",
    }
    base.update(over)
    return base


class TestReportRequestValidation:
    """[P1-2] 去重键 reporter_wallet 必须可校验，否则 report_count 可被任意刷高。"""

    def test_valid_wallet_and_email_accepted(self) -> None:
        # 注意：EIP-55 地址前缀恒为小写 '0x'，validate_address 拒绝 '0X' 是正确行为。
        m = AddressRiskReportRequest.model_validate(_report_kwargs(
            reporter_wallet="0x" + "A" * 40, reporter_email="a@b.com"
        ))
        assert m.reporter_wallet == VALID_ADDR  # 归一化为小写
        assert m.reporter_email == "a@b.com"

    @pytest.mark.parametrize("bad", ["not-an-address", "0x123", "zzz", "0x" + "g" * 40])
    def test_invalid_wallet_rejected(self, bad: str) -> None:
        with pytest.raises(ValidationError):
            AddressRiskReportRequest.model_validate(_report_kwargs(reporter_wallet=bad))

    @pytest.mark.parametrize("bad", ["no-at-sign", "a@b", "a@", "@b.com"])
    def test_invalid_email_rejected(self, bad: str) -> None:
        with pytest.raises(ValidationError):
            AddressRiskReportRequest.model_validate(_report_kwargs(reporter_email=bad))

    @pytest.mark.parametrize("empty", [None, "", "   "])
    def test_empty_optional_fields_normalised_to_none(self, empty: str | None) -> None:
        m = AddressRiskReportRequest.model_validate(_report_kwargs(
            reporter_wallet=empty, reporter_email=empty
        ))
        assert m.reporter_wallet is None
        assert m.reporter_email is None


class TestAddressRiskIndexes:
    """[P1-3] risk_score 原本无索引；risk_level 迁移链有索引但 ORM 未声明（漂移）。"""

    def test_indexes_declared_on_model(self) -> None:
        names = {ix.name for ix in AddressRisk.metadata.tables[AddressRisk.__tablename__].indexes}
        assert "ix_address_risks_risk_score" in names
        assert "ix_address_risks_risk_level" in names


class TestPageUpperBound:
    """[P1-4] page 无上限时 offset=(page-1)*page_size 可任意大（深分页 DoS）。"""

    @pytest.mark.parametrize(
        "path",
        ["/api/v1/address/search", "/api/v1/transaction/", "/api/v1/rules/" ],
    )
    def test_page_has_maximum(self, path: str) -> None:
        from app.main import app

        params = app.openapi()["paths"][path]["get"].get("parameters", [])
        page = next(p for p in params if p["name"] == "page")
        assert page["schema"].get("maximum") == 10000


class TestErrorResponseShape:
    """[P2-1] ErrorResponse 必须与 error_envelope 的实际输出同形。"""

    def test_matches_envelope(self) -> None:
        body = error_envelope(
            {"code": "NOT_FOUND", "message": "gone", "details": {}, "trace_id": "t1"}
        )
        parsed = ErrorResponse.model_validate(body)
        assert parsed.code == "NOT_FOUND"
        assert parsed.message == "gone"
        assert parsed.error["trace_id"] == "t1"


class TestLoginLockoutStorageFormat:
    """[P1-5] 三个锁定助手必须统一为 Redis hash，不得再用 GET/SET 字符串格式。"""

    def test_helpers_do_not_use_string_get_set(self) -> None:
        from app.controllers import auth

        for fn in (auth._check_account_lockout, auth._record_login_failure):
            src = inspect.getsource(fn)
            assert "redis.get(" not in src, f"{fn.__name__} 仍在用 GET（与 hash 不兼容）"
            assert "redis.set(" not in src, f"{fn.__name__} 仍在用 SET（会覆盖 hash）"
            assert "hgetall" in src

    def test_json_module_not_imported(self) -> None:
        from app.controllers import auth

        assert not hasattr(auth, "json"), "auth.py 已不再使用 json，import 应已移除"
