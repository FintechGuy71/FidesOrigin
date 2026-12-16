"""
FidesOrigin Controller 包初始化
"""
from app.controllers.addresses import router as address_router
from app.controllers.auth import router as auth_router

# [AUDIT 2026-12-10 findings/07 P3-1] 原导出表只含 5 个 router，缺 contact /
# dashboard / public。main.py 按模块直接导入并 include_router 全部 8 个，因此功能
# 不受影响，但按 __all__ 编程的调用方拿不到这 3 个 router，包层面回答「有哪些
# controller」也会得到错误答案。
from app.controllers.contact import router as contact_router
from app.controllers.dashboard import router as dashboard_router
from app.controllers.monitor import router as monitor_router
from app.controllers.public import router as public_router
from app.controllers.rules import router as rules_router
from app.controllers.transactions import router as transaction_router

__all__ = [
    "auth_router",
    "address_router",
    "transaction_router",
    "rules_router",
    "monitor_router",
    "contact_router",
    "dashboard_router",
    "public_router",
]
