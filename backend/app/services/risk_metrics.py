"""轻量可观测指标（进程内计数器）。

[AUDIT FIX 2026-12-08 P0] 交易持久化失败此前只记一条 warning 日志，接口照样
返回 200，数据静默丢失且没有任何可被监控抓取的信号。现提供最小可用的
进程内计数器（线程安全），供服务层在关键失败路径上打点。

说明：本模块刻意不引入新依赖，也不改动 app/core（由其他代理负责），
以最小改动满足"error 级日志 + 可观测指标"的要求。
"""

import threading
from collections import Counter
from typing import Dict

_lock = threading.Lock()
_counters: Counter = Counter()


def increment(name: str, value: int = 1) -> None:
    """累加一个计数器。"""
    with _lock:
        _counters[name] += value


def snapshot() -> Dict[str, int]:
    """返回当前所有计数器的快照。"""
    with _lock:
        return dict(_counters)


def reset() -> None:
    """清空计数器（测试用）。"""
    with _lock:
        _counters.clear()
